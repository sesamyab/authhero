import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import bcryptjs from "bcryptjs";
import { Strategy } from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { getAdminToken } from "../../helpers/token";
import { LOGIN_BASE_PATH } from "../../../src/login-path";
import { u2Screen } from "../../helpers/u2-screen";

// The screens are requested in Swedish to see that the message is translated.
const header = { "accept-language": "sv" };
const EMAIL = "someone@example.com";
const USER_ID = "auth0|personalInfo";
const GOOD_PASSWORD = "Sunflower-42!";
const MESSAGE_EN =
  "Password cannot contain personal information like your name or email";
const MESSAGE_SV =
  "Lösenordet får inte innehålla personlig information som ditt namn eller e-post";

/** A server whose database connection has `password_no_personal_info` on. */
async function setup() {
  const server = await getTestServer({
    mockEmail: true,
  });
  const { env, u2App } = server;
  await env.data.connections.update("tenantId", Strategy.USERNAME_PASSWORD, {
    strategy: Strategy.USERNAME_PASSWORD,
    options: {
      passwordPolicy: "good",
      password_no_personal_info: { enable: true },
    },
  });

  async function startSession() {
    const session = await env.data.loginSessions.create("tenantId", {
      expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
      csrf_token: "csrf",
      authParams: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
      },
    });
    return session.id;
  }

  /** A user with a stored password, written as it was before the rule. */
  async function createUser(password: string, linked_to?: string) {
    await env.data.users.create("tenantId", {
      user_id: USER_ID,
      email: EMAIL,
      email_verified: true,
      name: "Jane Example",
      provider: "auth0",
      connection: Strategy.USERNAME_PASSWORD,
      is_social: false,
      ...(linked_to && { linked_to }),
    });
    await env.data.passwords.create("tenantId", {
      user_id: USER_ID,
      password: await bcryptjs.hash(password, 4),
      algorithm: "bcrypt",
    });
  }

  async function hasPassword(user_id: string, password: string) {
    const stored = await env.data.passwords.get("tenantId", user_id);
    return !!stored && bcryptjs.compare(password, stored.password);
  }

  async function findUser(email: string) {
    const { users } = await env.data.users.list("tenantId", {
      q: `email:${email}`,
    });
    return users[0];
  }

  const signup = (state: string, form: Record<string, string>) =>
    u2Screen(u2App, env, "signup").$post({ query: { state }, form, header });

  return { ...server, startSession, createUser, hasPassword, findUser, signup };
}

describe("password_no_personal_info", () => {
  it("is checked with the submitted email on /dbconnections/signup", async () => {
    const t = await setup();
    const signup = (password: string) =>
      testClient(t.oauthApp, t.env).dbconnections.signup.$post({
        json: {
          client_id: "clientId",
          connection: Strategy.USERNAME_PASSWORD,
          email: EMAIL,
          password,
        },
      });

    const refused = await signup("Someone-2024!");
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain(MESSAGE_EN);
    expect(await t.findUser(EMAIL)).toBeUndefined();

    expect((await signup(GOOD_PASSWORD)).status).toBe(200);
  });

  it("is checked on the signup screen", async () => {
    const t = await setup();
    const state = await t.startSession();
    const form = (password: string) => ({
      email: EMAIL,
      password,
      re_password: password,
    });

    const refused = await t.signup(state, form("Someone-2024!"));
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain(MESSAGE_SV);
    expect(await t.findUser(EMAIL)).toBeUndefined();

    expect((await t.signup(state, form(GOOD_PASSWORD))).status).toBe(302);
    expect(await t.findUser(EMAIL)).toBeDefined();
  });

  it("compares the names submitted in custom signup fields", async () => {
    const t = await setup();
    await t.env.data.promptPartials?.set("tenantId", "signup", {
      signup: {
        "form-content-end":
          '<input name="ulp-first" data-authhero-map="given_name">' +
          '<input name="ulp-last" data-authhero-map="user_metadata.last">' +
          '<input name="ulp-note">',
      },
    });
    const state = await t.startSession();
    const submit = (password: string) =>
      t.signup(state, {
        email: EMAIL,
        password,
        re_password: password,
        "ulp-first": "Jane",
        "ulp-last": "Example",
        "ulp-note": "Sunflower",
      });

    for (const password of ["Jane-2024!", "Example-2024!"]) {
      const refused = await submit(password);
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain(MESSAGE_SV);
    }
    // A field that isn't mapped to the profile is not personal data.
    expect((await submit(GOOD_PASSWORD)).status).toBe(302);
  });

  describe("accepting an invitation", () => {
    async function openInvitation(
      t: Awaited<ReturnType<typeof setup>>,
      user_metadata?: Record<string, unknown>,
    ) {
      const organization = await t.env.data.organizations.create("tenantId", {
        name: "invite-org",
        display_name: "Invite Org",
      });
      const invite = await t.env.data.invites.create("tenantId", {
        organization_id: organization.id,
        inviter: { name: "Alice Inviter" },
        invitee: { email: EMAIL },
        invitation_url: "https://example.com/invite",
        client_id: "clientId",
        ...(user_metadata && { user_metadata }),
      });
      const res = await t.u2App.request(
        `/accept-invitation?invitation=${invite.id}&organization=${organization.id}`,
        { headers: { "tenant-id": "tenantId" } },
        t.env,
      );
      const state = new URL(
        res.headers.get("location")!,
        "https://example.com",
      ).searchParams.get("state")!;
      return (password: string) =>
        u2Screen(t.u2App, t.env, "accept-invitation").$post({
          query: { state },
          header,
          form: { password, re_password: password },
        });
    }

    it("compares the invited email and the invitation's names", async () => {
      const t = await setup();
      const submit = await openInvitation(t, { first: "Jane" });

      for (const password of ["Someone-2024!", "Jane-2024!"]) {
        const refused = await submit(password);
        expect(refused.status).toBe(400);
        expect(await refused.text()).toContain(MESSAGE_SV);
      }
      expect(await t.findUser(EMAIL)).toBeUndefined();

      expect((await submit(GOOD_PASSWORD)).status).toBe(302);
      expect(await t.findUser(EMAIL)).toBeDefined();
    });

    it("compares the profile of an existing user", async () => {
      const t = await setup();
      await t.createUser("Old-Passw0rd!");
      const submit = await openInvitation(t);

      const refused = await submit("Example-2024!");
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain(MESSAGE_SV);
      expect(await t.hasPassword(USER_ID, "Old-Passw0rd!")).toBe(true);

      expect((await submit(GOOD_PASSWORD)).status).toBe(302);
      expect(await t.hasPassword(USER_ID, GOOD_PASSWORD)).toBe(true);
    });
  });

  describe("resetting a password", () => {
    async function openTicket(t: Awaited<ReturnType<typeof setup>>) {
      const res = await testClient(t.managementApp, t.env).tickets[
        "password-change"
      ].$post(
        {
          json: { user_id: USER_ID, client_id: "clientId" },
          header: { "tenant-id": "tenantId" },
        },
        { headers: { authorization: `Bearer ${await getAdminToken()}` } },
      );
      expect(res.status).toBe(201);
      const url = new URL((await res.json()).ticket);
      const opened = await t.u2App.request(
        `http://localhost${url.pathname.slice(LOGIN_BASE_PATH.length)}${url.search}`,
        {},
        t.env,
      );
      expect(opened.status).toBe(302);
      const params = new URL(
        opened.headers.get("location")!,
        "http://localhost",
      ).searchParams;
      return { state: params.get("state")!, code: params.get("code")! };
    }

    const submit = (
      t: Awaited<ReturnType<typeof setup>>,
      query: { state: string; code: string },
      password: string,
    ) =>
      u2Screen(t.u2App, t.env, "reset-password").$post({
        query,
        header,
        form: { password, confirm_password: password },
      });

    it("compares the user's profile and keeps the link usable", async () => {
      const t = await setup();
      await t.createUser("Old-Passw0rd!");
      const query = await openTicket(t);

      const refused = await submit(t, query, "Jane.Example1");
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain(MESSAGE_SV);
      expect(await t.hasPassword(USER_ID, "Old-Passw0rd!")).toBe(true);

      expect((await submit(t, query, GOOD_PASSWORD)).status).toBe(302);
      expect(await t.hasPassword(USER_ID, GOOD_PASSWORD)).toBe(true);
    });

    it("also compares the primary account of a linked password account", async () => {
      const t = await setup();
      await t.env.data.users.create("tenantId", {
        user_id: "google-oauth2|primary",
        email: EMAIL,
        email_verified: true,
        name: "Primary Person",
        provider: "google-oauth2",
        connection: "google-oauth2",
        is_social: true,
      });
      await t.createUser("Old-Passw0rd!", "google-oauth2|primary");
      const query = await openTicket(t);

      for (const password of ["Person-2024!", "Example-2024!"]) {
        const refused = await submit(t, query, password);
        expect(refused.status).toBe(400);
        expect(await refused.text()).toContain(MESSAGE_SV);
      }
      expect((await submit(t, query, GOOD_PASSWORD)).status).toBe(302);
      expect(await t.hasPassword(USER_ID, GOOD_PASSWORD)).toBe(true);
    });

    it("checks the code before the password policy", async () => {
      const t = await setup();
      await t.createUser("Old-Passw0rd!");
      const { state } = await openTicket(t);

      const personal = await submit(
        t,
        { state, code: "wrong" },
        "Jane.Example1",
      );
      const other = await submit(t, { state, code: "wrong" }, GOOD_PASSWORD);
      expect(personal.status).toBe(400);
      expect(await personal.text()).not.toContain(MESSAGE_SV);
      expect(other.status).toBe(400);
    });
  });

  it("does not affect login with an existing password", async () => {
    const t = await setup();
    await t.createUser("Jane.Example1");

    const response = await testClient(t.oauthApp, t.env).co.authenticate.$post({
      json: {
        client_id: "clientId",
        credential_type: "http://auth0.com/oauth/grant-type/password-realm",
        realm: Strategy.USERNAME_PASSWORD,
        username: EMAIL,
        password: "Jane.Example1",
      },
    });
    expect(response.status).toBe(200);
  });
});
