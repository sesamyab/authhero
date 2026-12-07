import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely, SqliteDialect } from "kysely";
import SQLite from "better-sqlite3";
import createAdapters, {
  Database,
  migrateToLatest,
} from "@authhero/kysely-adapter";
import type { DataAdapters, SigningKey } from "@authhero/adapter-interfaces";
import { init } from "authhero";
import { createWfpTenantApp } from "../src/wfp";
import { fullTheme } from "./fixtures/full-theme";

const CP = "control_plane";
const CP_ISSUER = "https://control.example.com/";
const MANAGEMENT = "urn:authhero:management";

function workerEnv() {
  return {
    AUTH_DB: {},
    ENCRYPTION_KEY: Buffer.from(new Uint8Array(32).fill(1)).toString("base64"),
    ISSUER: "https://bob.tokens.example.com/",
    TENANT_ID: "bob",
    CONTROL_PLANE_TENANT_ID: CP,
    CONTROL_PLANE_ISSUER: CP_ISSUER,
    WFP_INTERNAL_SYNC_SECRET: "push-secret",
  };
}
const ctx = { waitUntil() {}, passThroughOnException() {} };

async function makeAdapters(): Promise<DataAdapters> {
  const sqlite = new SQLite(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({ database: sqlite }),
  });
  await migrateToLatest(db, false);
  return createAdapters(db) as DataAdapters;
}

const tenantRow = (id: string) => ({
  id,
  friendly_name: id,
  audience: "https://example.com",
  default_audience: "https://example.com",
  sender_email: "login@example.com",
  sender_name: "Sender",
});

const base64url = (bytes: ArrayBuffer | Uint8Array | string) =>
  Buffer.from(typeof bytes === "string" ? bytes : new Uint8Array(bytes))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

async function signToken(
  signingKey: SigningKey,
  claims: Record<string, unknown>,
): Promise<string> {
  const pem = signingKey
    .pkcs7!.replace(/-----(BEGIN|END)[A-Z ]*PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Buffer.from(pem, "base64"),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid: signingKey.kid }),
  );
  const payload = base64url(
    JSON.stringify({ iat: now, exp: now + 3600, ...claims }),
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${base64url(signature)}`;
}

/**
 * A WFP tenant Worker serves its management API from the same D1 that holds
 * the projected control-plane rows. The management API must still see only
 * the tenant's own branding, theme and template; the login page merges.
 */
describe("createWfpTenantApp: branding inherited from the control plane", () => {
  let tenant: DataAdapters;
  let controlPlaneKey: SigningKey;
  const { themeId: _, ...theme } = fullTheme();

  beforeAll(async () => {
    controlPlaneKey = await init({
      dataAdapter: await makeAdapters(),
    }).createX509Certificate({ name: "CN=control plane" });
  });

  beforeEach(async () => {
    tenant = await makeAdapters();
    await tenant.tenants.create(tenantRow(CP));
    await tenant.tenants.create(tenantRow("bob"));
    await tenant.keys.create({
      kid: controlPlaneKey.kid,
      type: "jwt_signing",
      cert: controlPlaneKey.cert,
      fingerprint: controlPlaneKey.fingerprint,
      thumbprint: controlPlaneKey.thumbprint,
    });
    // The control plane's look, as a sync projects it into this D1.
    await tenant.branding.set(CP, {
      colors: { primary: "#c0ffee" },
      logo_url: "https://cp.example.com/logo.svg",
    });
    await tenant.themes.create(
      CP,
      {
        ...theme,
        displayName: "Control plane",
        colors: { ...theme.colors, primary_button: "#c0ffee" },
      },
      "default",
    );
  });

  async function call(path: string, method = "GET", body?: unknown) {
    const app = createWfpTenantApp({ createDataAdapter: () => tenant });
    const token = await signToken(controlPlaneKey, {
      iss: CP_ISSUER,
      aud: MANAGEMENT,
      sub: "auth0|operator",
      tenant_id: CP,
      permissions: ["read:branding", "update:branding", "delete:branding"],
      scope: "openid",
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      return await app.fetch(
        new Request(`https://bob.tokens.example.com/api/v2${path}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "tenant-id": "bob",
            "content-type": "application/json",
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
        workerEnv(),
        ctx,
      );
    } finally {
      errors.mockRestore();
    }
  }

  it("saves a first theme for a tenant that only inherits one", async () => {
    const res = await call("/branding/themes/default", "PATCH", {
      colors: { body_text: "#abcdef" },
    });
    expect(res.status).toBe(200);

    const own = await tenant.themes.get("bob", "default");
    expect(own).not.toBeNull();
    expect(own?.colors.body_text).toBe("#abcdef");
    // Started from the inherited theme, not the built-in default.
    expect(own?.colors.primary_button).toBe("#c0ffee");
    expect(own?.displayName).toBe("Control plane");
    // The projected control-plane row is untouched.
    expect((await tenant.themes.get(CP, "default"))?.colors.body_text).toBe(
      theme.colors.body_text,
    );
  });

  it("reports what the tenant inherits and what it stores itself", async () => {
    let res = await call("/branding/inherited");
    expect(res.status).toBe(200);
    let body = await res.json();
    expect(body.control_plane_tenant_id).toBe(CP);
    expect(body.inherited.theme.colors.primary_button).toBe("#c0ffee");
    expect(body.inherited.branding.logo_url).toBe(
      "https://cp.example.com/logo.svg",
    );
    expect(body.own).toEqual({
      branding: false,
      theme: false,
      universal_login_template: false,
    });

    await tenant.branding.set("bob", { colors: { primary: "#ff0000" } });
    res = await call("/branding/inherited");
    body = await res.json();
    expect(body.own).toEqual({
      branding: true,
      theme: false,
      universal_login_template: false,
    });
  });

  it("returns the tenant's own branding, not merged values", async () => {
    await tenant.branding.set("bob", { colors: { primary: "#ff0000" } });
    const res = await call("/branding");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.colors.primary).toBe("#ff0000");
    expect(body.logo_url).toBeUndefined();
  });

  it("lets the tenant drop its own theme to inherit again", async () => {
    await tenant.themes.create(
      "bob",
      { ...theme, displayName: "Own" },
      "default",
    );
    const res = await call("/branding/themes/default", "DELETE");
    expect(res.status).toBe(204);
    expect(await tenant.themes.get("bob", "default")).toBeNull();
    const after = await (await call("/branding/themes/default")).json();
    expect(after.displayName).toBe("Control plane");
  });
});
