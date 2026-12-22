import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import createAdapters from "@authhero/kysely-adapter";
import {
  CodeExecutor,
  TRIGGER_FUNCTION_NAMES,
  DataAdapters,
  decodeBase64Url,
  encodeBase64Url,
} from "@authhero/adapter-interfaces";
import {
  LocalCodeExecutor,
  createDefaultDestinations,
  createEncryptedDataAdapter,
  init,
  loadEncryptionKey,
} from "authhero";
import { initMultiTenant, MultiTenantConfig } from "../src/init";
import { withRuntimeFallback } from "../src/middleware/settings-inheritance";
import {
  applyResolvedConfigBlock,
  buildResolvedConfigBlock,
} from "../src/rollout/resolved-sync";
import { createMigratedDb } from "./helpers/migrated-db";

const CP = "control_plane";
const CHILD = "child";
const ISSUER = "https://auth.example.com/";
const EMAIL = "user@example.com";
const env = {
  ISSUER,
  AUTH_URL: "https://auth.example.com",
  ENVIRONMENT: "test",
};

const EXCHANGE_CODE = `
exports.onExecuteCredentialsExchange = async (event, api) => {
  api.accessToken.setCustomClaim("from_control_plane", event.secrets.MARK || "no-secret");
};
`;

const tokenResponse = z.object({
  access_token: z.string(),
  refresh_token: z.string().optional(),
});

function claimsOf(token: string): Record<string, unknown> {
  const payload = new TextDecoder().decode(
    decodeBase64Url(token.split(".")[1] ?? ""),
  );
  return z.record(z.string(), z.unknown()).parse(JSON.parse(payload));
}

function pemToDer(pem: string): ArrayBuffer {
  const base64 = pem.replace(/-----[^-]+-----/g, "").replace(/\s/g, "");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer;
}

async function signRs256(pem: string, kid: string, claims: object) {
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(pem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const encode = (value: unknown) =>
    encodeBase64Url(new TextEncoder().encode(JSON.stringify(value)));
  const input = `${encode({ alg: "RS256", typ: "JWT", kid })}.${encode(claims)}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(input),
  );
  return `${input}.${encodeBase64Url(new Uint8Array(signature))}`;
}

type Execution = Parameters<CodeExecutor["execute"]>[0];

describe("code hooks inherited at read time", () => {
  let raw: DataAdapters;
  let data: DataAdapters;
  let executed: Execution[];
  let adminToken: string;
  let codeCount: number;

  const start = (config: Partial<MultiTenantConfig> = {}) => {
    const local = new LocalCodeExecutor();
    const { app } = initMultiTenant({
      dataAdapter: data,
      controlPlane: { tenantId: CP, clientId: "control-plane-client" },
      configSyncCacheTtlMs: 0,
      codeExecutor: {
        execute: (params) => {
          executed.push(params);
          return local.execute(params);
        },
      },
      ...config,
    });
    return app;
  };
  type App = ReturnType<typeof start>;

  const token = async (app: App, form: Record<string, string>) => {
    const response = await app.request(
      "/oauth/token",
      {
        method: "POST",
        headers: {
          "tenant-id": CHILD,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ client_id: "child-client", ...form }),
      },
      env,
    );
    expect(response.status, await response.clone().text()).toBe(200);
    const body = tokenResponse.parse(await response.json());
    return { ...body, claims: claimsOf(body.access_token) };
  };

  const createOtp = async () => {
    const expires_at = new Date(Date.now() + 600_000).toISOString();
    const session = await data.loginSessions.create(CHILD, {
      expires_at,
      csrf_token: "csrf",
      authParams: {
        client_id: "child-client",
        username: EMAIL,
        scope: "openid offline_access",
        audience: "https://api.example.com",
        redirect_uri: "https://child.example.com/callback",
      },
    });
    const otp = String(100000 + codeCount++);
    await data.codes.create(CHILD, {
      code_id: otp,
      code_type: "otp",
      login_id: session.id,
      expires_at,
      state: JSON.stringify({ recipient: EMAIL }),
    });
    return otp;
  };

  /** A user logging in on the child tenant with a one-time code. */
  const login = async (app: App) =>
    token(app, {
      grant_type: "http://auth0.com/oauth/grant-type/passwordless/otp",
      otp: await createOtp(),
      realm: "email",
      username: EMAIL,
    });

  const management = (
    app: App,
    method: string,
    path: string,
    body?: unknown,
    tenantId = CHILD,
  ) =>
    app.request(
      `/api/v2${path}`,
      {
        method,
        headers: {
          authorization: `Bearer ${adminToken}`,
          "tenant-id": tenantId,
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      env,
    );

  /** The reported configuration: a platform-scoped, enforced, inheritable hook. */
  const createControlPlaneHook = async (
    options: {
      trigger_id?: "credentials-exchange" | "post-user-login";
      code?: string;
      metadata?: Record<string, unknown>;
      /** `null` leaves it unset, so that `metadata.inheritable` decides. */
      scope?: "local" | "shared" | "platform" | null;
    } = {},
  ) => {
    const action = await data.actions.create(CP, {
      name: "platform-action",
      code: options.code ?? EXCHANGE_CODE,
      secrets: [{ name: "MARK", value: "platform-secret" }],
    });
    const hook = await data.hooks.create(CP, {
      trigger_id: options.trigger_id ?? "credentials-exchange",
      code_id: action.id,
      enabled: true,
      synchronous: true,
      metadata: options.metadata ?? { inheritable: true },
      ...(options.scope === null ? {} : { scope: options.scope ?? "platform" }),
      enforce: true,
      override: "none",
    });
    return { action, hook };
  };

  beforeEach(async () => {
    raw = createAdapters(await createMigratedDb());
    data = raw;
    executed = [];
    codeCount = 0;
    for (const id of [CP, CHILD]) {
      await data.tenants.create({
        id,
        friendly_name: id,
        audience: "https://api.example.com",
        sender_email: "login@example.com",
        sender_name: id,
      });
    }
    await data.clients.create(CHILD, {
      client_id: "child-client",
      name: "Child app",
      callbacks: ["https://child.example.com/callback"],
      token_endpoint_auth_method: "none",
    });
    await data.connections.create(CHILD, {
      id: "email",
      name: "email",
      strategy: "email",
      options: {},
    });
    await data.resourceServers.create(CHILD, {
      name: "API",
      identifier: "https://api.example.com",
      allow_offline_access: true,
    });
    await data.users.create(CHILD, {
      user_id: "email|user",
      email: EMAIL,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
    });
    const { createX509Certificate } = init({ dataAdapter: data });
    const key = await createX509Certificate({ name: "CN=test" });
    await data.keys.create({ ...key, type: "jwt_signing" });
    const now = Math.floor(Date.now() / 1000);
    adminToken = await signRs256(key.pkcs7 ?? "", key.kid, {
      iss: ISSUER,
      aud: "urn:authhero:management",
      sub: "admin",
      tenant_id: CP,
      permissions: [
        "read:hooks",
        "create:hooks",
        "read:actions",
        "read:users",
        "create:users",
        "update:users",
        "delete:users",
      ],
      iat: now,
      exp: now + 3600,
    });
  });

  it("adds the control plane hook's claim to a token of the child tenant", async () => {
    await createControlPlaneHook();

    const { claims } = await login(start());

    expect(claims.from_control_plane).toBe("platform-secret");
    expect(executed).toHaveLength(1);
  });

  it("keeps the event and the execution record in the child tenant", async () => {
    const { action } = await createControlPlaneHook();
    const records: Array<{ tenantId: string; names: string[] }> = [];
    const create = data.actionExecutions.create;
    data.actionExecutions.create = (tenantId, execution) => {
      records.push({
        tenantId,
        names: execution.results.map((r) => r.action_name),
      });
      return create(tenantId, execution);
    };

    await login(start());

    expect(executed[0]?.event).toMatchObject({
      user: { email: EMAIL },
      client: { client_id: "child-client" },
    });
    expect(executed[0]?.hookCodeId).toBe(action.id);
    expect(records).toEqual([{ tenantId: CHILD, names: ["platform-action"] }]);
  });

  it("runs on a refresh token exchange as well", async () => {
    await createControlPlaneHook();
    const app = start();
    const { refresh_token } = await login(app);

    const { claims } = await token(app, {
      grant_type: "refresh_token",
      refresh_token: refresh_token ?? "",
    });

    expect(claims.from_control_plane).toBe("platform-secret");
    expect(executed).toHaveLength(2);
  });

  it("decrypts the control plane's secrets", async () => {
    data = createEncryptedDataAdapter(
      raw,
      await loadEncryptionKey(btoa("k".repeat(32))),
    );
    const { action } = await createControlPlaneHook();
    const stored = await raw.actions.get(CP, action.id);
    expect(stored?.secrets?.[0]?.value).toMatch(/^enc:v1:/);

    const { claims } = await login(start());

    expect(claims.from_control_plane).toBe("platform-secret");
  });

  it("runs an inherited hook that points at hook code", async () => {
    const code = await data.hookCode.create(CP, {
      code: EXCHANGE_CODE,
      secrets: { MARK: "hook-code-secret" },
    });
    await data.hooks.create(CP, {
      trigger_id: "credentials-exchange",
      code_id: code.id,
      enabled: true,
      synchronous: true,
      metadata: { inheritable: true },
    });

    const { claims } = await login(start());

    expect(claims.from_control_plane).toBe("hook-code-secret");
  });

  it("does nothing when the hook is not inheritable", async () => {
    await createControlPlaneHook({ metadata: {}, scope: null });

    const { claims } = await login(start());

    expect(claims).not.toHaveProperty("from_control_plane");
    expect(executed).toEqual([]);
  });

  it.each([true, false])(
    "does not run control plane code for a child's own hook (code also inherited: %s)",
    async (inheritable) => {
      const { action, hook } = await createControlPlaneHook({
        metadata: { inheritable },
        scope: null,
        trigger_id: "post-user-login",
      });
      const app = start();
      const response = await management(app, "POST", "/hooks", {
        trigger_id: "credentials-exchange",
        code_id: action.id,
        enabled: true,
        synchronous: true,
        metadata: { inheritable: true },
      });
      expect(response.status).toBe(201);

      const { claims } = await login(app);

      expect(claims).not.toHaveProperty("from_control_plane");
      expect(
        executed.filter((e) => e.triggerId === "credentials-exchange"),
      ).toEqual([]);

      // Naming the inherited hook does not help either.
      const resolve = withRuntimeFallback(data, { controlPlaneTenantId: CP })
        .multiTenancyConfig?.resolveInheritedHook;
      const inherited = {
        tenant_id: CHILD,
        hook_id: hook.hook_id,
        code_id: action.id,
        trigger_id: "post-user-login",
      };
      expect(await resolve?.(inherited)).toEqual(
        inheritable ? { tenantId: CP } : undefined,
      );
      expect(
        await resolve?.({ ...inherited, trigger_id: "credentials-exchange" }),
      ).toBeUndefined();
      expect(
        await resolve?.({ ...inherited, code_id: "another-action" }),
      ).toBeUndefined();
    },
  );

  it("runs the control plane's code when the child has an action with the same id", async () => {
    const { action } = await createControlPlaneHook();
    // Ids are only unique per tenant in some adapters.
    const get = data.actions.get;
    data.actions.get = async (tenantId, id) =>
      tenantId === CHILD && id === action.id
        ? { ...action, tenant_id: CHILD, code: "throw new Error('shadow');" }
        : get(tenantId, id);

    const { claims } = await login(start());

    expect(claims.from_control_plane).toBe("platform-secret");
  });

  it("does nothing for a tenant that opted out of inheritance", async () => {
    await createControlPlaneHook();

    const { claims } = await login(
      start({
        resolveControlPlane: ({ tenant_id }) =>
          tenant_id === CHILD ? undefined : { tenantId: CP },
      }),
    );

    expect(claims).not.toHaveProperty("from_control_plane");
    expect(executed).toEqual([]);
  });

  it("runs once for a synced tenant, from its own copy", async () => {
    const { action } = await createControlPlaneHook();
    // The sync copies an action that is shared itself.
    await data.actions.update(CP, action.id, { scope: "platform" });
    const block = await buildResolvedConfigBlock(data, CHILD, {
      legacyControlPlane: CP,
    });
    await applyResolvedConfigBlock(block, data, CHILD, {
      continueOnError: false,
    });
    await data.tenants.update(CHILD, { config_sync: "synced" });
    const app = start();

    expect((await login(app)).claims.from_control_plane).toBe(
      "platform-secret",
    );
    expect(executed).toHaveLength(1);
    expect(executed[0]?.hookCodeId).not.toBe(action.id);

    // Back on inherit-on-read the copy still replaces the original.
    await data.tenants.update(CHILD, { config_sync: "inherit-on-read" });
    expect((await login(app)).claims.from_control_plane).toBe(
      "platform-secret",
    );
    expect(executed).toHaveLength(2);
    expect(executed[1]?.hookCodeId).not.toBe(action.id);
  });

  it("runs an inherited post-login hook", async () => {
    await createControlPlaneHook({
      trigger_id: "post-user-login",
      code: `exports.onExecutePostLogin = async (event, api) => {
        api.accessToken.setCustomClaim("post_login", event.secrets.MARK);
      };`,
    });

    const response = await start().request(
      "/co/authenticate",
      {
        method: "POST",
        headers: { "tenant-id": CHILD, "content-type": "application/json" },
        body: JSON.stringify({
          credential_type: "http://auth0.com/oauth/grant-type/passwordless/otp",
          client_id: "child-client",
          otp: await createOtp(),
          username: EMAIL,
          realm: "email",
        }),
      },
      env,
    );
    expect(response.status, await response.clone().text()).toBeLessThan(400);

    expect(executed.map((e) => e.triggerId)).toEqual(["post-user-login"]);
    expect(executed[0]?.event).toMatchObject({
      tenant: { id: CHILD },
      user: { email: EMAIL },
      secrets: { MARK: "platform-secret" },
    });
  });

  describe("user writes through the management API", () => {
    const TRIGGERS = [
      "validate-registration-username",
      "pre-user-registration",
      "post-user-registration",
      "pre-user-update",
      "post-user-update",
      "pre-user-deletion",
      "post-user-deletion",
    ] as const;

    const writeUser = async (app: App) => {
      const created = await management(app, "POST", "/users", {
        email: "new@example.com",
        connection: "email",
      });
      expect(created.status, await created.clone().text()).toBe(201);
      const { user_id } = z
        .object({ user_id: z.string() })
        .parse(await created.json());
      const path = `/users/${encodeURIComponent(user_id)}`;
      expect(
        (await management(app, "PATCH", path, { name: "New" })).status,
      ).toBe(200);
      expect((await management(app, "DELETE", path)).status).toBe(204);
    };

    const bindAll = async (metadata: Record<string, unknown>) => {
      const action = await data.actions.create(CP, {
        name: "lifecycle",
        code: TRIGGERS.map(
          (t) => `exports.${TRIGGER_FUNCTION_NAMES[t]} = async () => {};`,
        ).join("\n"),
        secrets: [{ name: "MARK", value: "platform-secret" }],
      });
      for (const trigger_id of TRIGGERS) {
        await data.hooks.create(CP, {
          trigger_id,
          code_id: action.id,
          enabled: true,
          synchronous: true,
          metadata,
        });
      }
    };

    // Registration validation only runs for sign-ups, not for admin writes.
    const expected = TRIGGERS.filter(
      (t) => t !== "validate-registration-username",
    );

    it("runs inherited hooks, before and after the write", async () => {
      await bindAll({ inheritable: true });
      await writeUser(start({ outbox: { enabled: true } }));

      expect(executed.map((e) => e.triggerId)).toEqual(expected);
      for (const { event } of executed) {
        expect(event.secrets).toEqual({ MARK: "platform-secret" });
      }
    });

    it("runs nothing that is not inheritable", async () => {
      await bindAll({});
      await writeUser(start({ outbox: { enabled: true } }));
      expect(executed).toEqual([]);
    });

    it("runs nothing for a tenant that opted out", async () => {
      await bindAll({ inheritable: true });
      await writeUser(
        start({
          outbox: { enabled: true },
          resolveControlPlane: ({ tenant_id }) =>
            tenant_id === CHILD ? undefined : { tenantId: CP },
        }),
      );
      expect(executed).toEqual([]);
    });
  });

  it("does not show the inherited hook, action or code to the child", async () => {
    const { action, hook } = await createControlPlaneHook();
    const app = start();
    await login(app);

    for (const path of [
      "/hooks",
      "/actions/actions",
      "/actions/triggers/credentials-exchange/bindings",
    ]) {
      const response = await management(app, "GET", path);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(action.id);
      expect(text).not.toContain(hook.hook_id);
      expect(text).not.toContain("platform-secret");
    }
    for (const path of [
      `/hooks/${hook.hook_id}`,
      `/actions/actions/${action.id}`,
    ]) {
      expect((await management(app, "GET", path)).status).toBe(404);
    }
  });

  it("runs an inherited hook when a scheduled outbox drain delivers the event", async () => {
    const action = await data.actions.create(CP, {
      name: "post-registration",
      code: "exports.onExecutePostUserRegistration = async () => {};",
      secrets: [{ name: "MARK", value: "platform-secret" }],
    });
    await data.hooks.create(CP, {
      trigger_id: "post-user-registration",
      code_id: action.id,
      enabled: true,
      synchronous: true,
      metadata: { inheritable: true },
    });
    const local = new LocalCodeExecutor();
    const destination = createDefaultDestinations({
      dataAdapter: withRuntimeFallback(data, { controlPlaneTenantId: CP }),
      codeExecutor: {
        execute: (params) => {
          executed.push(params);
          return local.execute(params);
        },
      },
    }).find((d) => d.name === "code-hooks");

    await destination?.deliver([
      {
        eventId: "event-1",
        tenantId: CHILD,
        triggerId: "post-user-registration",
        user: { user_id: "email|user" },
      },
    ]);

    expect(executed).toHaveLength(1);
    expect(executed[0]?.event).toMatchObject({
      tenant: { id: CHILD },
      secrets: { MARK: "platform-secret" },
    });
  });
});
