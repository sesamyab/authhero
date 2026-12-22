import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { createAnalyticsEngineActionExecutionsAdapter } from "../src/analytics-engine-action-executions";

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

/** Code with this in it makes the executor itself fail. */
const REJECTS = "the executor rejects";

const claimCode = (claim: string, value: string) =>
  `exports.onExecuteCredentialsExchange = async (event, api) => {
    api.accessToken.setCustomClaim("${claim}", "${value}");
  };`;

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
      if (params.code.includes(REJECTS)) throw "internal";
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
  const syncConfig = async (
    options: { dryRun?: boolean; force?: boolean; prune?: boolean } = {},
  ) => {
    if (!ownDatabase) {
      const block = await buildResolvedConfigBlock(cp, CHILD, {
        legacyControlPlane: CP,
      });
      return applyResolvedConfigBlock(block, cp, CHILD, {
        continueOnError: false,
        ...options,
      });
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
    return sync(CHILD, { dryRun: false, force: false, ...options });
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
  /** Logs in on the child and returns the raw token response. */
  const requestToken = async () => {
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
    return request("/oauth/token", {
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
  };

  /** Logs in on the child: the claims of the token, and what ran for it. */
  const login = async () => {
    const response = await requestToken();
    expect(response.status, await response.clone().text()).toBe(200);
    const claims = claimsOf(await response.json());
    return { claims, ran: [...executed].sort() };
  };

  const createHook = async (
    { name, scope, inheritable }: Omit<Case, "runs">,
    options: {
      /** The action's own scope is left unset. */
      actionNotShared?: boolean;
      metadata?: Record<string, unknown>;
      code?: string;
    } = {},
  ) => {
    const action = await cp.actions.create(CP, {
      name: `action-${name}`,
      code: options.code ?? claimCode(name, "ran"),
      secrets: [{ name: "KEY", value: "control-plane-secret" }],
      ...(options.actionNotShared
        ? {}
        : { scope: scope === "platform" ? "platform" : "shared" }),
    });
    return cp.hooks.create(CP, {
      trigger_id: "credentials-exchange",
      code_id: action.id,
      enabled: true,
      synchronous: true,
      scope,
      metadata: {
        ...(inheritable === undefined ? {} : { inheritable }),
        ...options.metadata,
      },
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
    requestToken,
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Puts the child in a mode, the way it is done in production. */
async function enter(s: Setup, synced: boolean) {
  await s.projectDefaults();
  await s.seedChild();
  if (synced) {
    expect((await s.syncConfig()).status).toBe("applied");
    await s.setMode("synced");
  }
}

describe.each(
  MODES.flatMap((mode) => [
    { ...mode, action: "shared", actionNotShared: false },
    { ...mode, action: "not shared", actionNotShared: true },
  ]),
)("control plane hooks, action $action: $name", (mode) => {
  let s: Setup;
  let result: Awaited<ReturnType<Setup["login"]>>;

  beforeEach(async () => {
    s = await setup(mode.ownDatabase);
    for (const hook of CASES) await s.createHook(hook, mode);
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

const DATABASES = [
  { name: "shared database", ownDatabase: false },
  { name: "own database", ownDatabase: true },
];

describe.each(
  DATABASES.flatMap((database) => [
    { ...database, action: "shared", actionNotShared: false },
    { ...database, action: "not shared", actionNotShared: true },
  ]),
)("switching a tenant to synced, action $action: $name", (options) => {
  const { ownDatabase } = options;
  it("runs each hook once before, during and after the switch", async () => {
    const s = await setup(ownDatabase);
    for (const hook of CASES) await s.createHook(hook, options);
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

describe.each(DATABASES)("an action copied for a hook: $name", (database) => {
  const { ownDatabase } = database;

  it("does not change on a second sync, and leaves no drift", async () => {
    const s = await setup(ownDatabase);
    await s.createHook(
      { name: "claim", scope: "shared" },
      { actionNotShared: true },
    );
    await enter(s, true);

    expect((await s.syncConfig()).status).toBe("up-to-date");
    const forced = await s.syncConfig({ force: true });
    expect(forced.changes).toEqual([]);
    // What `verify` runs for a synced tenant.
    expect((await s.syncConfig({ dryRun: true })).changes).toEqual([]);
    expect((await s.child.actions.list(CHILD)).actions).toHaveLength(1);
    expect((await s.login()).ran).toEqual(["claim"]);
  });

  it("follows the original, and goes when no published hook runs it", async () => {
    const s = await setup(ownDatabase);
    const hook = await s.createHook(
      { name: "claim", scope: "shared" },
      { actionNotShared: true },
    );
    await enter(s, true);
    const [original] = (await s.cp.actions.list(CP)).actions;
    await s.cp.actions.update(CP, original!.id, {
      code: claimCode("claim", "changed"),
    });
    await s.syncConfig();
    expect((await s.login()).claims.claim).toBe("changed");

    await s.cp.hooks.update(CP, hook.hook_id, { scope: "local" });
    const result = await s.syncConfig({ prune: true });
    expect(result.entities.action.deleted).toBe(1);
    expect((await s.child.actions.list(CHILD)).actions).toEqual([]);
    expect((await s.login()).ran).toEqual([]);
  });

  it("keeps its own scope when the action is shared too", async () => {
    const s = await setup(ownDatabase);
    await s.createHook({ name: "claim", scope: "shared" });
    await enter(s, true);
    const { actions } = await s.child.actions.list(CHILD);
    expect(actions.map((a) => a.scope)).toEqual(["shared"]);
  });
});

describe.each(
  MODES.flatMap((mode) => [
    { ...mode, action: "shared", actionNotShared: false },
    { ...mode, action: "not shared", actionNotShared: true },
  ]),
)(
  "the tenant has an action with the same name, action $action: $name",
  (mode) => {
    it("runs the control plane's code and leaves the tenant's action alone", async () => {
      const s = await setup(mode.ownDatabase);
      await s.createHook({ name: "claim", scope: "shared" }, mode);
      await s.projectDefaults();
      await s.seedChild();
      const { id } = await s.child.actions.create(CHILD, {
        name: "action-claim",
        code: claimCode("claim", "from the tenant"),
        secrets: [{ name: "KEY", value: "tenant-secret" }],
      });
      const own = await s.child.actions.get(CHILD, id);
      if (mode.synced) {
        await s.syncConfig();
        await s.setMode("synced");
      }

      const { ran, claims } = await s.login();
      expect(ran).toEqual(["claim"]);
      expect(claims.claim).toBe("ran");
      expect(await s.child.actions.get(CHILD, id)).toEqual(own);

      // The tenant's own hook still runs the tenant's own action.
      await s.child.hooks.create(CHILD, {
        trigger_id: "credentials-exchange",
        code_id: id,
        enabled: true,
        synchronous: true,
        priority: -1,
      });
      expect((await s.login()).ran).toEqual(["claim", "claim"]);
      if (mode.synced) {
        expect((await s.syncConfig({ force: true })).status).toBe("applied");
        expect((await s.login()).ran).toEqual(["claim", "claim"]);
      }
    });
  },
);

describe.each(MODES)("fail_closed, action not shared: $name", (mode) => {
  it("lets logins through when the action works, and denies when it fails", async () => {
    const s = await setup(mode.ownDatabase);
    await s.createHook(
      { name: "claim", scope: "shared" },
      { actionNotShared: true, metadata: { fail_closed: true } },
    );
    await enter(s, mode.synced);
    expect((await s.login()).ran).toEqual(["claim"]);

    await s.createHook(
      { name: "broken", scope: "shared" },
      {
        actionNotShared: true,
        metadata: { fail_closed: true },
        code: `exports.onExecuteCredentialsExchange = async () => {
          throw new Error("broken");
        };`,
      },
    );
    await s.projectDefaults();
    if (mode.synced) await s.syncConfig();
    expect((await s.requestToken()).status).toBe(400);
  });
});

/** Keeps the ids of the execution records the child writes. */
function recordExecutions(s: Setup): string[] {
  const executions: string[] = [];
  const create = s.child.actionExecutions.create;
  s.child.actionExecutions.create = async (tenantId, execution) => {
    const stored = await create(tenantId, execution);
    executions.push(stored.id);
    return stored;
  };
  return executions;
}

describe.each(MODES)("the action of a shared hook is hidden: $name", (mode) => {
  it("from the child's management API", async () => {
    const s = await setup(mode.ownDatabase);
    await s.createHook(
      { name: "claim", scope: "shared" },
      { actionNotShared: true },
    );
    await enter(s, mode.synced);
    // Same name on purpose: the tenant keeps seeing its own.
    const own = await s.child.actions.create(CHILD, {
      name: "action-claim",
      code: claimCode("own", "ran"),
    });
    const executions = recordExecutions(s);
    await s.login();
    const stored = (await s.child.actions.list(CHILD)).actions.find(
      (a) => a.id !== own.id,
    );
    const [original] = (await s.cp.actions.list(CP)).actions;
    const hiddenId = stored?.id ?? original!.id;
    const ownHook = await s.child.hooks.create(CHILD, {
      trigger_id: "credentials-exchange",
      code_id: own.id,
      enabled: true,
      synchronous: true,
    });
    await s.login();

    const authorization = `Bearer ${await childAdminToken(s.child)}`;
    const call = (path: string, method = "GET", body?: unknown) =>
      s.request(`/api/v2${path}`, {
        method,
        headers: { authorization, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });

    const list = await call("/actions/actions");
    const listed = await list.text();
    expect(list.status, listed).toBe(200);
    expect(listed).toContain(own.id);
    expect(listed).not.toContain(hiddenId);
    const path = `/actions/actions/${hiddenId}`;
    expect((await call(path)).status).toBe(404);
    expect((await call(path, "PATCH", { name: "mine" })).status).toBe(404);
    expect((await call(`${path}/deploy`, "POST")).status).toBe(404);
    expect((await call(path, "DELETE")).status).toBe(404);
    if (mode.synced) {
      expect(
        (
          await call("/hooks", "POST", {
            trigger_id: "credentials-exchange",
            code_id: hiddenId,
            enabled: true,
          })
        ).status,
      ).toBe(404);
    }

    // The first record holds the hidden action only, the second both.
    expect(executions).toHaveLength(2);
    const execution = (id?: string) => call(`/actions/executions/${id}`);
    expect((await execution(executions[0])).status).toBe(404);
    const both = await execution(executions[1]);
    const shown: unknown = await both.json();
    expect(shown).toMatchObject({
      results: [{ action_name: "action-claim", error: null }],
    });
    expect(JSON.stringify(shown)).not.toMatch(/hidden|action_id/);
    expect(isRecord(shown) && shown.results).toHaveLength(1);

    // The hook itself is shared: a synced tenant sees it and may edit it.
    const copy = (await s.child.hooks.list(CHILD)).hooks.find(
      (h) => h.hook_id !== ownHook.hook_id,
    );
    expect(!!copy).toBe(mode.synced);
    if (!copy) return;
    const read = await call(`/hooks/${copy.hook_id}`);
    const {
      created_at: _c,
      updated_at: _u,
      ...record
    } = Object(await read.json());
    const saved = await call(`/hooks/${copy.hook_id}`, "PATCH", record);
    expect(saved.status, await saved.text()).toBe(200);
    expect((await s.login()).ran).toEqual(["claim", "own"]);

    // Replacing the trigger's bindings only replaces the listed ones.
    const bindings = await call(
      "/actions/triggers/credentials-exchange/bindings",
      "PATCH",
      { bindings: [{ ref: { type: "action_id", value: own.id } }] },
    );
    expect(bindings.status, await bindings.text()).toBe(200);
    expect((await s.login()).ran).toEqual(["claim", "own"]);
  });
});

describe.each(MODES)("platform hooks are hidden: $name", (mode) => {
  it("from the child's hook list and execution records", async () => {
    const s = await setup(mode.ownDatabase);
    const hook = await s.createHook({ name: "claim", scope: "platform" });
    await enter(s, mode.synced);
    const executions = recordExecutions(s);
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

describe.each(MODES)(
  "a hidden action's records after its hook is gone: $name",
  (mode) => {
    it.each([
      ["works", "console.log('internal');"],
      ["denies", "api.access.deny('denied', 'internal');"],
      ["can't be executed", `// ${REJECTS}`],
    ])("stay hidden when the action %s", async (_name, statement) => {
      const s = await setup(mode.ownDatabase);
      const hook = await s.createHook(
        { name: "claim", scope: "shared" },
        {
          actionNotShared: true,
          code: `exports.onExecuteCredentialsExchange = async (event, api) => { ${statement} };`,
        },
      );
      await enter(s, mode.synced);
      // The tenant's own action has the same name and runs first.
      const own = await s.child.actions.create(CHILD, {
        name: "action-claim",
        code: claimCode("own", "ran"),
      });
      await s.child.hooks.create(CHILD, {
        trigger_id: "credentials-exchange",
        code_id: own.id,
        enabled: true,
        synchronous: true,
        priority: 10,
      });
      const executions = recordExecutions(s);
      await s.requestToken();
      expect(executions).toHaveLength(1);
      const stored = await s.child.actionExecutions.get(CHILD, executions[0]!);
      expect(stored?.results.map((r) => !!r.hidden).sort()).toEqual([
        false,
        true,
      ]);

      await s.cp.hooks.remove(CP, hook.hook_id);
      // Defaults already in the tenant's own database are not removed there.
      if (mode.ownDatabase) await s.child.hooks.remove(CP, hook.hook_id);
      if (mode.synced) await s.syncConfig({ prune: true });
      expect((await s.login()).ran).toEqual(["own"]);

      const authorization = `Bearer ${await childAdminToken(s.child)}`;
      const get = (path: string) =>
        s.request(`/api/v2/actions/executions/${executions[0]}${path}`, {
          headers: { authorization },
        });
      const shown: unknown = await (await get("")).json();
      expect(isRecord(shown) && shown.results).toEqual([
        expect.objectContaining({ action_name: "action-claim", error: null }),
      ]);
      expect(await (await get("/logs")).text()).not.toContain("internal");
    });
  },
);

describe.each(MODES)("records in Analytics Engine: $name", (mode) => {
  afterEach(() => vi.unstubAllGlobals());

  it("hide a failed action whose error does not fit, not the tenant's own of the same name", async () => {
    const s = await setup(mode.ownDatabase);
    await s.createHook(
      { name: "claim", scope: "shared" },
      {
        actionNotShared: true,
        code: `exports.onExecuteCredentialsExchange = async () => {
          console.log("internal");
          throw new Error("internal ".repeat(300));
        };`,
      },
    );
    await enter(s, mode.synced);
    const own = await s.child.actions.create(CHILD, {
      name: "action-claim",
      code: `exports.onExecuteCredentialsExchange = async () => {
        console.log("of the tenant");
      };`,
    });
    await s.child.hooks.create(CHILD, {
      trigger_id: "credentials-exchange",
      code_id: own.id,
      enabled: true,
      synchronous: true,
    });

    const rows: Record<string, unknown>[] = [];
    const stored = createAnalyticsEngineActionExecutionsAdapter({
      accountId: "account",
      apiToken: "token",
      analyticsEngineBinding: {
        writeDataPoint: ({ blobs = [], indexes = [] } = {}) => {
          rows.push({
            index1: indexes[0],
            ...Object.fromEntries(blobs.map((b, i) => [`blob${i + 1}`, b])),
          });
        },
      },
    });
    s.child.actionExecutions.create = stored.create;
    s.child.actionExecutions.get = stored.get;
    await s.login();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    if (!row) return;
    expect(JSON.parse(String(row.blob4))).toHaveLength(2);

    const authorization = `Bearer ${await childAdminToken(s.child)}`;
    vi.stubGlobal("fetch", async () =>
      Response.json({ success: true, data: [row] }),
    );
    const get = async (path = "") => {
      const response = await s.request(
        `/api/v2/actions/executions/${row.blob1}${path}`,
        { headers: { authorization } },
      );
      return { status: response.status, text: await response.text() };
    };
    const record = await get();
    expect(JSON.parse(record.text).results).toEqual([
      expect.objectContaining({ action_name: "action-claim", error: null }),
    ]);
    expect(record.text).not.toContain("internal");
    const logs = await get("/logs");
    expect(logs.text).toContain("of the tenant");
    expect(logs.text).not.toContain("internal");

    // An older row: results cut in the middle, and logs without a mark, of an
    // action that has been renamed since.
    row.blob4 = '[{"action_name":"old-name","error":{"msg":"inter[truncated]';
    row.blob5 = JSON.stringify([
      {
        action_name: "old-name",
        lines: [{ level: "log", message: "internal" }],
      },
    ]);
    expect(await get("/logs")).toEqual({
      status: 200,
      text: JSON.stringify({ logs: [] }),
    });
    // The control plane still gets all of it.
    expect((await stored.get(CHILD, String(row.blob1)))?.logs).toHaveLength(1);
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
      permissions: ["create", "read", "update", "delete"].flatMap((verb) => [
        `${verb}:hooks`,
        `${verb}:actions`,
      ]),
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
