import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import bcryptjs from "bcryptjs";
import { LoginSessionState, Strategy } from "@authhero/adapter-interfaces";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";
import { u2Screen } from "../../helpers/u2-screen";
import { LOGIN_BASE_PATH, LOGIN_BASE_PATHS } from "../../../src/login-path";

const EMAIL = "ticket@example.com";
const USER_ID = "auth0|ticketUser";
const OLD_PASSWORD = "OldP@ssw0rd!";
const NEW_PASSWORD = "NewP@ssw0rd!";
const OTHER_PASSWORD = "0therP@ssw0rd!";
const DEFAULT_CONNECTION = Strategy.USERNAME_PASSWORD;

type Adapter = "drizzle" | undefined;
const ADAPTERS: Adapter[] = [undefined, "drizzle"];

async function setup(adapter?: Adapter) {
  const server = await getTestServer({
    mockEmail: true,
    testTenantLanguage: "en",
    ...(adapter && { adapter }),
  });
  const { env, managementApp, u2App } = server;
  await env.data.connections.update("tenantId", DEFAULT_CONNECTION, {
    strategy: Strategy.USERNAME_PASSWORD,
  });
  await env.data.promptSettings.set("tenantId", {
    identifier_first: true,
    password_first: true,
  });

  async function createUser(
    user_id: string,
    fields: {
      email?: string;
      username?: string;
      email_verified?: boolean;
      connection?: string;
      provider?: string;
      linked_to?: string;
    } = {},
  ) {
    const provider = fields.provider ?? "auth0";
    await env.data.users.create("tenantId", {
      ...(fields.username ? {} : { email: EMAIL }),
      email_verified: true,
      connection: DEFAULT_CONNECTION,
      is_social: provider !== "auth0",
      ...fields,
      provider,
      user_id,
    });
    if (provider === "auth0") {
      await env.data.passwords.create("tenantId", {
        user_id,
        password: await bcryptjs.hash(OLD_PASSWORD, 4),
        algorithm: "bcrypt",
      });
    }
  }

  /** Issues a ticket through the management API and returns its URL. */
  async function issue(
    body: {
      user_id?: string;
      email?: string;
      connection_id?: string;
      client_id?: string;
      result_url?: string;
      mark_email_as_verified?: boolean;
    } = {},
  ) {
    const res = await testClient(managementApp, env).tickets[
      "password-change"
    ].$post(
      {
        json: body.email ? body : { user_id: USER_ID, ...body },
        header: { "tenant-id": "tenantId" },
      },
      { headers: { authorization: `Bearer ${await getAdminToken()}` } },
    );
    expect(res.status).toBe(201);
    return new URL((await res.json()).ticket);
  }

  // The test app is mounted without the login base path.
  const open = async (url: URL) =>
    u2App.request(
      `http://localhost${url.pathname.slice(LOGIN_BASE_PATH.length)}${url.search}`,
      {},
      env,
    );

  /** Opens the link and returns the query the reset screen is called with. */
  async function openForReset(url: URL) {
    const res = await open(url);
    expect(res.status).toBe(302);
    const location = locationOf(res);
    expect(location.pathname).toMatch(/\/reset-password$/);
    return Object.fromEntries(location.searchParams);
  }

  const submit = (query: Record<string, string>, password = NEW_PASSWORD) =>
    u2Screen(u2App, env, "reset-password").$post({
      query,
      form: { password, confirm_password: password },
    });

  const login = (state: string, password: string) =>
    u2Screen(u2App, env, "enter-password").$post({
      query: { state },
      form: { password },
    });

  async function hasPassword(user_id: string, password: string) {
    const stored = await env.data.passwords.get("tenantId", user_id);
    return !!stored && bcryptjs.compare(password, stored.password);
  }

  const ticketRow = (url: URL) =>
    env.data.codes.get("tenantId", url.searchParams.get("ticket")!, "ticket");

  return {
    ...server,
    createUser,
    issue,
    open,
    openForReset,
    submit,
    login,
    hasPassword,
    ticketRow,
  };
}

function locationOf(res: Response) {
  return new URL(res.headers.get("location")!, "http://localhost");
}

/** A second database connection, optionally enabled on the test client. */
async function addSecondConnection(
  { env }: Awaited<ReturnType<typeof setup>>,
  enabled: string[],
) {
  await env.data.connections.create("tenantId", {
    id: "second-db",
    name: "second-db",
    strategy: Strategy.USERNAME_PASSWORD,
    options: {},
  });
  await env.data.clientConnections.updateByClient(
    "tenantId",
    "clientId",
    enabled,
  );
}

describe("password-change ticket", () => {
  it.each(ADAPTERS)(
    "sets a new password that works at login (adapter: %s)",
    async (adapter) => {
      const t = await setup(adapter);
      await t.createUser(USER_ID);

      const query = await t.openForReset(await t.issue());
      const screen = await u2Screen(t.u2App, t.env, "reset-password").$get({
        query,
      });
      expect(screen.status).toBe(200);

      const reset = await t.submit(query);
      expect(reset.status).toBe(302);
      expect(locationOf(reset).pathname).toMatch(/\/enter-password$/);

      expect((await t.login(query.state!, OLD_PASSWORD)).status).toBe(400);
      const login = await t.login(query.state!, NEW_PASSWORD);
      expect(login.status).toBe(302);
      const callback = locationOf(login);
      expect(callback.origin + callback.pathname).toBe(
        "https://example.com/callback",
      );
      expect(callback.searchParams.get("code")).toBeTruthy();
    },
  );

  it.each(LOGIN_BASE_PATHS)(
    "completes the reset for a link opened under %s",
    async (basePath) => {
      const t = await setup();
      await t.createUser(USER_ID);
      const post = (url: URL, form: Record<string, string>) =>
        t.app.request(
          url.href,
          { method: "POST", body: new URLSearchParams(form) },
          t.env,
        );

      const link = await t.issue();
      expect(link.pathname).toBe(`${LOGIN_BASE_PATH}/tickets/password-change`);
      link.pathname = `${basePath}/tickets/password-change`;

      const opened = await t.app.request(link.href, {}, t.env);
      expect(opened.status).toBe(302);
      // Generated URLs use the current base path, whichever was opened.
      const resetUrl = locationOf(opened);
      expect(resetUrl.pathname).toBe(`${LOGIN_BASE_PATH}/reset-password`);
      const screen = await t.app.request(resetUrl.href, {}, t.env);
      expect(screen.status).toBe(200);

      const reset = await post(resetUrl, {
        password: NEW_PASSWORD,
        confirm_password: NEW_PASSWORD,
      });
      expect(reset.status).toBe(302);
      const loginUrl = locationOf(reset);
      expect(loginUrl.pathname).toBe(`${LOGIN_BASE_PATH}/enter-password`);
      const login = await post(loginUrl, { password: NEW_PASSWORD });
      expect(login.status).toBe(302);
      expect(locationOf(login).searchParams.get("code")).toBeTruthy();
    },
  );

  it("works for a user who has a username and no email", async () => {
    const t = await setup();
    await t.createUser(USER_ID, { username: "ticketuser" });
    const query = await t.openForReset(await t.issue());
    expect((await t.submit(query)).status).toBe(302);
    expect((await t.login(query.state!, NEW_PASSWORD)).status).toBe(302);
  });

  it("can be opened only once", async () => {
    const t = await setup();
    await t.createUser(USER_ID);
    const url = await t.issue();
    const query = await t.openForReset(url);
    expect((await t.open(url)).status).toBe(400);
    // The first visitor can still finish.
    expect((await t.submit(query)).status).toBe(302);
  });

  it("rejects an expired ticket", async () => {
    const t = await setup();
    await t.createUser(USER_ID);
    await t.env.data.codes.create("tenantId", {
      code_id: "expired",
      code_type: "ticket",
      login_id: "expired",
      user_id: USER_ID,
      expires_at: new Date(Date.now() - 1000).toISOString(),
      state: JSON.stringify({ purpose: "password_change" }),
    });
    const res = await t.open(
      new URL(
        `http://localhost${LOGIN_BASE_PATH}/tickets/password-change?ticket=expired&tenant_id=tenantId`,
      ),
    );
    expect(res.status).toBe(400);
  });

  it("rejects an email-verification ticket without using it up", async () => {
    const t = await setup();
    await t.createUser(USER_ID);
    const issued = await testClient(t.managementApp, t.env).tickets[
      "email-verification"
    ].$post(
      { json: { user_id: USER_ID }, header: { "tenant-id": "tenantId" } },
      { headers: { authorization: `Bearer ${await getAdminToken()}` } },
    );
    const url = new URL((await issued.json()).ticket);
    url.pathname = url.pathname.replace(
      "email-verification",
      "password-change",
    );
    expect((await t.open(url)).status).toBe(400);
    expect((await t.ticketRow(url))?.used_at).toBeFalsy();
  });

  it("requires the reset credential from the redirect", async () => {
    const t = await setup();
    await t.createUser(USER_ID);
    const { state } = await t.openForReset(await t.issue());
    expect((await t.submit({ state: state! })).status).toBe(400);
    expect((await t.submit({ state: state!, code: "123456" })).status).toBe(
      400,
    );
    expect(await t.hasPassword(USER_ID, OLD_PASSWORD)).toBe(true);
  });

  it("cannot complete the reset twice", async () => {
    const t = await setup();
    await t.createUser(USER_ID);
    const query = await t.openForReset(await t.issue());
    expect((await t.submit(query)).status).toBe(302);
    expect((await t.submit(query, OTHER_PASSWORD)).status).toBe(400);
    expect(await t.hasPassword(USER_ID, NEW_PASSWORD)).toBe(true);
  });

  it("completes only one of two concurrent submissions", async () => {
    const t = await setup();
    await t.createUser(USER_ID);
    const query = await t.openForReset(await t.issue());
    const results = await Promise.all([
      t.submit(query),
      t.submit(query, OTHER_PASSWORD),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([302, 400]);
  });

  it("does not log the user in when the link is opened", async () => {
    const t = await setup();
    await t.createUser(USER_ID);
    const res = await t.open(await t.issue());
    expect(res.headers.get("set-cookie")).toBeNull();
    const state = locationOf(res).searchParams.get("state")!;
    const session = await t.env.data.loginSessions.get("tenantId", state);
    expect(session?.state).toBe(LoginSessionState.PENDING);
    expect(session?.user_id).toBeFalsy();
    expect(session?.session_id).toBeFalsy();
    expect((await t.env.data.sessions.list("tenantId")).sessions).toEqual([]);
  });

  it("changes only the database identity the ticket names when it is linked to another user", async () => {
    const t = await setup();
    await t.createUser("google-oauth2|primary", {
      provider: "google-oauth2",
      connection: "google-oauth2",
    });
    await t.createUser(USER_ID, { linked_to: "google-oauth2|primary" });
    const query = await t.openForReset(await t.issue());
    expect((await t.submit(query)).status).toBe(302);
    expect(await t.hasPassword(USER_ID, NEW_PASSWORD)).toBe(true);
    expect(
      await t.env.data.passwords.get("tenantId", "google-oauth2|primary"),
    ).toBeNull();
  });

  it("refuses a ticket for a user without a database identity and keeps other users' passwords", async () => {
    const t = await setup();
    await t.createUser("google-oauth2|primary", {
      provider: "google-oauth2",
      connection: "google-oauth2",
    });
    await t.createUser(USER_ID, { linked_to: "google-oauth2|primary" });
    const url = await t.issue({ user_id: "google-oauth2|primary" });
    expect((await t.open(url)).status).toBe(400);
    expect((await t.ticketRow(url))?.used_at).toBeFalsy();
    expect(await t.hasPassword(USER_ID, OLD_PASSWORD)).toBe(true);
  });

  it("resets the ticket's user in the ticket's connection, not the client's default", async () => {
    const t = await setup();
    await addSecondConnection(t, [DEFAULT_CONNECTION, "second-db"]);
    await t.createUser("auth0|default", { username: "samename" });
    await t.createUser(USER_ID, { connection: "second-db" });
    const query = await t.openForReset(
      await t.issue({ email: EMAIL, connection_id: "second-db" }),
    );
    expect((await t.submit(query)).status).toBe(302);
    expect(await t.hasPassword(USER_ID, NEW_PASSWORD)).toBe(true);
    expect(await t.hasPassword("auth0|default", OLD_PASSWORD)).toBe(true);
    expect((await t.login(query.state!, NEW_PASSWORD)).status).toBe(302);
  });

  it("refuses the ticket when the client does not offer the user's connection", async () => {
    const t = await setup();
    await addSecondConnection(t, [DEFAULT_CONNECTION]);
    await t.createUser(USER_ID, { connection: "second-db" });
    const url = await t.issue();
    expect((await t.open(url)).status).toBe(400);
    expect((await t.ticketRow(url))?.used_at).toBeFalsy();
    expect(await t.hasPassword(USER_ID, OLD_PASSWORD)).toBe(true);
  });

  it("does not follow the email address to another user after the link was opened", async () => {
    const t = await setup();
    await t.createUser(USER_ID);
    const query = await t.openForReset(await t.issue());
    await t.env.data.users.update("tenantId", USER_ID, {
      email: "moved@example.com",
    });
    await t.createUser("auth0|newOwner");
    expect((await t.submit(query)).status).toBe(400);
    expect(await t.hasPassword("auth0|newOwner", OLD_PASSWORD)).toBe(true);
    expect(await t.hasPassword(USER_ID, OLD_PASSWORD)).toBe(true);
  });

  it("refuses users of a non-interactive connection", async () => {
    const t = await setup();
    await t.createUser(USER_ID);
    await t.env.data.connections.update("tenantId", DEFAULT_CONNECTION, {
      options: { non_interactive: true },
    });
    const url = await t.issue();
    expect((await t.open(url)).status).toBe(400);
    expect((await t.ticketRow(url))?.used_at).toBeFalsy();
  });

  it("sends the user to result_url after the reset and login", async () => {
    const t = await setup();
    await t.createUser(USER_ID);
    const query = await t.openForReset(
      await t.issue({
        client_id: "clientId",
        result_url: "https://app.example.com/done",
      }),
    );
    expect((await t.submit(query)).status).toBe(302);
    const login = await t.login(query.state!, NEW_PASSWORD);
    expect(login.status).toBe(302);
    const target = locationOf(login);
    expect(target.origin + target.pathname).toBe(
      "https://app.example.com/done",
    );
  });

  it.each([
    { flag: true, afterOpen: true, afterReset: true },
    { flag: false, afterOpen: false, afterReset: false },
    { flag: undefined, afterOpen: false, afterReset: false },
  ])(
    "honours mark_email_as_verified: $flag",
    async ({ flag, afterOpen, afterReset }) => {
      const t = await setup();
      await t.createUser(USER_ID, { email_verified: false });
      const isVerified = async () =>
        (await t.env.data.users.get("tenantId", USER_ID))?.email_verified;

      const query = await t.openForReset(
        await t.issue({ mark_email_as_verified: flag }),
      );
      expect(await isVerified()).toBe(afterOpen);
      expect((await t.submit(query)).status).toBe(302);
      expect(await isVerified()).toBe(afterReset);
    },
  );
});
