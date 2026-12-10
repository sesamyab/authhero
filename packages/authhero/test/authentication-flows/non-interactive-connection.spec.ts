import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import bcryptjs from "bcryptjs";
import {
  AuthorizationResponseType,
  ConnectionOptions,
} from "@authhero/adapter-interfaces";
import { getTestServer } from "../helpers/test-server";
import { u2Screen } from "../helpers/u2-screen";
import { getEnrichedClient } from "../../src/helpers/client";

// A database connection with `options.non_interactive` holds users that are
// created by server-side flows only. It is never offered for password login,
// signup or password reset, while the regular database connection next to it
// keeps working. Also covers Auth0's `disable_self_service_change_password`
// and `disable_signup` on the universal-login signup screen.

const LOGIN_DB = "Username-Password-Authentication"; // seeded
const SERVER_DB = "server-users";
const SERVER_DB_ID = "zz-server-users";
const PASSWORD = "fG%D0MV4bjb%xI";
const CALLBACK = "https://example.com/callback";

async function setup(
  options: {
    serverDbOptions?: ConnectionOptions;
    loginDbOptions?: ConnectionOptions;
  } = {},
) {
  const server = await getTestServer({
    testTenantLanguage: "en",
    mockEmail: true,
  });
  const { env } = server;
  await env.data.connections.create("tenantId", {
    id: SERVER_DB_ID,
    name: SERVER_DB,
    strategy: "auth0",
    options: options.serverDbOptions ?? { non_interactive: true },
  });
  if (options.loginDbOptions) {
    await env.data.connections.update("tenantId", LOGIN_DB, {
      options: options.loginDbOptions,
    });
  }
  for (const [client_id, connections] of [
    // The non-interactive connection listed first.
    ["serverFirstClient", [SERVER_DB_ID, LOGIN_DB, "email"]],
    ["loginFirstClient", [LOGIN_DB, SERVER_DB_ID, "email"]],
    // No other database connection.
    ["serverOnlyClient", [SERVER_DB_ID, "email"]],
    // No database connection at all: signup and reset fall back to the
    // generic Username-Password-Authentication name.
    ["noDatabaseClient", ["email"]],
  ] as const) {
    await env.data.clients.create("tenantId", {
      client_id,
      client_secret: `${client_id}Secret`,
      name: client_id,
      callbacks: [CALLBACK],
      allowed_logout_urls: [CALLBACK],
      web_origins: ["https://example.com"],
      client_metadata: { email_validation: "disabled" },
    });
    await env.data.clientConnections.updateByClient("tenantId", client_id, [
      ...connections,
    ]);
  }

  const oauthClient = testClient(server.oauthApp, env);
  const headers = { headers: { "tenant-id": "tenantId" } };

  const signup = (client_id: string, email: string, connection: string) =>
    oauthClient.dbconnections.signup.$post(
      { json: { email, password: PASSWORD, connection, client_id } },
      headers,
    );

  const changePassword = (
    client_id: string,
    email: string,
    connection: string,
  ) =>
    oauthClient.dbconnections.change_password.$post(
      { json: { email, connection, client_id } },
      headers,
    );

  const coAuthenticate = (client_id: string, username: string, realm: string) =>
    oauthClient.co.authenticate.$post({
      json: {
        client_id,
        credential_type: "http://auth0.com/oauth/grant-type/password-realm",
        realm,
        password: PASSWORD,
        username,
      },
    });

  const authorize = (client_id: string, query: Record<string, string> = {}) =>
    oauthClient.authorize.$get({
      query: {
        client_id,
        redirect_uri: CALLBACK,
        state: "state",
        nonce: "nonce",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
        ...query,
      },
    });

  /** /authorize, returning the login session state. */
  async function startLogin(
    client_id: string,
    query: Record<string, string> = {},
  ) {
    const response = await authorize(client_id, query);
    expect(response.status).toBe(302);
    const state = new URL(
      response.headers.get("location") ?? "",
      "https://example.com",
    ).searchParams.get("state");
    if (!state) throw new Error("No state");
    return state;
  }

  async function setUsername(state: string, username: string) {
    const loginSession = await env.data.loginSessions.get("tenantId", state);
    if (!loginSession) throw new Error("No login session");
    loginSession.authParams.username = username;
    await env.data.loginSessions.update("tenantId", state, loginSession);
  }

  async function u2PasswordLogin(client_id: string, username: string) {
    const state = await startLogin(client_id);
    await setUsername(state, username);
    return u2Screen(server.u2App, env, "enter-password").$post({
      query: { state },
      form: { password: PASSWORD },
    });
  }

  async function u2ForgotPassword(client_id: string, email: string) {
    const state = await startLogin(client_id);
    return u2Screen(server.u2App, env, "reset-password/request").$post({
      query: { state },
      form: { email },
    });
  }

  async function createUser(
    connection: string,
    email: string,
    withPassword = true,
  ) {
    const user_id = `auth0|${connection}-${email}`;
    await env.data.users.create("tenantId", {
      user_id,
      email,
      email_verified: true,
      provider: "auth0",
      connection,
      is_social: false,
    });
    if (withPassword) {
      await env.data.passwords.create("tenantId", {
        user_id,
        password: await bcryptjs.hash(PASSWORD, 4),
        algorithm: "bcrypt",
      });
    }
    return user_id;
  }

  async function usersWithEmail(email: string) {
    const { users } = await env.data.users.list("tenantId", {
      q: `email:${email}`,
    });
    return users;
  }

  return {
    ...server,
    signup,
    changePassword,
    coAuthenticate,
    authorize,
    startLogin,
    setUsername,
    u2PasswordLogin,
    u2ForgotPassword,
    createUser,
    usersWithEmail,
  };
}

describe("non-interactive database connections", () => {
  it("round-trips the option through the management API shape", async () => {
    const { env } = await setup();
    const connection = await env.data.connections.get("tenantId", SERVER_DB_ID);
    expect(connection?.options.non_interactive).toBe(true);
  });

  it("is left out of the client's login connections but kept for session transfer", async () => {
    const { env } = await setup();
    for (const clientId of ["serverFirstClient", "serverOnlyClient"]) {
      const client = await getEnrichedClient(env, clientId, "tenantId");
      expect(client.connections.map((c) => c.name)).not.toContain(SERVER_DB);
      expect(client.non_interactive_connections?.map((c) => c.name)).toEqual([
        SERVER_DB,
      ]);
    }
  });

  it("is never chosen as the client's database connection, in either order", async () => {
    const { env, signup, createUser, u2PasswordLogin } = await setup();
    for (const [clientId, email] of [
      ["serverFirstClient", "a@example.com"],
      ["loginFirstClient", "b@example.com"],
    ]) {
      const response = await signup(clientId, email, LOGIN_DB);
      expect(response.status).toBe(200);
      const body: { _id: string } = await response.json();
      expect((await env.data.users.get("tenantId", body._id))?.connection).toBe(
        LOGIN_DB,
      );
    }

    await createUser(LOGIN_DB, "login-user@example.com");
    const login = await u2PasswordLogin(
      "serverFirstClient",
      "login-user@example.com",
    );
    expect(login.status).toBe(302);
    expect(login.headers.get("location")).toContain("code=");
  });

  it("does not sign in a user of a non-interactive connection with a password", async () => {
    const { createUser, coAuthenticate, u2PasswordLogin } = await setup();
    // A password row that should never exist, to show it isn't used.
    await createUser(SERVER_DB, "server-user@example.com");

    expect(
      (await u2PasswordLogin("serverFirstClient", "server-user@example.com"))
        .status,
    ).toBe(400);
    expect(
      (await u2PasswordLogin("serverOnlyClient", "server-user@example.com"))
        .status,
    ).toBe(400);
    // Naming the connection as the realm is refused like a connection the
    // client doesn't enable.
    expect(
      (
        await coAuthenticate(
          "serverFirstClient",
          "server-user@example.com",
          SERVER_DB,
        )
      ).status,
    ).toBe(400);
    // The generic realm on a client without another database connection.
    expect(
      (
        await coAuthenticate(
          "serverOnlyClient",
          "server-user@example.com",
          LOGIN_DB,
        )
      ).status,
    ).toBe(403);
  });

  it("refuses /authorize?connection=<it> like a connection the client doesn't enable", async () => {
    const { authorize } = await setup();
    expect(
      (await authorize("serverFirstClient", { connection: SERVER_DB })).status,
    ).toBe(403);
  });

  it("refuses /dbconnections/signup into a non-interactive connection", async () => {
    const { signup, usersWithEmail } = await setup();
    expect(
      (await signup("serverFirstClient", "c@example.com", SERVER_DB)).status,
    ).toBe(400);
    expect(
      (await signup("serverOnlyClient", "d@example.com", LOGIN_DB)).status,
    ).toBe(400);
    expect(await usersWithEmail("c@example.com")).toEqual([]);
    expect(await usersWithEmail("d@example.com")).toEqual([]);
  });

  it("does not offer universal-login signup on a client whose only database connection is non-interactive", async () => {
    const { env, u2App, startLogin, usersWithEmail } = await setup();
    const state = await startLogin("serverOnlyClient", {
      screen_hint: "signup",
    });
    const response = await u2Screen(u2App, env, "signup").$post({
      query: { state },
      form: {
        email: "e@example.com",
        password: PASSWORD,
        re_password: PASSWORD,
      },
    });
    expect(response.status).not.toBe(302);
    expect(await usersWithEmail("e@example.com")).toEqual([]);
  });

  it("does not offer password reset on a non-interactive connection", async () => {
    const {
      env,
      getSentEmails,
      createUser,
      changePassword,
      u2ForgotPassword,
      usersWithEmail,
    } = await setup();
    const userId = await createUser(
      SERVER_DB,
      "server-user@example.com",
      false,
    );

    expect(
      (
        await changePassword(
          "serverFirstClient",
          "server-user@example.com",
          SERVER_DB,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await changePassword(
          "serverOnlyClient",
          "server-user@example.com",
          LOGIN_DB,
        )
      ).status,
    ).toBe(200);
    await u2ForgotPassword("serverOnlyClient", "server-user@example.com");
    await u2ForgotPassword("serverFirstClient", "server-user@example.com");
    // An unknown address on a client without another database connection
    // creates no user either.
    await u2ForgotPassword("serverOnlyClient", "unknown@example.com");
    expect(await usersWithEmail("unknown@example.com")).toEqual([]);

    expect(getSentEmails()).toEqual([]);
    expect(await env.data.passwords.get("tenantId", userId)).toBeNull();
    expect(
      (await usersWithEmail("server-user@example.com")).map((u) => u.user_id),
    ).toEqual([userId]);
  });
});

describe("a non-interactive Username-Password-Authentication next to an interactive connection", () => {
  it("refuses the explicit name instead of reading it as the generic alias", async () => {
    const { signup, coAuthenticate, createUser, usersWithEmail } = await setup({
      serverDbOptions: {},
      loginDbOptions: { non_interactive: true },
    });
    await createUser(SERVER_DB, "member@example.com");

    expect(
      (await signup("serverFirstClient", "named@example.com", LOGIN_DB)).status,
    ).toBe(400);
    expect(await usersWithEmail("named@example.com")).toEqual([]);
    expect(
      (
        await coAuthenticate(
          "serverFirstClient",
          "member@example.com",
          LOGIN_DB,
        )
      ).status,
    ).not.toBe(200);

    // The interactive connection, named or as the default, keeps working.
    expect(
      (await signup("serverFirstClient", "other@example.com", SERVER_DB))
        .status,
    ).toBe(200);
    expect(
      (
        await coAuthenticate(
          "serverFirstClient",
          "member@example.com",
          SERVER_DB,
        )
      ).status,
    ).toBe(200);
  });
});

describe("a client without a database connection", () => {
  async function acceptInvitation(
    { env, u2App }: Awaited<ReturnType<typeof setup>>,
    client_id: string,
    email: string,
  ) {
    const organization = await env.data.organizations.create("tenantId", {
      name: `org-${client_id}`,
      display_name: "Org",
    });
    const invite = await env.data.invites.create("tenantId", {
      organization_id: organization.id,
      inviter: { name: "Inviter" },
      invitee: { email },
      invitation_url: "https://example.com/invite",
      client_id,
    });
    const start = await u2App.request(
      `/accept-invitation?invitation=${invite.id}&organization=${organization.id}`,
      { headers: { "tenant-id": "tenantId" } },
      env,
    );
    expect(start.status).toBe(302);
    const state = new URL(
      start.headers.get("location") ?? "",
      "https://example.com",
    ).searchParams.get("state");
    if (!state) throw new Error("No state");
    return u2App.request(
      `/screen/accept-invitation?state=${encodeURIComponent(state)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          data: { password: PASSWORD, re_password: PASSWORD },
        }),
      },
      env,
    );
  }

  it("keeps the generic database connection fallback when that connection is interactive", async () => {
    const server = await setup();
    const { signup, usersWithEmail } = server;
    expect(
      (await signup("noDatabaseClient", "fallback@example.com", LOGIN_DB))
        .status,
    ).toBe(200);
    expect(
      (await usersWithEmail("fallback@example.com")).map((u) => u.connection),
    ).toEqual([LOGIN_DB]);

    expect(
      (await acceptInvitation(server, "noDatabaseClient", "inv@example.com"))
        .status,
    ).toBe(200);
    expect(
      (await usersWithEmail("inv@example.com")).map((u) => u.connection),
    ).toEqual([LOGIN_DB]);
  });

  it("does not sign up, reset or accept invitations into a non-interactive Username-Password-Authentication", async () => {
    const server = await setup({ loginDbOptions: { non_interactive: true } });
    const {
      env,
      u2App,
      signup,
      startLogin,
      u2ForgotPassword,
      usersWithEmail,
      getSentEmails,
    } = server;

    expect(
      (await signup("noDatabaseClient", "a@example.com", LOGIN_DB)).status,
    ).toBe(400);

    const state = await startLogin("noDatabaseClient", {
      screen_hint: "signup",
    });
    const u2Signup = await u2Screen(u2App, env, "signup").$post({
      query: { state },
      form: {
        email: "b@example.com",
        password: PASSWORD,
        re_password: PASSWORD,
      },
    });
    expect(u2Signup.status).not.toBe(302);

    await u2ForgotPassword("noDatabaseClient", "c@example.com");

    await acceptInvitation(server, "noDatabaseClient", "d@example.com");

    for (const email of [
      "a@example.com",
      "b@example.com",
      "c@example.com",
      "d@example.com",
    ]) {
      expect(await usersWithEmail(email)).toEqual([]);
    }
    expect(getSentEmails()).toEqual([]);
  });

  it("signs in a legacy user through the generic fallback only while it is interactive", async () => {
    for (const non_interactive of [false, true]) {
      const { coAuthenticate, changePassword, createUser, getSentEmails } =
        await setup({ loginDbOptions: { non_interactive } });
      // A row from before named connections: its connection names none.
      await createUser("auth0", "legacy@example.com");

      const login = await coAuthenticate(
        "noDatabaseClient",
        "legacy@example.com",
        LOGIN_DB,
      );
      expect(login.status).toBe(non_interactive ? 403 : 200);

      await changePassword("noDatabaseClient", "legacy@example.com", LOGIN_DB);
      expect(getSentEmails().length).toBe(non_interactive ? 0 : 1);
    }
  });

  it("follows disable_self_service_change_password on the generic fallback connection", async () => {
    const { changePassword, u2ForgotPassword, createUser, getSentEmails } =
      await setup({
        loginDbOptions: { disable_self_service_change_password: true },
      });
    await createUser(LOGIN_DB, "fallback-user@example.com");

    expect(
      (
        await changePassword(
          "noDatabaseClient",
          "fallback-user@example.com",
          LOGIN_DB,
        )
      ).status,
    ).toBe(400);
    await u2ForgotPassword("noDatabaseClient", "fallback-user@example.com");
    expect(getSentEmails()).toEqual([]);
  });

  it("does not set a password on a non-interactive user found through the fallback name", async () => {
    const server = await setup();
    const { env, createUser, u2ForgotPassword, getSentEmails } = server;
    // No tenant connection has the generic name, so the fallback lookup is
    // unscoped and finds the user of the non-interactive connection.
    await env.data.connections.remove("tenantId", LOGIN_DB);
    const userId = await createUser(SERVER_DB, "existing@example.com", false);

    await acceptInvitation(server, "noDatabaseClient", "existing@example.com");
    await u2ForgotPassword("noDatabaseClient", "existing@example.com");

    expect(await env.data.passwords.get("tenantId", userId)).toBeNull();
    expect(getSentEmails()).toEqual([]);
  });
});

describe("disable_self_service_change_password", () => {
  const options = {
    loginDbOptions: { disable_self_service_change_password: true },
  };

  it("rejects /dbconnections/change_password for the connection", async () => {
    const { createUser, changePassword, getSentEmails } = await setup(options);
    await createUser(LOGIN_DB, "login-user@example.com");

    const response = await changePassword(
      "loginFirstClient",
      "login-user@example.com",
      LOGIN_DB,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_request" });
    expect(getSentEmails()).toEqual([]);
  });

  it("sends no reset email from the universal-login forgot-password screen", async () => {
    const { createUser, u2ForgotPassword, getSentEmails } =
      await setup(options);
    await createUser(LOGIN_DB, "login-user@example.com");

    await u2ForgotPassword("loginFirstClient", "login-user@example.com");
    expect(getSentEmails()).toEqual([]);
  });

  it("hides the forgot-password link on the password screen", async () => {
    const hidden = await setup(options);
    const shown = await setup();
    for (const [server, expected] of [
      [hidden, false],
      [shown, true],
    ] as const) {
      await server.createUser(LOGIN_DB, "login-user@example.com");
      const state = await server.startLogin("loginFirstClient");
      await server.setUsername(state, "login-user@example.com");
      const response = await u2Screen(
        server.u2App,
        server.env,
        "enter-password",
      ).$get({ query: { state } });
      expect(response.status).toBe(200);
      expect((await response.text()).includes("reset-password/request")).toBe(
        expected,
      );
    }
  });
});

describe("disable_self_service_change_password per connection", () => {
  it("follows the connection the login session names on the classic password page", async () => {
    // Two regular database connections; only the default one has the flag.
    const server = await setup({
      serverDbOptions: {},
      loginDbOptions: { disable_self_service_change_password: true },
    });
    const universalClient = testClient(server.universalApp, server.env);

    for (const [query, expected] of [
      [{}, false],
      [{ connection: SERVER_DB }, true],
    ] as const) {
      const state = await server.startLogin("loginFirstClient", query);
      await server.setUsername(state, "someone@example.com");
      const response = await universalClient["enter-password"].$get({
        query: { state },
      });
      expect(response.status).toBe(200);
      expect((await response.text()).includes("/u/forgot-password")).toBe(
        expected,
      );
    }
  });
});

describe("disable_signup on universal-login signup", () => {
  it("refuses signup on a connection with disable_signup even with screen_hint=signup", async () => {
    const { env, u2App, startLogin, usersWithEmail } = await setup({
      loginDbOptions: { disable_signup: true },
    });
    const state = await startLogin("loginFirstClient", {
      screen_hint: "signup",
    });
    const response = await u2Screen(u2App, env, "signup").$post({
      query: { state },
      form: {
        email: "new-user@example.com",
        password: PASSWORD,
        re_password: PASSWORD,
      },
    });
    expect(response.status).not.toBe(302);
    expect(await usersWithEmail("new-user@example.com")).toEqual([]);
  });
});
