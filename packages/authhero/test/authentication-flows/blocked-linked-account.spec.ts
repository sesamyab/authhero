import { describe, it, expect } from "vitest";
import { Strategy } from "@authhero/adapter-interfaces";
import { getTestServer } from "../helpers/test-server";
import { createTestRefreshToken } from "../helpers/refresh-token";
import { parseJWT } from "../../src/utils/jwt";

/**
 * A linked account signs in as its primary, and a blocked linked account cannot
 * sign in. Blocking also revokes its sessions and refresh tokens. They are left
 * in place here, so that each flow's own check is tested.
 */

const TENANT_ID = "tenantId";
const CALLBACK = "https://example.com/callback";
const PRIMARY_ID = "google-oauth2|primary";
const LINKED_ID = "auth0|linked";
const DEVICE = {
  last_ip: "",
  initial_ip: "",
  last_user_agent: "",
  initial_user_agent: "",
  initial_asn: "",
  last_asn: "",
};
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

async function setup(adapter: "kysely" | "drizzle") {
  const { env, oauthApp, u2App } = await getTestServer({ adapter });
  const { data } = env;
  await data.clients.update(TENANT_ID, "clientId", { is_first_party: true });
  for (const user_id of [PRIMARY_ID, LINKED_ID]) {
    const linked = user_id === LINKED_ID;
    await data.users.create(TENANT_ID, {
      user_id,
      email: "member@example.com",
      email_verified: true,
      provider: linked ? "auth0" : "google-oauth2",
      connection: linked ? Strategy.USERNAME_PASSWORD : "google-oauth2",
      is_social: !linked,
      linked_to: linked ? PRIMARY_ID : undefined,
    });
  }
  const loginSession = await data.loginSessions.create(TENANT_ID, {
    expires_at: inAnHour(),
    csrf_token: "csrfToken",
    authorization_url: "https://example.com/authorize",
    authParams: {
      client_id: "clientId",
      redirect_uri: CALLBACK,
      scope: "openid",
      audience: "https://example.com",
    },
  });
  await data.sessions.create(TENANT_ID, {
    id: "linkedSession",
    login_session_id: loginSession.id,
    user_id: LINKED_ID,
    clients: ["clientId"],
    expires_at: inAnHour(),
    used_at: new Date().toISOString(),
    device: DEVICE,
  });
  await data.sessions.create(TENANT_ID, {
    id: "primarySession",
    login_session_id: loginSession.id,
    user_id: PRIMARY_ID,
    clients: ["clientId"],
    expires_at: inAnHour(),
    used_at: new Date().toISOString(),
    device: DEVICE,
  });
  const { wireToken } = await createTestRefreshToken(env, TENANT_ID, {
    id: "linkedRefreshToken",
    login_id: loginSession.id,
    session_id: "linkedSession",
    user_id: LINKED_ID,
    client_id: "clientId",
    device: DEVICE,
    resource_servers: [{ audience: "https://example.com", scopes: "openid" }],
    rotating: false,
    family_id: "linkedRefreshToken",
    expires_at: inAnHour(),
    idle_expires_at: inAnHour(),
  });

  async function token(params: Record<string, string>) {
    const response = await oauthApp.request(
      "/oauth/token",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: "clientId",
          client_secret: "clientSecret",
          ...params,
        }).toString(),
      },
      env,
    );
    const body: { access_token?: string; error?: string } =
      await response.json();
    return {
      status: response.status,
      error: body.error,
      sub: body.access_token
        ? parseJWT(body.access_token)?.payload.sub
        : undefined,
    };
  }

  const cookie = `${TENANT_ID}-auth-token=linkedSession`;
  async function authorize(extra: Record<string, string> = {}) {
    const query = new URLSearchParams({
      client_id: "clientId",
      redirect_uri: CALLBACK,
      state: "state",
      nonce: "nonce",
      scope: "openid",
      response_type: "code",
      ...extra,
    });
    const response = await oauthApp.request(
      `/authorize?${query}`,
      { headers: { cookie } },
      env,
    );
    const location = new URL(response.headers.get("location") ?? "", CALLBACK);
    return {
      path: location.pathname,
      code: location.searchParams.get("code"),
      error: location.searchParams.get("error"),
    };
  }

  const flows = {
    refresh: () =>
      token({ grant_type: "refresh_token", refresh_token: wireToken }),
    code: async () => {
      await data.codes.create(TENANT_ID, {
        code_id: "linkedCode",
        code_type: "authorization_code",
        user_id: LINKED_ID,
        login_id: loginSession.id,
        redirect_uri: CALLBACK,
        expires_at: inAnHour(),
      });
      return token({
        grant_type: "authorization_code",
        code: "linkedCode",
        redirect_uri: CALLBACK,
      });
    },
    silent: () => authorize({ prompt: "none" }),
    sso: () => authorize(),
    ssoWithHint: () => authorize({ login_hint: "member@example.com" }),
    accountPage: async () => {
      const response = await u2App.request(
        `/screen/account?state=${loginSession.id}`,
        { headers: { cookie, "tenant-id": TENANT_ID } },
        env,
      );
      return { shown: (await response.text()).includes("member@example.com") };
    },
  };
  /**
   * A code for the primary: of a sign-in through the linked account, as hooks
   * leave it, or of one with a session of the primary's own.
   */
  const issueCodeOfPrimary = async (
    auth_connection?: string,
    session_id = "linkedSession",
  ) => {
    await data.loginSessions.update(TENANT_ID, loginSession.id, {
      session_id,
      user_id: PRIMARY_ID,
      auth_connection,
    });
    await data.codes.create(TENANT_ID, {
      code_id: "primaryCode",
      code_type: "authorization_code",
      user_id: PRIMARY_ID,
      login_id: loginSession.id,
      redirect_uri: CALLBACK,
      expires_at: inAnHour(),
    });
  };
  const redeemCodeOfPrimary = () =>
    token({
      grant_type: "authorization_code",
      code: "primaryCode",
      redirect_uri: CALLBACK,
    });
  const moveLinkedTo = async (connection: string) => {
    for (const name of ["second-db", "third-db"]) {
      await data.connections.create(TENANT_ID, {
        id: name,
        name,
        strategy: "auth0",
        options: {},
      });
    }
    await data.users.update(TENANT_ID, LINKED_ID, { connection });
  };
  const endSession = () =>
    data.sessions.update(TENANT_ID, "linkedSession", {
      revoked_at: new Date().toISOString(),
    });
  const deleteSession = async () => {
    await data.refreshTokens.remove(TENANT_ID, "linkedRefreshToken");
    await data.sessions.remove(TENANT_ID, "linkedSession");
  };
  const block = () =>
    data.users.update(TENANT_ID, LINKED_ID, { blocked: true });
  return {
    flows,
    block,
    issueCodeOfPrimary,
    redeemCodeOfPrimary,
    endSession,
    deleteSession,
    moveLinkedTo,
  };
}

const LOGIN_PAGE = {
  path: expect.stringContaining("/login"),
  code: null,
};

describe.each(["kysely", "drizzle"] as const)(
  "a blocked account that is linked to another one (%s)",
  { timeout: 30_000 },
  (adapter) => {
    it.each([
      [
        "refresh",
        { status: 200, sub: PRIMARY_ID },
        { status: 403, error: "invalid_grant" },
      ],
      [
        "code",
        { status: 200, sub: PRIMARY_ID },
        { status: 403, error: "access_denied" },
      ],
      [
        "silent",
        { code: expect.any(String) },
        { code: null, error: "login_required" },
      ],
      ["sso", { code: expect.any(String) }, LOGIN_PAGE],
      ["ssoWithHint", { code: expect.any(String) }, LOGIN_PAGE],
      ["accountPage", { shown: true }, { shown: false }],
    ] as const)(
      "%s works for a linked account, and is refused for a blocked one",
      async (flow, before, after) => {
        const open = await setup(adapter);
        expect(await open.flows[flow]()).toMatchObject(before);

        const blocked = await setup(adapter);
        await blocked.block();
        expect(await blocked.flows[flow]()).toMatchObject(after);
      },
    );

    it.each([
      ["revoked", "endSession"],
      ["deleted", "deleteSession"],
    ] as const)(
      "refuses a code for the primary when its session is %s",
      async (_, end) => {
        const server = await setup(adapter);
        await server.issueCodeOfPrimary();
        await server.block();
        await server[end]();
        expect(await server.redeemCodeOfPrimary()).toMatchObject({
          status: 403,
          sub: undefined,
        });
      },
    );

    it.each([
      ["refuses", Strategy.USERNAME_PASSWORD, Strategy.USERNAME_PASSWORD, 403],
      ["refuses", "google-oauth2", Strategy.USERNAME_PASSWORD, 403],
      // A name that is not one of the tenant's database connections.
      ["refuses", "second-db", "auth0", 403],
      ["refuses", Strategy.USERNAME_PASSWORD, "auth0", 403],
      ["refuses", "google-oauth2", "auth0", 403],
      ["refuses", "second-db", "third-db", 403],
    ] as const)(
      "%s a code of an ended session through %s when the account is in %s",
      async (_, connection, linkedConnection, status) => {
        const server = await setup(adapter);
        await server.moveLinkedTo(linkedConnection);
        await server.issueCodeOfPrimary(connection);
        await server.block();
        await server.endSession();
        expect(await server.redeemCodeOfPrimary()).toMatchObject({ status });
      },
    );

    it.each([
      ["revoked", "endSession"],
      ["deleted", "deleteSession"],
    ] as const)(
      "refuses a code when its session is %s and no account is blocked",
      async (_, end) => {
        const server = await setup(adapter);
        await server.issueCodeOfPrimary();
        await server[end]();
        // The kysely tables have foreign keys: the login session is deleted
        // with its session, and the code is refused before the session check.
        const loginSessionGone =
          adapter === "kysely" && end === "deleteSession";
        expect(await server.redeemCodeOfPrimary()).toEqual({
          status: 403,
          error: loginSessionGone ? undefined : "invalid_grant",
          sub: undefined,
        });
      },
    );

    it("accepts a code of the primary's other sign-ins", async () => {
      const server = await setup(adapter);
      await server.issueCodeOfPrimary(undefined, "primarySession");
      // Blocking ends the sessions of the linked account.
      await server.block();
      await server.endSession();
      expect(await server.redeemCodeOfPrimary()).toMatchObject({
        status: 200,
        sub: PRIMARY_ID,
      });
    });
  },
);
