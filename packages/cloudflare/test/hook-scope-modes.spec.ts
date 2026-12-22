import { beforeEach, describe, expect, it } from "vitest";
import { Kysely, SqliteDialect } from "kysely";
import SQLite from "better-sqlite3";
import createAdapters, {
  Database,
  migrateToLatest,
} from "@authhero/kysely-adapter";
import {
  CodeExecutor,
  ConfigScope,
  DataAdapters,
  decodeBase64Url,
  encodeBase64Url,
} from "@authhero/adapter-interfaces";
import { LocalCodeExecutor, ensureSigningKey, init } from "authhero";
import {
  applyResolvedConfigBlock,
  buildControlPlaneDefaultsPayload,
  buildResolvedConfigBlock,
  initMultiTenant,
} from "@authhero/multi-tenancy";
import { createWfpTenantApp } from "../src/wfp/tenant-app";
import { createDispatchSyncConfig } from "../src/wfp/dispatch-sync-config";

/**
 * Which control plane hooks a tenant runs, for every value of the setting, in
 * each way a tenant can get its config. The answer must not depend on the mode.
 */

const CP = "control_plane";
const CHILD = "child";
const ISSUER = "https://auth.example.com/";
const EMAIL = "user@example.com";
const API = "https://api.example.com";

interface Case {
  /** Doubles as the claim the hook sets, so one login shows every case. */
  name: string;
  scope?: ConfigScope;
  inheritable?: boolean;
  runs: boolean;
}

const CASES: Case[] = [
  { name: "unset", runs: false },
  { name: "unset_not_inheritable", inheritable: false, runs: false },
  { name: "unset_inheritable", inheritable: true, runs: true },
  { name: "local", scope: "local", runs: false },
  { name: "shared", scope: "shared", runs: true },
  { name: "platform", scope: "platform", runs: true },
  {
    name: "shared_inheritable",
    scope: "shared",
    inheritable: true,
    runs: true,
  },
  // The two settings disagree: the scope decides.
  {
    name: "local_but_inheritable",
    scope: "local",
    inheritable: true,
    runs: false,
  },
  { name: "shared_but_not", scope: "shared", inheritable: false, runs: true },
  {
    name: "platform_but_not",
    scope: "platform",
    inheritable: false,
    runs: true,
  },
];

const MODES = [
  {
    name: "shared database, inherit-on-read",
    ownDatabase: false,
    synced: false,
  },
  { name: "shared database, synced", ownDatabase: false, synced: true },
  { name: "own database, inherit-on-read", ownDatabase: true, synced: false },
  { name: "own database, synced", ownDatabase: true, synced: true },
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** The claims of the access token in a token response. */
function claimsOf(body: unknown): Record<string, unknown> {
  if (!isRecord(body) || typeof body.access_token !== "string") {
    throw new Error("no access token in the response");
  }
  const payload = body.access_token.split(".")[1] ?? "";
  const claims: unknown = JSON.parse(
    new TextDecoder().decode(decodeBase64Url(payload)),
  );
  if (!isRecord(claims)) throw new Error("the token has no claims");
  return claims;
}

type App = {
  fetch: (
    request: Request,
    env: Record<string, unknown>,
    ctx: { waitUntil(): void; passThroughOnException(): void },
  ) => Response | Promise<Response>;
};

const key = (seed: number) =>
  Buffer.from(new Uint8Array(32).fill(seed)).toString("base64");

async function makeAdapters(): Promise<DataAdapters> {
  const sqlite = new SQLite(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({ database: sqlite }),
  });
  await migrateToLatest(db, false);
  return createAdapters(db);
}

const tenantRow = (id: string) => ({
  id,
  friendly_name: id,
  audience: API,
  sender_email: "login@example.com",
  sender_name: id,
});

async function setup(ownDatabase: boolean) {
  const cp = await makeAdapters();
  await cp.tenants.create(tenantRow(CP));
  await cp.tenants.create(tenantRow(CHILD));
  await ensureSigningKey(cp.keys, { name: "test" });

  const executed: string[] = [];
  const local = new LocalCodeExecutor();
  const codeExecutor: CodeExecutor = {
    execute: async (params) => {
      const result = await local.execute(params);
      for (const { args } of result.apiCalls) executed.push(String(args[0]));
      return result;
    },
  };

  /** The database the child's requests are served from. */
  const child = ownDatabase ? await makeAdapters() : cp;
  const env = {
    AUTH_DB: {},
    AUTH_URL: ISSUER,
    ENVIRONMENT: "test",
    ISSUER,
    TENANT_ID: CHILD,
    ENCRYPTION_KEY: key(1),
    CONTROL_PLANE_ENCRYPTION_KEY: key(2),
    CONTROL_PLANE_TENANT_ID: CP,
    CONTROL_PLANE_ISSUER: "https://controlplane.example.com/",
    WFP_INTERNAL_SYNC_SECRET: "push-secret",
  };
  const app: App = ownDatabase
    ? createWfpTenantApp({
        createDataAdapter: () => child,
        configure: (base) => ({ ...base, codeExecutor }),
      })
    : initMultiTenant({
        dataAdapter: cp,
        controlPlane: { tenantId: CP, clientId: "control-plane-client" },
        configSyncCacheTtlMs: 0,
        codeExecutor,
      }).app;

  const request = async (path: string, init: RequestInit = {}) =>
    app.fetch(
      new Request(`https://auth.example.com${path}`, {
        ...init,
        headers: { "tenant-id": CHILD, ...init.headers },
      }),
      env,
      { waitUntil() {}, passThroughOnException() {} },
    );

  /** Brings the control plane's shared rows into the child's own database. */
  const projectDefaults = async () => {
    if (!ownDatabase) return;
    const response = await request("/internal/sync-defaults", {
      method: "POST",
      headers: {
        authorization: "Bearer push-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify(
        await buildControlPlaneDefaultsPayload(cp, CP, {}, CHILD),
      ),
    });
    expect(response.status, await response.clone().text()).toBe(200);
  };

  /** What the `sync-defaults` operation does: store the resolved config. */
  const syncConfig = async () => {
    if (!ownDatabase) {
      const block = await buildResolvedConfigBlock(cp, CHILD, {
        legacyControlPlane: CP,
      });
      await applyResolvedConfigBlock(block, cp, CHILD, {
        continueOnError: false,
      });
      return;
    }
    const sync = createDispatchSyncConfig({
      dispatcher: {
        get: () => ({
          fetch: async (url: Request | string, init?: RequestInit) =>
            app.fetch(new Request(url, init), env, {
              waitUntil() {},
              passThroughOnException() {},
            }),
        }),
      },
      internalSecret: "push-secret",
      controlPlaneTenantId: CP,
      controlPlaneAdapters: cp,
    });
    const result = await sync(CHILD, { dryRun: false, force: false });
    expect(result.status).toBe("applied");
  };

  const setMode = (config_sync: "synced" | "inherit-on-read") =>
    child.tenants.update(CHILD, { config_sync });

  const seedChild = async () => {
    await child.clients.create(CHILD, {
      client_id: "child-client",
      name: "Child app",
      callbacks: ["https://child.example.com/callback"],
      token_endpoint_auth_method: "none",
    });
    await child.connections.create(CHILD, {
      id: "email",
      name: "email",
      strategy: "email",
      options: {},
    });
    await child.resourceServers.create(CHILD, { name: "API", identifier: API });
    await child.users.create(CHILD, {
      user_id: "email|user",
      email: EMAIL,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
    });
  };

  let codes = 100_000;
  /** Logs in on the child: the claims of the token, and what ran for it. */
  const login = async () => {
    const expires_at = new Date(Date.now() + 600_000).toISOString();
    const session = await child.loginSessions.create(CHILD, {
      expires_at,
      csrf_token: "csrf",
      authParams: {
        client_id: "child-client",
        username: EMAIL,
        scope: "openid",
        audience: API,
      },
    });
    const otp = String(codes++);
    await child.codes.create(CHILD, {
      code_id: otp,
      code_type: "otp",
      login_id: session.id,
      expires_at,
      state: JSON.stringify({ recipient: EMAIL }),
    });
    executed.length = 0;
    const response = await request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "http://auth0.com/oauth/grant-type/passwordless/otp",
        client_id: "child-client",
        otp,
        realm: "email",
        username: EMAIL,
      }).toString(),
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const claims = claimsOf(await response.json());
    return { claims, ran: [...executed].sort() };
  };

  const createHook = async (
    { name, scope, inheritable }: Omit<Case, "runs">,
    actionScope: ConfigScope | undefined = scope === "platform"
      ? "platform"
      : "shared",
  ) => {
    const action = await cp.actions.create(CP, {
      name: `action-${name}`,
      code: `exports.onExecuteCredentialsExchange = async (event, api) => {
        api.accessToken.setCustomClaim("${name}", "ran");
      };`,
      scope: actionScope,
    });
    return cp.hooks.create(CP, {
      trigger_id: "credentials-exchange",
      code_id: action.id,
      enabled: true,
      synchronous: true,
      scope,
      ...(inheritable === undefined ? {} : { metadata: { inheritable } }),
    });
  };

  return {
    cp,
    child,
    request,
    createHook,
    projectDefaults,
    syncConfig,
    setMode,
    seedChild,
    login,
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Puts the child in a mode, the way it is done in production. */
async function enter(s: Setup, synced: boolean) {
  await s.projectDefaults();
  await s.seedChild();
  if (synced) {
    await s.syncConfig();
    await s.setMode("synced");
  }
}

describe.each(MODES)("control plane hooks: $name", (mode) => {
  let s: Setup;
  let result: Awaited<ReturnType<Setup["login"]>>;

  beforeEach(async () => {
    s = await setup(mode.ownDatabase);
    for (const hook of CASES) await s.createHook(hook);
    await enter(s, mode.synced);
    result = await s.login();
  });

  it("runs exactly the shared hooks, each once", () => {
    const expected = CASES.filter((c) => c.runs).map((c) => c.name);
    expect(result.ran).toEqual([...expected].sort());
    for (const { name, runs } of CASES) {
      expect(result.claims[name], name).toBe(runs ? "ran" : undefined);
    }
  });
});

describe.each([
  { name: "shared database", ownDatabase: false },
  { name: "own database", ownDatabase: true },
])("switching a tenant to synced: $name", ({ ownDatabase }) => {
  it("runs each hook once before, during and after the switch", async () => {
    const s = await setup(ownDatabase);
    for (const hook of CASES) await s.createHook(hook);
    await enter(s, false);
    const expected = CASES.filter((c) => c.runs)
      .map((c) => c.name)
      .sort();

    expect((await s.login()).ran).toEqual(expected);
    // The copies are there, but the tenant still inherits.
    await s.syncConfig();
    expect((await s.login()).ran).toEqual(expected);
    await s.setMode("synced");
    expect((await s.login()).ran).toEqual(expected);
    await s.setMode("inherit-on-read");
    expect((await s.login()).ran).toEqual(expected);
  });
});

/**
 * The one difference that remains. Read-time inheritance runs the action a
 * shared hook points at; the config sync copies an action only when the action
 * is shared itself.
 */
describe.each(MODES)("shared hook, action not shared: $name", (mode) => {
  it(mode.synced ? "does not run" : "runs", async () => {
    const s = await setup(mode.ownDatabase);
    await s.createHook({ name: "claim", scope: "shared" }, "local");
    await enter(s, mode.synced);
    const { ran, claims } = await s.login();
    expect(ran).toEqual(mode.synced ? [] : ["claim"]);
    expect(claims.claim).toBe(mode.synced ? undefined : "ran");
  });
});

describe.each(MODES)("platform hooks are hidden: $name", (mode) => {
  it("from the child's hook list and execution records", async () => {
    const s = await setup(mode.ownDatabase);
    const hook = await s.createHook({ name: "claim", scope: "platform" });
    await enter(s, mode.synced);
    const executions: string[] = [];
    const create = s.child.actionExecutions.create;
    s.child.actionExecutions.create = async (tenantId, execution) => {
      const stored = await create(tenantId, execution);
      executions.push(stored.id);
      return stored;
    };
    expect((await s.login()).ran).toEqual(["claim"]);
    expect(executions).toHaveLength(1);

    const authorization = `Bearer ${await childAdminToken(s.child)}`;
    const get = (path: string) =>
      s.request(`/api/v2${path}`, { headers: { authorization } });

    const list = await get("/hooks");
    expect(list.status, await list.clone().text()).toBe(200);
    expect(await list.json()).toEqual([]);
    expect((await get(`/hooks/${hook.hook_id}`)).status).toBe(404);
    expect((await get(`/actions/executions/${executions[0]}`)).status).toBe(
      404,
    );
  });
});

/** A management token of the child tenant itself, not of the control plane. */
async function childAdminToken(data: DataAdapters) {
  const { createX509Certificate } = init({ dataAdapter: data });
  const signingKey = await createX509Certificate({ name: "CN=test" });
  await data.keys.create({ ...signingKey, type: "jwt_signing" });
  const der = Buffer.from(
    (signingKey.pkcs7 ?? "").replace(/-----[^-]+-----|\s/g, ""),
    "base64",
  );
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const encode = (value: unknown) =>
    encodeBase64Url(new TextEncoder().encode(JSON.stringify(value)));
  const now = Math.floor(Date.now() / 1000);
  const input = `${encode({ alg: "RS256", typ: "JWT", kid: signingKey.kid })}.${encode(
    {
      iss: ISSUER,
      aud: "urn:authhero:management",
      sub: "admin",
      tenant_id: CHILD,
      permissions: ["read:hooks", "read:actions"],
      iat: now,
      exp: now + 3600,
    },
  )}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${encodeBase64Url(new Uint8Array(signature))}`;
}
