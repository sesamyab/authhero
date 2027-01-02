import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import bcryptjs from "bcryptjs";
import {
  AuthorizationResponseType,
  Strategy,
} from "@authhero/adapter-interfaces";
import { getTestServer } from "../helpers/test-server";
import { u2Screen } from "../helpers/u2-screen";
import { parseJWT } from "../../src/utils/jwt";

/**
 * A password account that is linked to another account: the password is stored
 * on the linked account, and everything that is issued belongs to the primary.
 * Both adapters have to agree, see `UserDataAdapter.list` and `get`.
 */

const TENANT_ID = "tenantId";
const CALLBACK = "https://example.com/callback";
const EMAIL = "member@example.com";
const PRIMARY_ID = "google-oauth2|primary";
const LINKED_ID = "auth0|linked";
const PASSWORD = "Sunflower-42!";
const NEW_PASSWORD = "Marigold-77!";

async function setup(
  adapter: "kysely" | "drizzle",
  options: { primaryEmail?: string } = {},
) {
  const server = await getTestServer({ adapter, mockEmail: true });
  const { env, oauthApp, u2App } = server;
  const { users, passwords } = env.data;
  const oauthClient = testClient(oauthApp, env);

  // No consent screen for `offline_access`; the adapters' defaults differ.
  await env.data.clients.update(TENANT_ID, "clientId", {
    is_first_party: true,
  });
  await users.create(TENANT_ID, {
    user_id: PRIMARY_ID,
    email: options.primaryEmail ?? EMAIL,
    email_verified: true,
    name: "Primary",
    provider: "google-oauth2",
    connection: "google-oauth2",
    is_social: true,
  });
  await users.create(TENANT_ID, {
    user_id: LINKED_ID,
    email: EMAIL,
    email_verified: true,
    name: "Linked",
    provider: "auth0",
    connection: Strategy.USERNAME_PASSWORD,
    is_social: false,
    linked_to: PRIMARY_ID,
  });
  await passwords.create(TENANT_ID, {
    user_id: LINKED_ID,
    password: await bcryptjs.hash(PASSWORD, 4),
    algorithm: "bcrypt",
  });

  /** Starts a login and returns the login session's state. */
  async function authorize(username = EMAIL) {
    const response = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: CALLBACK,
        state: "state",
        nonce: "nonce",
        scope: "openid email profile offline_access",
        response_type: AuthorizationResponseType.CODE,
      },
    });
    const location = new URL(response.headers.get("location") ?? "", CALLBACK);
    const state = location.searchParams.get("state") ?? "";
    const session = await env.data.loginSessions.get(TENANT_ID, state);
    if (!session) throw new Error("No login session");
    await env.data.loginSessions.update(TENANT_ID, state, {
      authParams: { ...session.authParams, username },
    });
    return state;
  }

  async function login(password: string) {
    const state = await authorize();
    const response = await u2Screen(u2App, env, "enter-password").$post({
      query: { state },
      form: { password },
    });
    const location = response.headers.get("location");
    return {
      status: response.status,
      code: location
        ? new URL(location, CALLBACK).searchParams.get("code")
        : null,
    };
  }

  async function exchange(params: Record<string, string>) {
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
    const body: {
      access_token?: string;
      id_token?: string;
      refresh_token?: string;
    } = await response.json();
    return { status: response.status, body };
  }

  const redeem = (code: string) =>
    exchange({
      grant_type: "authorization_code",
      code,
      redirect_uri: CALLBACK,
    });

  const coAuthenticate = (username: string, password: string) =>
    oauthClient.co.authenticate.$post({
      json: {
        client_id: "clientId",
        credential_type: "http://auth0.com/oauth/grant-type/password-realm",
        realm: Strategy.USERNAME_PASSWORD,
        username,
        password,
      },
    });

  const sessionUsers = async () =>
    (await env.data.sessions.list(TENANT_ID)).sessions.map((s) => s.user_id);

  return {
    ...server,
    authorize,
    login,
    exchange,
    redeem,
    coAuthenticate,
    sessionUsers,
  };
}

const subject = (token: string | undefined) => parseJWT(token ?? "")?.payload;

describe.each(["kysely", "drizzle"] as const)(
  "a linked password account (%s)",
  { timeout: 20_000 },
  (adapter) => {
    it("logs in as its primary user", async () => {
      const t = await setup(adapter);

      const { code } = await t.login(PASSWORD);
      expect(code).toBeTruthy();
      expect(await t.sessionUsers()).toEqual([PRIMARY_ID]);

      const tokens = await t.redeem(code ?? "");
      expect(tokens.status).toBe(200);
      expect(subject(tokens.body.access_token)).toMatchObject({
        sub: PRIMARY_ID,
      });
      expect(subject(tokens.body.id_token)).toMatchObject({
        sub: PRIMARY_ID,
        name: "Primary",
      });

      const refreshed = await t.exchange({
        grant_type: "refresh_token",
        refresh_token: tokens.body.refresh_token ?? "",
      });
      expect(refreshed.status).toBe(200);
      expect(subject(refreshed.body.access_token)).toMatchObject({
        sub: PRIMARY_ID,
      });
    });

    it("logs in as its primary user when that has another email", async () => {
      const t = await setup(adapter, { primaryEmail: "other@example.com" });

      const { code } = await t.login(PASSWORD);

      expect(code).toBeTruthy();
      expect(await t.sessionUsers()).toEqual([PRIMARY_ID]);
    });

    it("redeems a login ticket as its primary user", async () => {
      const t = await setup(adapter);

      const login = await t.coAuthenticate(EMAIL, PASSWORD);
      expect(login.status).toBe(200);
      const { login_ticket }: { login_ticket: string } = await login.json();
      const response = await testClient(t.oauthApp, t.env).authorize.$get({
        query: {
          client_id: "clientId",
          login_ticket,
          realm: Strategy.USERNAME_PASSWORD,
          response_type: AuthorizationResponseType.CODE,
          redirect_uri: CALLBACK,
          scope: "openid",
          state: "state",
          nonce: "nonce",
        },
      });

      const code = new URL(
        response.headers.get("location") ?? "",
        CALLBACK,
      ).searchParams.get("code");
      const tokens = await t.redeem(code ?? "");
      expect(subject(tokens.body.access_token)).toMatchObject({
        sub: PRIMARY_ID,
      });
    });

    it("resets its password and logs in with the new one", async () => {
      const t = await setup(adapter);
      const state = await t.authorize();

      const requested = await u2Screen(
        t.u2App,
        t.env,
        "reset-password/request",
      ).$post({ query: { state }, form: { email: EMAIL } });
      expect(requested.status).toBeLessThan(400);

      const [email] = t.getSentEmails();
      expect(email).toMatchObject({ to: EMAIL });
      const reset = await u2Screen(t.u2App, t.env, "reset-password/code").$post(
        {
          query: { state },
          form: {
            code: email.data.code,
            password: NEW_PASSWORD,
            confirm_password: NEW_PASSWORD,
          },
        },
      );
      expect(reset.status).toBeLessThan(400);

      // The linked account holds the password; the primary never gets one.
      expect(await t.env.data.passwords.get(TENANT_ID, PRIMARY_ID)).toBeNull();
      expect((await t.login(PASSWORD)).code).toBeNull();
      const { code: loginCode } = await t.login(NEW_PASSWORD);
      expect(loginCode).toBeTruthy();
      expect(new Set(await t.sessionUsers())).toEqual(new Set([PRIMARY_ID]));
    });

    it("sends a reset email from /dbconnections/change_password", async () => {
      const t = await setup(adapter);

      const response = await testClient(
        t.oauthApp,
        t.env,
      ).dbconnections.change_password.$post({
        json: {
          client_id: "clientId",
          connection: Strategy.USERNAME_PASSWORD,
          email: EMAIL,
        },
      });

      expect(response.status).toBe(200);
      expect(t.getSentEmails()).toHaveLength(1);
    });

    it("cannot be signed up again", async () => {
      const t = await setup(adapter);

      const response = await testClient(
        t.oauthApp,
        t.env,
      ).dbconnections.signup.$post({
        json: {
          client_id: "clientId",
          connection: Strategy.USERNAME_PASSWORD,
          email: EMAIL,
          password: NEW_PASSWORD,
        },
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toContain("Invalid sign up");
      const { users } = await t.env.data.users.list(TENANT_ID, {
        q: `email:${EMAIL}`,
      });
      expect(users.map((u) => u.user_id).sort()).toEqual([
        LINKED_ID,
        PRIMARY_ID,
      ]);
    });

    it.each([
      ["the linked account", LINKED_ID],
      ["the primary", PRIMARY_ID],
    ])("is refused when %s is blocked", async (_, blockedId) => {
      const t = await setup(adapter);
      await t.env.data.users.update(TENANT_ID, blockedId, { blocked: true });

      expect((await t.login(PASSWORD)).code).toBeNull();
      expect((await t.coAuthenticate(EMAIL, PASSWORD)).status).toBe(403);
      expect(await t.sessionUsers()).toEqual([]);
    });

    it("is refused when its primary no longer exists", async () => {
      const t = await setup(adapter);
      await t.env.data.users.update(TENANT_ID, LINKED_ID, {
        linked_to: "google-oauth2|gone",
      });

      expect((await t.login(PASSWORD)).code).toBeNull();
      expect((await t.coAuthenticate(EMAIL, PASSWORD)).status).toBe(403);
      expect(await t.sessionUsers()).toEqual([]);
    });

    it("does not resolve to a user of another tenant", async () => {
      const t = await setup(adapter);
      await t.env.data.tenants.create({
        id: "otherTenant",
        friendly_name: "Other",
        audience: "https://other.example.com",
        sender_email: "login@other.example.com",
        sender_name: "Other",
      });
      // Same ids and addresses in the other tenant, with another password.
      const other = {
        email: EMAIL,
        email_verified: true,
        provider: "auth0",
        connection: Strategy.USERNAME_PASSWORD,
        is_social: false,
      };
      await t.env.data.users.create("otherTenant", {
        ...other,
        user_id: "auth0|other-primary",
      });
      await t.env.data.users.create("otherTenant", {
        ...other,
        user_id: LINKED_ID,
        email: "second@example.com",
        linked_to: "auth0|other-primary",
      });
      await t.env.data.passwords.create("otherTenant", {
        user_id: LINKED_ID,
        password: await bcryptjs.hash("Other-tenant-1!", 4),
        algorithm: "bcrypt",
      });

      expect((await t.login("Other-tenant-1!")).code).toBeNull();
      expect(
        (await t.coAuthenticate("second@example.com", "Other-tenant-1!"))
          .status,
      ).toBe(403);
      expect((await t.login(PASSWORD)).code).toBeTruthy();
      expect(await t.sessionUsers()).toEqual([PRIMARY_ID]);
    });

    it("is not found through another database connection", async () => {
      const t = await setup(adapter);
      await t.env.data.connections.create(TENANT_ID, {
        id: "second-db",
        name: "second-db",
        strategy: "auth0",
        options: {},
      });
      await t.env.data.users.update(TENANT_ID, LINKED_ID, {
        connection: "second-db",
      });

      // The client's default is the first connection, which lacks this user.
      expect((await t.coAuthenticate(EMAIL, PASSWORD)).status).toBe(403);
      expect((await t.login(PASSWORD)).code).toBeNull();
      expect(await t.sessionUsers()).toEqual([]);
    });
  },
);
