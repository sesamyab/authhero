import { describe, it, expect, vi, afterEach } from "vitest";
import { CodeExecutor, LogTypes, Strategy } from "@authhero/adapter-interfaces";
import { getTestServer } from "../helpers/test-server";
import { getAdminToken } from "../helpers/token";

// Logs about a user that an administrator acts on name that user in `user_id`,
// with the outbox on and off. The caller is carried separately.

const ADMIN_ID = "email|admin";
const TARGET_ID = "email|target";

type ServerArgs = Parameters<typeof getTestServer>[0];

const hookError = async () => {
  throw new Error("boom");
};

async function setup(args: ServerArgs) {
  const server = await getTestServer(args);
  const { env, managementApp } = server;

  await env.data.users.create("tenantId", {
    user_id: TARGET_ID,
    email: "target@example.com",
    email_verified: false,
    connection: "email",
    provider: "email",
    is_social: false,
  });

  const token = await getAdminToken({ user_id: ADMIN_ID });

  const request = (method: string, path: string, body?: unknown) =>
    managementApp.request(
      path,
      {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": "tenantId",
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      env,
    );

  const userPath = `/users/${encodeURIComponent(TARGET_ID)}`;

  /** The logs of one type, once there is at least one. */
  const logsOfType = (type: string) =>
    vi.waitFor(async () => {
      const { logs } = await env.data.logs.list("tenantId", {
        page: 0,
        per_page: 100,
        include_totals: false,
      });
      const matching = logs.filter((log) => log.type === type);
      expect(matching.length).toBeGreaterThan(0);
      return matching;
    });

  const expectSubject = async (type: string) => {
    for (const log of await logsOfType(type)) {
      expect(log.user_id, log.description).toBe(TARGET_ID);
    }
  };

  return { env, request, userPath, logsOfType, expectSubject };
}

for (const outbox of [false, true]) {
  describe(`user event log subject, outbox ${outbox ? "on" : "off"}`, () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("names the deleted user and records the caller", async () => {
      const { request, userPath, logsOfType } = await setup({ outbox });

      const response = await request("DELETE", userPath);
      expect(response.status).toBe(204);

      const [log] = await logsOfType(LogTypes.SUCCESS_USER_DELETION);
      expect(log?.user_id).toBe(TARGET_ID);
      expect(log?.details?.request?.auth?.user?.user_id).toBe(ADMIN_ID);
    });

    it("names the user when a pre-deletion hook fails", async () => {
      const { request, userPath, expectSubject } = await setup({
        outbox,
        hooks: { onExecutePreUserDeletion: hookError },
      });

      const response = await request("DELETE", userPath);
      expect(response.status).toBe(400);

      await expectSubject(LogTypes.FAILED_HOOK);
    });

    it("names the user when a pre-deletion webhook fails", async () => {
      const { env, request, userPath, expectSubject } = await setup({ outbox });
      await env.data.hooks.create("tenantId", {
        url: "https://example.com/hook",
        trigger_id: "pre-user-deletion",
        enabled: true,
        synchronous: true,
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("no", { status: 500 })),
      );

      await request("DELETE", userPath);

      await expectSubject(LogTypes.FAILED_HOOK);
    });

    it("names the user when a post-deletion hook fails", async () => {
      const { request, userPath, expectSubject } = await setup({
        outbox,
        hooks: { onExecutePostUserDeletion: hookError },
      });

      const response = await request("DELETE", userPath);
      expect(response.status).toBe(204);

      await expectSubject(LogTypes.FAILED_HOOK);
    });

    it("names the user when a pre-deletion Action fails", async () => {
      const codeExecutor: CodeExecutor = {
        async execute() {
          return {
            success: false,
            error: "boom",
            durationMs: 1,
            apiCalls: [],
          };
        },
      };
      const { env, request, userPath, expectSubject } = await setup({
        outbox,
        codeExecutor,
      });
      const action = await env.data.actions.create("tenantId", {
        name: "pre-deletion",
        code: "exports.handler = async () => {};",
      });
      await env.data.hooks.create("tenantId", {
        trigger_id: "pre-user-deletion",
        enabled: true,
        code_id: action.id,
        synchronous: true,
      });

      const response = await request("DELETE", userPath);
      expect(response.status).toBe(400);

      await expectSubject(LogTypes.FAILED_HOOK);
    });

    it("names the user when a pre-update hook fails", async () => {
      const { request, userPath, expectSubject } = await setup({
        outbox,
        hooks: { onExecutePreUserUpdate: hookError },
      });

      const response = await request("PATCH", userPath, { name: "New" });
      expect(response.status).toBe(400);

      await expectSubject(LogTypes.ACTIONS_EXECUTION_FAILED);
    });

    it("names the user whose email changed", async () => {
      const { request, userPath, expectSubject } = await setup({ outbox });

      const response = await request("PATCH", userPath, {
        email: "changed@example.com",
        connection: Strategy.EMAIL,
      });
      expect(response.status).toBe(200);

      await expectSubject(LogTypes.SUCCESS_CHANGE_EMAIL);
    });

    it("names the blocked user in the revocation log", async () => {
      const { env, request, userPath, expectSubject } = await setup({ outbox });
      const loginSession = await env.data.loginSessions.create("tenantId", {
        expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
        csrf_token: "csrf",
        authParams: { client_id: "clientId" },
      });
      await env.data.sessions.create("tenantId", {
        id: "session-id",
        user_id: TARGET_ID,
        used_at: new Date().toISOString(),
        login_session_id: loginSession.id,
        device: {
          last_ip: "",
          initial_ip: "",
          last_user_agent: "",
          initial_user_agent: "",
          initial_asn: "",
          last_asn: "",
        },
        expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
        idle_expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
        clients: ["clientId"],
      });

      const response = await request("PATCH", userPath, { blocked: true });
      expect(response.status).toBe(200);

      await expectSubject(LogTypes.SUCCESS_REVOCATION);
    });

    it("names the user whose grant was revoked", async () => {
      const { env, request, expectSubject } = await setup({ outbox });
      const grant = await env.data.grants!.create("tenantId", {
        user_id: TARGET_ID,
        clientID: "clientId",
        audience: "https://example.com",
        scope: ["openid"],
      });

      const response = await request("DELETE", `/grants/${grant.id}`);
      expect(response.status).toBe(204);

      await expectSubject(LogTypes.SUCCESS_REVOCATION);
    });
  });
}
