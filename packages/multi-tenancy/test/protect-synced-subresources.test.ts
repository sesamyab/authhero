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

const CODE = "exports.onExecutePostLogin = async () => {};";

/**
 * A role's permissions and an action's deployed version follow the lock of
 * the entity they belong to: a system role, and an action synced from a
 * parent with `override: "none"`, refuse them. A connection's enabled clients
 * are the tenant's own: the tenant enables its clients on inherited
 * connections too, and only platform-managed clients are left out. This goes
 * through the app initMultiTenant builds, so it also proves the guard runs in
 * front of these routes.
 */
describe("inherited connections, roles and actions in a child tenant", () => {
  let adapters: ReturnType<typeof createAdapters>;
  let request: (
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<Response>;
  let ids: {
    systemRole: string;
    ownRole: string;
    systemConnection: string;
    clientId: string;
    platformClientId: string;
  };

  const LOCKED_CONNECTION = sy("con_", "1");
  const EDITABLE_CONNECTION = sy("con_", "2");
  const LOCKED_ACTION = sy("act_", "1");
  const EDITABLE_ACTION = sy("act_", "2");
  const API = "https://api.example.com";

  beforeEach(async () => {
    adapters = createAdapters(await createMigratedDb());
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

    const client = await adapters.clients.create(CHILD, {
      client_id: "app",
      name: "app",
    });
    const platformClient = await adapters.clients.create(CHILD, {
      client_id: "platform-client",
      name: "platform",
      client_metadata: { system_purpose: "try_connection" },
    });

    const systemConnection = await adapters.connections.create(CHILD, {
      name: "system",
      strategy: "Username-Password-Authentication",
      is_system: true,
    });
    for (const [id, name, override] of [
      [LOCKED_CONNECTION, "locked", "none"],
      [EDITABLE_CONNECTION, "editable", "fields"],
    ] as const) {
      await adapters.connections.create(CHILD, {
        id,
        name,
        strategy: "oidc",
        options: {},
        scope: "shared",
        override,
      });
    }

    await adapters.resourceServers.create(CHILD, {
      identifier: API,
      name: "api",
      scopes: [{ value: "read:things" }],
    });
    const systemRole = await adapters.roles.create(CHILD, {
      name: "synced-role",
      is_system: true,
    });
    const ownRole = await adapters.roles.create(CHILD, { name: "own-role" });
    await adapters.rolePermissions.assign(CHILD, systemRole.id, [
      {
        role_id: systemRole.id,
        resource_server_identifier: API,
        permission_name: "read:things",
      },
    ]);

    for (const [id, override] of [
      [LOCKED_ACTION, "none"],
      [EDITABLE_ACTION, "fields"],
    ] as const) {
      await adapters.actions.create(
        CHILD,
        { name: id, code: CODE, scope: "shared", override },
        { importMetadata: { id } },
      );
    }

    ids = {
      systemRole: systemRole.id,
      ownRole: ownRole.id,
      systemConnection: systemConnection.id,
      clientId: client.client_id,
      platformClientId: platformClient.client_id,
    };

    const { app } = initMultiTenant({
      dataAdapter: adapters,
      controlPlane: {
        tenantId: CONTROL_PLANE,
        clientId: "control-plane-client",
      },
    });
    const now = Math.floor(Date.now() / 1000);
    const token = await signRs256(signingKey.pkcs7!, signingKey.kid, {
      iss: ISSUER,
      aud: MANAGEMENT_AUDIENCE,
      sub: "admin",
      tenant_id: CONTROL_PLANE,
      permissions: [
        "read:connections",
        "update:connections",
        "read:clients",
        "update:clients",
        "read:roles",
        "update:roles",
        "read:actions",
        "update:actions",
      ],
      iat: now,
      exp: now + 3600,
    });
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
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        },
        env,
      );
  });

  const enabledClients = async (connectionId: string) => {
    const response = await request(
      "GET",
      `/api/v2/connections/${connectionId}/clients`,
    );
    expect(response.status).toBe(200);
    const body: { enabled_clients: { client_id: string }[] } =
      await response.json();
    return body.enabled_clients.map((c) => c.client_id);
  };

  it("lets the tenant enable and disable its own clients on inherited connections", async () => {
    for (const id of [
      ids.systemConnection,
      LOCKED_CONNECTION,
      EDITABLE_CONNECTION,
    ]) {
      const enable = await request(
        "PATCH",
        `/api/v2/connections/${id}/clients`,
        [{ client_id: ids.clientId, status: true }],
      );
      expect(enable.ok, id).toBe(true);
      expect(await enabledClients(id)).toEqual([ids.clientId]);

      const disable = await request(
        "PATCH",
        `/api/v2/connections/${id}/clients`,
        [{ client_id: ids.clientId, status: false }],
      );
      expect(disable.ok, id).toBe(true);
      expect(await enabledClients(id)).toEqual([]);
    }

    // The client endpoint writes the same list.
    const viaClient = await request(
      "PATCH",
      `/api/v2/clients/${ids.clientId}/connections`,
      [ids.systemConnection, LOCKED_CONNECTION],
    );
    expect(viaClient.status).toBe(200);
    expect(await enabledClients(ids.systemConnection)).toEqual([ids.clientId]);
    expect(await enabledClients(LOCKED_CONNECTION)).toEqual([ids.clientId]);
  });

  it("leaves platform-managed clients out of a connection's clients", async () => {
    const viaConnection = await request(
      "PATCH",
      `/api/v2/connections/${LOCKED_CONNECTION}/clients`,
      [{ client_id: ids.platformClientId, status: true }],
    );
    expect(viaConnection.ok).toBe(true);
    expect(await enabledClients(LOCKED_CONNECTION)).toEqual([]);

    const viaClient = await request(
      "PATCH",
      `/api/v2/clients/${ids.platformClientId}/connections`,
      [LOCKED_CONNECTION],
    );
    expect(viaClient.status).toBe(404);
    expect(await enabledClients(LOCKED_CONNECTION)).toEqual([]);
  });

  const permissionsBody = {
    permissions: [
      { resource_server_identifier: API, permission_name: "read:things" },
    ],
  };

  it("refuses to add or remove the permissions of a system role", async () => {
    const add = await request(
      "POST",
      `/api/v2/roles/${ids.systemRole}/permissions`,
      permissionsBody,
    );
    expect(add.status).toBe(403);
    expect(await add.text()).toMatch(/system resource/);

    const remove = await request(
      "DELETE",
      `/api/v2/roles/${ids.systemRole}/permissions`,
      permissionsBody,
    );
    expect(remove.status).toBe(403);

    const permissions = await request(
      "GET",
      `/api/v2/roles/${ids.systemRole}/permissions`,
    );
    expect(permissions.status).toBe(200);
    expect(await permissions.json()).toHaveLength(1);
  });

  it("allows the permissions of the tenant's own role", async () => {
    const add = await request(
      "POST",
      `/api/v2/roles/${ids.ownRole}/permissions`,
      permissionsBody,
    );
    expect(add.ok).toBe(true);
    const remove = await request(
      "DELETE",
      `/api/v2/roles/${ids.ownRole}/permissions`,
      permissionsBody,
    );
    expect(remove.ok).toBe(true);
  });

  it("refuses to deploy a locked synced action or one of its versions", async () => {
    const deploy = await request(
      "POST",
      `/api/v2/actions/actions/${LOCKED_ACTION}/deploy`,
    );
    expect(deploy.status).toBe(403);
    expect(await deploy.text()).toMatch(/synced from a parent tenant/);

    const version = await request(
      "POST",
      `/api/v2/actions/actions/${LOCKED_ACTION}/versions/any/deploy`,
    );
    expect(version.status).toBe(403);
  });

  it("allows deploying an editable synced action", async () => {
    const deploy = await request(
      "POST",
      `/api/v2/actions/actions/${EDITABLE_ACTION}/deploy`,
    );
    expect(deploy.status).toBe(200);
  });

  // Makes the next read through `get` fail, as an unavailable database would;
  // later reads (the route's own) succeed.
  const failNextRead = <T extends unknown[], R>(target: {
    get: (...args: T) => Promise<R>;
  }) => {
    const get = target.get;
    let failed = false;
    target.get = async (...args: T) => {
      if (!failed) {
        failed = true;
        throw new Error("read failed");
      }
      return get(...args);
    };
  };

  it("refuses a role's permission change when its lock cannot be read", async () => {
    failNextRead(adapters.roles);
    const add = await request(
      "POST",
      `/api/v2/roles/${ids.systemRole}/permissions`,
      {
        permissions: [
          { resource_server_identifier: API, permission_name: "read:things" },
        ],
      },
    );
    expect(add.ok).toBe(false);
  });

  it("refuses a deploy when the action's lock cannot be read", async () => {
    failNextRead(adapters.actions);
    const deploy = await request(
      "POST",
      `/api/v2/actions/actions/${LOCKED_ACTION}/deploy`,
    );
    expect(deploy.ok).toBe(false);
  });
});
