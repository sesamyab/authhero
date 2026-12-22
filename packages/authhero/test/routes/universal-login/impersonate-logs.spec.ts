import { describe, it, expect, vi } from "vitest";
import { LogType, LogTypes } from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { getAdminToken } from "../../helpers/token";
import {
  ACTOR_EMAIL,
  ACTOR_ID,
  SESSION_ID,
  SUBJECT_EMAIL,
  SUBJECT_ID,
  TestServer,
  authorize,
  exchangeCode,
  impersonate,
  impersonateAndExchange,
  seedLogin,
  seedUsers,
  submit,
} from "../../helpers/impersonation";

const IMPERSONATION = {
  impersonator: { user_id: ACTOR_ID, email: ACTOR_EMAIL },
  user: { user_id: SUBJECT_ID, email: SUBJECT_EMAIL },
};

describe.each([true, false])("impersonation logs (outbox: %s)", (outbox) => {
  async function setup() {
    const server = await getTestServer({ outbox });
    await seedUsers(server.env);
    return server;
  }

  /** The entries of a type, once the background writes are done. */
  async function logsOf(server: TestServer, type: LogType, count = 1) {
    return vi.waitFor(async () => {
      const { logs } = await server.env.data.logs.list("tenantId", {
        per_page: 100,
      });
      const found = logs.filter((log) => log.type === type);
      expect(found).toHaveLength(count);
      return found;
    });
  }

  async function expectActor(server: TestServer, logId: string) {
    if (!outbox) return;
    const [event] = (await server.env.data.outbox?.getByIds([logId])) ?? [];
    expect(event).toMatchObject({
      category: "admin_action",
      actor: { type: "admin", id: ACTOR_ID, email: ACTOR_EMAIL },
      details: { impersonation: IMPERSONATION },
    });
  }

  it("the start is found from either user", async () => {
    const server = await setup();
    await impersonate(server);

    const logs = await logsOf(server, LogTypes.SUCCESS_IMPERSONATION, 2);

    expect(logs.map((log) => [log.user_id, log.user_name]).sort()).toEqual([
      [ACTOR_ID, ACTOR_EMAIL],
      [SUBJECT_ID, SUBJECT_EMAIL],
    ]);
    for (const log of logs) {
      expect(log.details).toMatchObject({ impersonation: IMPERSONATION });
      await expectActor(server, log.log_id);
    }
  });

  it("the code exchange is about the user, by the impersonator", async () => {
    const server = await setup();
    await impersonateAndExchange(server);

    const [log] = await logsOf(
      server,
      LogTypes.SUCCESS_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
    );

    expect(log).toMatchObject({
      user_id: SUBJECT_ID,
      user_name: SUBJECT_EMAIL,
      details: { impersonation: IMPERSONATION },
    });
    expect(Object.keys(log?.details ?? {})[0]).toBe("impersonation");
    expect(log?.connection || "").toBe("");
    expect(log?.strategy || "").toBe("");
    expect(log?.strategy_type || "").toBe("");
    await expectActor(server, log?.log_id ?? "");
  });

  it("a code that is used twice", async () => {
    const server = await setup();
    const { redirect } = await impersonate(server);
    const code = redirect.searchParams.get("code");
    await exchangeCode(server, code);
    expect((await exchangeCode(server, code)).status).toBe(403);

    const [log] = await logsOf(
      server,
      LogTypes.FAILED_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
    );

    expect(log).toMatchObject({
      user_id: SUBJECT_ID,
      details: { impersonation: IMPERSONATION },
    });
    expect(log?.connection || "").toBe("");
  });

  it("an unknown user", async () => {
    const server = await setup();
    const state = await seedLogin(server.env);
    await submit(server, state, { impersonate: "true", user_id: "auth0|none" });

    const [log] = await logsOf(server, LogTypes.FAILED_IMPERSONATION);

    expect(log).toMatchObject({
      user_id: ACTOR_ID,
      user_name: ACTOR_EMAIL,
      details: {
        impersonation: {
          impersonator: IMPERSONATION.impersonator,
          user: { user_id: "auth0|none" },
        },
      },
    });
  });

  it("a refused login leaves no success entry", async () => {
    const server = await setup();
    const state = await seedLogin(server.env, {
      scope: "openid unauthorized:scope",
      audience: "https://unregistered-api.example.com/",
    });
    const response = await submit(server, state, {
      impersonate: "true",
      user_id: SUBJECT_ID,
    });
    expect(response.status).toBe(403);

    await logsOf(server, LogTypes.FAILED_IMPERSONATION);
    await logsOf(server, LogTypes.SUCCESS_IMPERSONATION, 0);
  });

  it("silent authentication", async () => {
    const server = await setup();
    await impersonateAndExchange(server);
    await authorize(server, { prompt: "none" });

    const [log] = await logsOf(server, LogTypes.FAILED_SILENT_AUTH);

    expect(log).toMatchObject({
      user_id: SUBJECT_ID,
      details: { impersonation: IMPERSONATION },
    });
    await expectActor(server, log?.log_id ?? "");
  });

  it.each(["/v2/logout", "/oidc/logout"])("%s", async (path) => {
    const server = await setup();
    const { tokens } = await impersonateAndExchange(server);
    const query =
      path === "/v2/logout"
        ? "client_id=clientId"
        : `id_token_hint=${tokens.id_token}`;
    await server.oauthApp.request(
      `${path}?${query}`,
      { headers: { cookie: `tenantId-auth-token=${SESSION_ID}` } },
      server.env,
    );

    const [log] = await logsOf(server, LogTypes.SUCCESS_LOGOUT);

    expect(log).toMatchObject({
      user_id: ACTOR_ID,
      user_name: ACTOR_EMAIL,
      details: { impersonation: IMPERSONATION },
    });
    await expectActor(server, log?.log_id ?? "");
  });

  it("a Management API call with an impersonated token", async () => {
    const server = await setup();
    const token = await getAdminToken({
      user_id: SUBJECT_ID,
      act: { sub: ACTOR_ID },
    });
    const response = await server.managementApp.request(
      "/roles",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": "tenantId",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "a-role" }),
      },
      server.env,
    );
    expect(response.status).toBe(201);

    const [log] = await logsOf(server, LogTypes.SUCCESS_API_OPERATION);

    expect(log).toMatchObject({
      user_id: SUBJECT_ID,
      details: { impersonation: IMPERSONATION },
    });
    await expectActor(server, log?.log_id ?? "");
  });

  it("an ordinary login is not marked", async () => {
    const server = await setup();
    const state = await seedLogin(server.env);
    const response = await submit(server, state, { continue: "true" });
    const body: { redirect: string } = await response.json();
    await exchangeCode(server, new URL(body.redirect).searchParams.get("code"));

    const [log] = await logsOf(
      server,
      LogTypes.SUCCESS_EXCHANGE_AUTHORIZATION_CODE_FOR_ACCESS_TOKEN,
    );

    expect(log?.user_id).toBe(ACTOR_ID);
    expect(log?.connection).toBe("Username-Password-Authentication");
    expect(log?.details).not.toHaveProperty("impersonation");
  });
});
