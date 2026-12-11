import { describe, it, expect, beforeEach } from "vitest";
import createAdapters from "@authhero/kysely-adapter";
import { encodeBase64Url } from "@authhero/adapter-interfaces";
import { init } from "authhero";
import { initMultiTenant } from "../src/init";
import { createMigratedDb } from "./helpers/migrated-db";

const CONTROL_PLANE = "control_plane";
const CHILD = "acme";
const ISSUER = "https://auth.example.com/";
const MANAGEMENT_AUDIENCE = "urn:authhero:management";

function pemToDer(pem: string): ArrayBuffer {
  const base64 = pem.replace(/-----[^-]+-----/g, "").replace(/\s/g, "");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer;
}

async function signRs256(
  pkcs8Pem: string,
  kid: string,
  claims: Record<string, unknown>,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(pkcs8Pem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const encode = (value: unknown) =>
    encodeBase64Url(new TextEncoder().encode(JSON.stringify(value)));
  const signingInput = `${encode({ alg: "RS256", typ: "JWT", kid })}.${encode(claims)}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${encodeBase64Url(new Uint8Array(signature))}`;
}

const sy = (prefix: string, tail = "0") => `${prefix}sy${tail.padEnd(15, "0")}`;

/**
 * A system connection, and a connection synced from a parent with
 * `override: "none"`, are read-only in the child, and so are their SCIM
 * settings: the configuration and its tokens
 * can be read but not created, changed or removed. This goes through the app
 * initMultiTenant builds, so it also proves the guard is mounted in front of
 * these routes.
 */
describe("protect-synced extends to a connection's SCIM settings", () => {
  let request: (
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<Response>;
  let lockedTokenId: string;
  let childRequest: (method: string, path: string) => Promise<Response>;
  let adapters: ReturnType<typeof createAdapters>;
  // Connection ids whose lookup fails, to prove the lock fails closed.
  const failing = new Set<string>();

  const LOCKED = sy("con_", "1");
  const LOCKED_UNCONFIGURED = sy("con_", "2");
  const EDITABLE = sy("con_", "3");
  const OWN = "con_own";
  const SYSTEM = "con_system";
  // Synced from the control plane as platform-scoped: hidden from the child.
  const PLATFORM = sy("con_", "4");

  beforeEach(async () => {
    adapters = createAdapters(await createMigratedDb());
    failing.clear();
    for (const id of [CONTROL_PLANE, CHILD]) {
      await adapters.tenants.create({
        id,
        friendly_name: id,
        audience: `https://${id}.example.com`,
        sender_email: "admin@example.com",
        sender_name: id,
      });
    }
    const { createX509Certificate } = init({ dataAdapter: adapters });
    const signingKey = await createX509Certificate({ name: "CN=test" });
    await adapters.keys.create({ ...signingKey, type: "jwt_signing" });

    const conn = (id: string, name: string, extra: Record<string, unknown>) =>
      adapters.connections.create(CHILD, {
        id,
        name,
        strategy: "oidc",
        options: {},
        scope: "shared",
        ...extra,
      });
    await conn(LOCKED, "locked", { override: "none" });
    await conn(LOCKED_UNCONFIGURED, "locked-unconfigured", {
      override: "none",
    });
    await conn(EDITABLE, "editable", { override: "fields" });
    // The tenant's own row, even with a restrictive flag, is not locked.
    await conn(OWN, "own", { override: "none" });
    // A system connection: the middleware already refuses edits to it.
    await adapters.connections.create(CHILD, {
      id: SYSTEM,
      name: "system",
      strategy: "oidc",
      options: {},
      is_system: true,
    });
    await adapters.scimConfigurations!.create(CHILD, {
      connection_id: SYSTEM,
      user_id_attribute: "externalId",
      mapping: [],
    });
    await adapters.scimTokens!.create(CHILD, {
      token_id: "scim_tok_system",
      connection_id: SYSTEM,
      token_hash: "hash-system",
      scopes: [],
    });

    await conn(PLATFORM, "platform", { scope: "platform", override: "none" });
    await adapters.scimConfigurations!.create(CHILD, {
      connection_id: PLATFORM,
      user_id_attribute: "externalId",
      mapping: [],
    });

    // The locked connection already has SCIM settings (set up before the
    // parent locked it), so updates and deletes can be tried too.
    await adapters.scimConfigurations!.create(CHILD, {
      connection_id: LOCKED,
      user_id_attribute: "externalId",
      mapping: [],
    });
    lockedTokenId = "scim_tok_locked";
    await adapters.scimTokens!.create(CHILD, {
      token_id: lockedTokenId,
      connection_id: LOCKED,
      token_hash: "hash",
      scopes: [],
    });

    const { app } = initMultiTenant({
      dataAdapter: {
        ...adapters,
        connections: {
          ...adapters.connections,
          get: async (tenantId: string, id: string) => {
            if (failing.has(id)) throw new Error("connection lookup failed");
            return adapters.connections.get(tenantId, id);
          },
        },
      },
      controlPlane: {
        tenantId: CONTROL_PLANE,
        clientId: "control-plane-client",
      },
    });
    const now = Math.floor(Date.now() / 1000);
    const sign = (tenant_id: string) =>
      signRs256(signingKey.pkcs7!, signingKey.kid, {
        iss: ISSUER,
        aud: MANAGEMENT_AUDIENCE,
        sub: "admin",
        tenant_id,
        permissions: PERMISSIONS,
        iat: now,
        exp: now + 3600,
      });
    const token = await sign(CONTROL_PLANE);
    const childToken = await sign(CHILD);
    const env = {
      ISSUER,
      AUTH_URL: "https://auth.example.com",
      ENVIRONMENT: "test",
    };
    request = (method, path, body) =>
      app.request(
        path,
        {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "tenant-id": CHILD,
            "content-type": "application/json",
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
        env,
      );
    childRequest = (method, path) =>
      app.request(
        path,
        {
          method,
          headers: {
            authorization: `Bearer ${childToken}`,
            "tenant-id": CHILD,
            "content-type": "application/json",
          },
        },
        env,
      );
  });

  const PERMISSIONS = [
    "read:scim_config",
    "create:scim_config",
    "update:scim_config",
    "delete:scim_config",
    "read:scim_token",
    "create:scim_token",
    "delete:scim_token",
  ];

  const scim = (id: string, rest = "") =>
    `/api/v2/connections/${id}/scim-configuration${rest}`;

  it("refuses every write to the SCIM settings of a locked connection", async () => {
    const writes: [string, string, unknown?][] = [
      ["PATCH", scim(LOCKED), { user_id_attribute: "userName" }],
      ["DELETE", scim(LOCKED)],
      ["POST", scim(LOCKED, "/tokens"), {}],
      ["DELETE", scim(LOCKED, `/tokens/${lockedTokenId}`)],
    ];
    for (const [method, path, body] of writes) {
      const response = await request(method, path, body);
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(await response.text()).toMatch(/synced from a parent tenant/);
    }

    // Nothing changed.
    const config = await request("GET", scim(LOCKED));
    expect(config.status).toBe(200);
    expect((await config.json()).user_id_attribute).toBe("externalId");
    const tokens = await request("GET", scim(LOCKED, "/tokens"));
    expect(tokens.status).toBe(200);
    expect(await tokens.json()).toHaveLength(1);
  });

  it("refuses to turn on SCIM for a locked connection", async () => {
    const create = await request("POST", scim(LOCKED_UNCONFIGURED), {});
    expect(create.status).toBe(403);
    expect((await request("GET", scim(LOCKED_UNCONFIGURED))).status).toBe(404);
  });

  it("refuses every write to the SCIM settings of a system connection", async () => {
    const writes: [string, string, unknown?][] = [
      ["PATCH", scim(SYSTEM), { user_id_attribute: "userName" }],
      ["DELETE", scim(SYSTEM)],
      ["POST", scim(SYSTEM, "/tokens"), {}],
      ["DELETE", scim(SYSTEM, "/tokens/scim_tok_system")],
    ];
    for (const [method, path, body] of writes) {
      const response = await request(method, path, body);
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(await response.text()).toMatch(/system resource/);
    }

    const config = await request("GET", scim(SYSTEM));
    expect(config.status).toBe(200);
    expect((await config.json()).user_id_attribute).toBe("externalId");
    const tokens = await request("GET", scim(SYSTEM, "/tokens"));
    expect(tokens.status).toBe(200);
    expect(await tokens.json()).toHaveLength(1);
  });

  it("allows SCIM settings on connections that allow edits and on the tenant's own", async () => {
    for (const id of [EDITABLE, OWN]) {
      expect((await request("POST", scim(id), {})).status).toBe(201);
      expect(
        (await request("PATCH", scim(id), { user_id_attribute: "userName" }))
          .status,
      ).toBe(200);
      const token = await request("POST", scim(id, "/tokens"), {});
      expect(token.status).toBe(201);
      const { token_id } = await token.json();
      expect(
        (await request("DELETE", scim(id, `/tokens/${token_id}`))).status,
      ).toBe(204);
      expect((await request("DELETE", scim(id))).status).toBe(204);
    }
  });

  it("answers not found for the SCIM settings of a connection hidden from the caller", async () => {
    const writes: [string, string][] = [
      ["DELETE", scim(PLATFORM)],
      ["POST", scim(PLATFORM, "/tokens")],
    ];
    for (const [method, path] of writes) {
      const response = await childRequest(method, path);
      expect(response.status, `${method} ${path}`).toBe(404);
    }
    expect(
      await adapters.scimConfigurations!.get(CHILD, PLATFORM),
    ).not.toBeNull();
  });

  it("refuses the write when the connection cannot be read", async () => {
    failing.add(SYSTEM);
    const response = await request("DELETE", scim(SYSTEM));
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(
      await adapters.scimConfigurations!.get(CHILD, SYSTEM),
    ).not.toBeNull();
    expect(
      await adapters.scimTokens!.listByConnection(CHILD, SYSTEM),
    ).toHaveLength(1);
  });
});
