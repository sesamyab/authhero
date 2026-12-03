import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import { HTTPException } from "hono/http-exception";
import {
  AuthorizationResponseMode,
  AuthorizationResponseType,
  CodeExecutor,
  LoginSessionState,
  LogTypes,
} from "@authhero/adapter-interfaces";
import { OnExecutePostLogin } from "../../src/types/Hooks";
import { getTestServer } from "../helpers/test-server";

type TestServer = Awaited<ReturnType<typeof getTestServer>>;
type TestEnv = TestServer["env"];
type ApiCall = { method: string; args: unknown[] };

const USER_ID = "email|userId";

const device = {
  last_ip: "",
  initial_ip: "",
  last_user_agent: "",
  initial_user_agent: "",
  initial_asn: "",
  last_asn: "",
};

async function setup(
  options: {
    /** API calls a post-login code action makes. */
    apiCalls?: ApiCall[];
    /** Makes the code action fail instead of returning its API calls. */
    actionFails?: boolean;
    hookMetadata?: Record<string, unknown>;
    onExecutePostLogin?: OnExecutePostLogin;
  } = {},
) {
  const runs: string[] = [];
  /** `event.transaction.id` of each run: the login session the action ran for. */
  const transactionIds: string[] = [];
  const codeExecutor: CodeExecutor = {
    async execute(params) {
      runs.push(params.triggerId);
      const transaction = params.event.transaction;
      if (
        typeof transaction === "object" &&
        transaction !== null &&
        "id" in transaction &&
        typeof transaction.id === "string"
      ) {
        transactionIds.push(transaction.id);
      }
      if (options.actionFails) {
        return { success: false, error: "boom", durationMs: 1, apiCalls: [] };
      }
      return {
        success: true,
        durationMs: 1,
        apiCalls: options.apiCalls ?? [],
        logs: [],
      };
    },
  };
  const server = await getTestServer({
    testTenantLanguage: "en",
    codeExecutor,
  });
  const { env } = server;

  // A factor is enabled, but the tenant policy does not require MFA.
  const tenant = await env.data.tenants.get("tenantId");
  await env.data.tenants.update("tenantId", {
    mfa: {
      ...tenant?.mfa,
      policy: "never",
      factors: {
        sms: false,
        email: false,
        push_notification: false,
        webauthn_roaming: false,
        webauthn_platform: false,
        recovery_code: false,
        duo: false,
        ...tenant?.mfa?.factors,
        otp: true,
      },
    },
  });

  if (options.apiCalls || options.actionFails) {
    const action = await env.data.actions.create("tenantId", {
      name: "post-login-action",
      code: "exports.onExecutePostLogin = async () => {};",
    });
    await env.data.hooks.create("tenantId", {
      trigger_id: "post-user-login",
      enabled: true,
      code_id: action.id,
      synchronous: true,
      ...(options.hookMetadata ? { metadata: options.hookMetadata } : {}),
    });
  }
  if (options.onExecutePostLogin) {
    env.hooks = { onExecutePostLogin: options.onExecutePostLogin };
  }

  return { server, env, runs, transactionIds };
}

/** A browser session of the test user, as an earlier interactive login left it. */
async function createSession(
  env: TestEnv,
  options: { completedMfa?: boolean; userId?: string } = {},
) {
  return env.data.sessions.create("tenantId", {
    id: "browserSession",
    user_id: options.userId ?? USER_ID,
    login_session_id: "earlierLoginSession",
    device,
    clients: ["clientId"],
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    idle_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    ...(options.completedMfa
      ? {
          authentication: {
            methods: [
              {
                name: "mfa",
                type: "totp",
                timestamp: new Date(Date.now() - 60_000).toISOString(),
              },
            ],
          },
        }
      : {}),
  });
}

async function createSecondClient(env: TestEnv) {
  await env.data.clients.create("tenantId", {
    client_id: "clientId2",
    client_secret: "clientSecret2",
    name: "Second Client",
    callbacks: ["https://second.example.com/callback"],
    web_origins: ["https://second.example.com"],
    client_metadata: { email_validation: "disabled" },
  });
}

function silentAuth(
  server: TestServer,
  sessionId: string,
  options: {
    clientId?: string;
    origin?: string;
    responseType?: AuthorizationResponseType;
    responseMode?: AuthorizationResponseMode | null;
  } = {},
) {
  const origin = options.origin ?? "https://example.com";
  const responseMode =
    options.responseMode === undefined
      ? AuthorizationResponseMode.WEB_MESSAGE
      : options.responseMode;
  return testClient(server.oauthApp, server.env).authorize.$get(
    {
      query: {
        client_id: options.clientId ?? "clientId",
        redirect_uri: `${origin}/callback`,
        state: "state",
        nonce: "nonce",
        scope: "openid",
        prompt: "none",
        response_type: options.responseType ?? AuthorizationResponseType.CODE,
        ...(responseMode ? { response_mode: responseMode } : {}),
      },
    },
    { headers: { origin, cookie: `tenantId-auth-token=${sessionId}` } },
  );
}

async function logsOfType(env: TestEnv, type: string) {
  const { logs } = await env.data.logs.list("tenantId", {
    page: 0,
    per_page: 100,
    include_totals: true,
  });
  return logs.filter((log) => log.type === type);
}

function jwtPayload(token: string): Record<string, unknown> {
  const payload: unknown = JSON.parse(
    Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
  );
  if (typeof payload !== "object" || payload === null) {
    throw new Error("token payload is not an object");
  }
  return { ...payload };
}

const requireMfa: ApiCall = { method: "multifactor.enable", args: ["any"] };

describe("post-login actions in silent authentication", () => {
  it("runs the code actions and issues the code", async () => {
    const { server, env, runs } = await setup({ apiCalls: [] });
    const session = await createSession(env);

    const response = await silentAuth(server, session.id);

    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/"code":"[^"]+"/);
    expect(runs).toEqual(["post-user-login"]);
  });

  it("issues the code when the tenant has no post-login actions", async () => {
    const { server, env, runs } = await setup();
    const session = await createSession(env);

    const response = await silentAuth(server, session.id);

    expect(await response.text()).toMatch(/"code":"[^"]+"/);
    expect(runs).toEqual([]);
  });

  it("gives the actions the client and prompt of the silent request", async () => {
    const seen: { client_id?: string; prompt?: string; user_id?: string }[] =
      [];
    const { server, env } = await setup({
      onExecutePostLogin: async (event) => {
        seen.push({
          client_id: event.client?.client_id,
          prompt: event.transaction?.prompt,
          user_id: event.user?.user_id,
        });
      },
    });
    await createSecondClient(env);
    const session = await createSession(env);

    const response = await silentAuth(server, session.id, {
      clientId: "clientId2",
      origin: "https://second.example.com",
    });

    expect(await response.text()).toMatch(/"code":"[^"]+"/);
    expect(seen).toEqual([
      { client_id: "clientId2", prompt: "none", user_id: USER_ID },
    ]);
  });

  it("logs a silent authentication, not a login", async () => {
    const { server, env } = await setup({ apiCalls: [] });
    const session = await createSession(env);
    const before = await env.data.users.get("tenantId", USER_ID);

    const response = await silentAuth(server, session.id);
    expect(await response.text()).toMatch(/"code":"[^"]+"/);

    expect(await logsOfType(env, LogTypes.SUCCESS_SILENT_AUTH)).toHaveLength(1);
    expect(await logsOfType(env, LogTypes.SUCCESS_LOGIN)).toHaveLength(0);
    const after = await env.data.users.get("tenantId", USER_ID);
    expect(after?.login_count).toBe(before?.login_count);
  });

  it("puts the claims an action sets on the tokens", async () => {
    const { server, env } = await setup({
      apiCalls: [
        {
          method: "accessToken.setCustomClaim",
          args: ["https://example.com/tier", "gold"],
        },
        {
          method: "idToken.setCustomClaim",
          args: ["https://example.com/tier", "gold"],
        },
      ],
    });
    const session = await createSession(env);

    const response = await silentAuth(server, session.id, {
      responseType: AuthorizationResponseType.TOKEN_ID_TOKEN,
    });
    const body = await response.text();
    const accessToken = body.match(/"access_token":"([^"]+)"/)?.[1] ?? "";
    const idToken = body.match(/"id_token":"([^"]+)"/)?.[1] ?? "";

    expect(jwtPayload(accessToken)["https://example.com/tier"]).toBe("gold");
    expect(jwtPayload(idToken)["https://example.com/tier"]).toBe("gold");
  });

  describe("an action requires MFA", () => {
    it("answers interaction_required when the session has not completed MFA", async () => {
      const { server, env, runs } = await setup({ apiCalls: [requireMfa] });
      const session = await createSession(env);

      const response = await silentAuth(server, session.id);

      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain('"error":"interaction_required"');
      expect(body).toContain("Multi-factor authentication required");
      expect(body).not.toContain('"code"');
      expect(body).not.toContain("access_token");
      expect(runs).toEqual(["post-user-login"]);

      const failed = await logsOfType(env, LogTypes.FAILED_SILENT_AUTH);
      expect(failed).toHaveLength(1);
      expect(failed[0]?.description).toBe(
        "Multi-factor authentication required",
      );
      expect(await logsOfType(env, LogTypes.SUCCESS_SILENT_AUTH)).toHaveLength(
        0,
      );

      // The session is left alone: it still points at its own login session
      // and keeps its cookie.
      const stored = await env.data.sessions.get("tenantId", session.id);
      expect(stored?.login_session_id).toBe("earlierLoginSession");
      expect(stored?.revoked_at).toBeFalsy();
      expect(response.headers.get("set-cookie")).toBeNull();
    });

    it("answers on the redirect_uri when no web message was asked for", async () => {
      const { server, env } = await setup({ apiCalls: [requireMfa] });
      const session = await createSession(env);

      const codeFlow = await silentAuth(server, session.id, {
        responseMode: null,
      });
      expect(codeFlow.status).toBe(302);
      const codeLocation = new URL(codeFlow.headers.get("location") ?? "");
      expect(codeLocation.origin + codeLocation.pathname).toBe(
        "https://example.com/callback",
      );
      expect(codeLocation.searchParams.get("error")).toBe(
        "interaction_required",
      );
      expect(codeLocation.searchParams.get("state")).toBe("state");
      expect(codeLocation.searchParams.get("code")).toBeNull();

      const implicit = await silentAuth(server, session.id, {
        responseMode: null,
        responseType: AuthorizationResponseType.TOKEN_ID_TOKEN,
      });
      expect(implicit.status).toBe(302);
      const fragment = new URLSearchParams(
        new URL(implicit.headers.get("location") ?? "").hash.slice(1),
      );
      expect(fragment.get("error")).toBe("interaction_required");
      expect(fragment.get("access_token")).toBeNull();
      expect(fragment.get("id_token")).toBeNull();
    });

    it("issues the code when the session completed MFA", async () => {
      const { server, env } = await setup({ apiCalls: [requireMfa] });
      const session = await createSession(env, { completedMfa: true });

      const response = await silentAuth(server, session.id);

      const body = await response.text();
      expect(body).toMatch(/"code":"[^"]+"/);
      expect(body).not.toContain("interaction_required");
    });

    it("evaluates the action for the application making the request", async () => {
      const { server, env } = await setup({
        onExecutePostLogin: async (event, api) => {
          if (event.client?.client_id === "clientId2") {
            api.multifactor.enable("any");
          }
        },
      });
      await createSecondClient(env);
      const session = await createSession(env);

      const first = await silentAuth(server, session.id);
      expect(await first.text()).toMatch(/"code":"[^"]+"/);

      const second = await silentAuth(server, session.id, {
        clientId: "clientId2",
        origin: "https://second.example.com",
      });
      const body = await second.text();
      expect(body).toContain('"error":"interaction_required"');
      expect(body).not.toContain('"code"');
    });

    it("does not count a session's MFA for another identity the action linked to", async () => {
      const PRIMARY_ID = "email|primaryUser";
      const { server, env } = await setup({
        onExecutePostLogin: async (event, api) => {
          await event.ctx.env.data.users.update("tenantId", USER_ID, {
            linked_to: PRIMARY_ID,
          });
          api.multifactor.enable("any");
        },
      });
      await env.data.users.create("tenantId", {
        user_id: PRIMARY_ID,
        email: "primary@example.com",
        email_verified: true,
        provider: "email",
        connection: "email",
        is_social: false,
      });
      const session = await createSession(env, { completedMfa: true });

      const response = await silentAuth(server, session.id);

      const body = await response.text();
      expect(body).toContain('"error":"interaction_required"');
      expect(body).not.toContain('"code"');
    });
  });

  describe("an action refuses the request", () => {
    it("answers access_denied with the action's reason", async () => {
      const { server, env } = await setup({
        apiCalls: [{ method: "access.deny", args: ["Not a member"] }],
      });
      const session = await createSession(env);

      const response = await silentAuth(server, session.id);

      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain('"error":"access_denied"');
      expect(body).toContain("Not a member");
      expect(body).not.toContain('"code"');

      const failed = await logsOfType(env, LogTypes.FAILED_SILENT_AUTH);
      expect(failed).toHaveLength(1);
      expect(failed[0]?.description).toBe("Not a member");
      expect(await logsOfType(env, LogTypes.FAILED_LOGIN)).toHaveLength(0);

      // The session survives a refusal of one request.
      const stored = await env.data.sessions.get("tenantId", session.id);
      expect(stored?.revoked_at).toBeFalsy();
      expect(stored?.login_session_id).toBe("earlierLoginSession");
    });

    it("answers on the redirect_uri and fails the login session", async () => {
      const { server, env, transactionIds } = await setup({
        apiCalls: [{ method: "access.deny", args: ["Not a member"] }],
      });
      const session = await createSession(env);

      const response = await silentAuth(server, session.id, {
        responseMode: null,
      });

      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("location") ?? "");
      expect(location.searchParams.get("error")).toBe("access_denied");
      expect(location.searchParams.get("error_description")).toBe(
        "Not a member",
      );
      expect(location.searchParams.get("code")).toBeNull();

      expect(transactionIds).toHaveLength(1);
      const loginSession = await env.data.loginSessions.get(
        "tenantId",
        transactionIds[0] ?? "",
      );
      expect(loginSession?.state).toBe(LoginSessionState.FAILED);
    });

    it("answers access_denied when a fail_closed action fails", async () => {
      const { server, env } = await setup({
        actionFails: true,
        hookMetadata: { fail_closed: true },
      });
      const session = await createSession(env);

      const response = await silentAuth(server, session.id);

      const body = await response.text();
      expect(body).toContain('"error":"access_denied"');
      expect(body).not.toContain('"code"');
    });

    it("answers access_denied when onExecutePostLogin throws a client error", async () => {
      const { server, env } = await setup({
        onExecutePostLogin: async () => {
          throw new HTTPException(403, { message: "Subscription ended" });
        },
      });
      const session = await createSession(env);

      const response = await silentAuth(server, session.id);

      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain('"error":"access_denied"');
      expect(body).toContain("Subscription ended");
      expect(body).not.toContain('"code"');
    });

    it("fails the request when onExecutePostLogin throws anything else", async () => {
      const { server, env } = await setup({
        onExecutePostLogin: async () => {
          throw new Error("hook bug");
        },
      });
      const session = await createSession(env);

      const response = await silentAuth(server, session.id);

      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain('"code"');
    });

    it("lets a failing action through when it is not fail_closed", async () => {
      const { server, env } = await setup({ actionFails: true });
      const session = await createSession(env);

      const response = await silentAuth(server, session.id);

      expect(await response.text()).toMatch(/"code":"[^"]+"/);
    });
  });

  it("answers interaction_required when onExecutePostLogin asks for a redirect", async () => {
    const { server, env, runs } = await setup({
      apiCalls: [],
      onExecutePostLogin: async (_event, api) => {
        api.redirect.sendUserTo("https://example.com/terms");
      },
    });
    const session = await createSession(env);

    const response = await silentAuth(server, session.id);

    const body = await response.text();
    expect(body).toContain('"error":"interaction_required"');
    expect(body).not.toContain('"code"');
    expect(body).not.toContain("https://example.com/terms");
    // As for an interactive login, the code actions don't run once the hook
    // has asked for a redirect.
    expect(runs).toEqual([]);
  });

  it("keeps the silent login session out of the interactive states", async () => {
    const { server, env } = await setup({ apiCalls: [requireMfa] });
    const session = await createSession(env, { completedMfa: true });

    const response = await silentAuth(server, session.id);
    const code = (await response.text()).match(/"code":"([^"]+)"/)?.[1] ?? "";
    const stored = await env.data.codes.get(
      "tenantId",
      code,
      "authorization_code",
    );
    const loginSession = await env.data.loginSessions.get(
      "tenantId",
      stored?.login_id ?? "",
    );

    expect(loginSession?.authParams.prompt).toBe("none");
    expect(loginSession?.state).not.toBe(
      LoginSessionState.AWAITING_CONTINUATION,
    );
    expect(loginSession?.state).not.toBe(LoginSessionState.AWAITING_MFA);
  });
});
