import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testClient } from "hono/testing";
import bcryptjs from "bcryptjs";
import {
  AuthorizationResponseMode,
  AuthorizationResponseType,
  ConnectionInsert,
  LoginSessionState,
  LogTypes,
  Strategy,
} from "@authhero/adapter-interfaces";
import { USERNAME_PASSWORD_PROVIDER } from "../../src/constants";
import { signJWT } from "../../src/utils/jwt";
import { MockGoogle } from "../helpers/mock-google";
import { createTestRefreshToken } from "../helpers/refresh-token";
import { TestServer, getTestServer } from "../helpers/test-server";
import { getAdminToken, getCertificate, pemToBuffer } from "../helpers/token";
import { u2Screen } from "../helpers/u2-screen";

const TENANT = "tenantId";
const WORKSPACE = "acme";
const GOOGLE = "google-oauth2";
const ANNA = "anna@acme.example";
const REQUIRED =
  "Your organization requires you to sign in with your Google Workspace account.";

const device = {
  last_ip: "",
  initial_ip: "",
  last_user_agent: "",
  initial_user_agent: "",
  initial_asn: "",
  last_asn: "",
};

describe("Google Workspace enforcement", () => {
  let google: MockGoogle;

  beforeEach(() => {
    google = new MockGoogle().install();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const workspaceConnection = (
    options: Partial<ConnectionInsert["options"]> = {},
  ): ConnectionInsert => ({
    id: `con_${WORKSPACE}`,
    name: WORKSPACE,
    strategy: Strategy.GOOGLE_APPS,
    options: {
      client_id: "workspace-client",
      client_secret: "secret",
      domain: "acme.example",
      ...options,
    },
  });

  /** A tenant with the Google button and a Workspace connection. */
  async function setup(
    options: Partial<ConnectionInsert["options"]> = {
      enforced_domains: ["acme.example"],
    },
    params: Parameters<typeof getTestServer>[0] = {},
  ) {
    const server = await getTestServer(params);
    const { connections } = server.env.data;
    await connections.create(TENANT, workspaceConnection(options));
    await connections.create(TENANT, {
      id: "con_google",
      name: GOOGLE,
      strategy: Strategy.GOOGLE_OAUTH2,
      options: { client_id: "social-client", client_secret: "secret" },
    });
    return server;
  }

  const enforce = (server: TestServer, enforced_domains: string[]) =>
    server.env.data.connections.update(TENANT, `con_${WORKSPACE}`, {
      options: workspaceConnection({ enforced_domains }).options,
    });

  const authorize = (
    server: TestServer,
    query: Record<string, string> = {},
    cookie?: string,
  ) =>
    server.oauthApp.request(
      `/authorize?${new URLSearchParams({
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        scope: "openid email profile offline_access",
        response_type: AuthorizationResponseType.CODE,
        ...query,
      })}`,
      { headers: cookie ? { cookie } : {} },
      server.env,
    );

  async function startLogin(server: TestServer, connection: string) {
    const response = await authorize(server, { connection });
    expect(response.status).toBe(302);
    return new URL(response.headers.get("location") ?? "");
  }

  const account = (claims: Record<string, unknown> = {}) => ({
    sub: "1001",
    email: ANNA,
    email_verified: true,
    hd: "acme.example",
    name: "Anna Berg",
    ...claims,
  });

  const personal = (claims: Record<string, unknown> = {}) =>
    account({
      sub: "2002",
      email: "anna@personal.example",
      hd: undefined,
      ...claims,
    });

  /** Google (or the mock provider) sends the browser back. */
  async function callback(
    server: TestServer,
    state: string,
    code = "code",
    claims?: Record<string, unknown>,
  ) {
    if (claims) google.claims = claims;
    const response = await server.oauthApp.request(
      `/login/callback?${new URLSearchParams({ state, code })}`,
      {},
      server.env,
    );
    const sessionCookie = (it: Response) =>
      /tenantId-auth-token=([^;]+)/.exec(
        it.headers.get("set-cookie") ?? "",
      )?.[1];
    let cookie = sessionCookie(response);
    const location = response.headers.get("location");
    let url = location ? new URL(location, "http://localhost:3000") : undefined;
    if (url?.pathname === "/authorize/resume") {
      const resumed = await server.oauthApp.request(
        url.pathname + url.search,
        {},
        server.env,
      );
      cookie ??= sessionCookie(resumed);
      const next = resumed.headers.get("location");
      url = next ? new URL(next, "http://localhost:3000") : undefined;
    }
    return { response, url, cookie };
  }

  async function signIn(
    server: TestServer,
    connection: string,
    claims: Record<string, unknown>,
    code?: string,
  ) {
    const start = await startLogin(server, connection);
    return callback(
      server,
      // The mock provider has no state in its URL, and "code" for one.
      start.searchParams.get("state") ?? "code",
      code,
      claims,
    );
  }

  const workspaceSignIn = (server: TestServer, claims = {}) =>
    signIn(server, WORKSPACE, account({ aud: "workspace-client", ...claims }));
  const googleSignIn = (
    server: TestServer,
    claims: Record<string, unknown> = account(),
  ) => signIn(server, GOOGLE, { aud: "social-client", ...claims });

  const list = { page: 0, per_page: 100, include_totals: false };
  const sessions = async (server: TestServer) =>
    (await server.env.data.sessions.list(TENANT, list)).sessions;
  const users = async (server: TestServer) =>
    (await server.env.data.users.list(TENANT, list)).users.map(
      (it) => it.user_id,
    );
  const refreshTokens = async (server: TestServer) =>
    (await server.env.data.refreshTokens.list(TENANT, list)).refresh_tokens;

  async function expectDenied(
    server: TestServer,
    result: { url?: URL; response: Response },
  ) {
    expect(result.url?.searchParams.get("code") ?? null).toBeNull();
    expect(await sessions(server)).toEqual([]);
    expect(await refreshTokens(server)).toEqual([]);
    const { logs } = await server.env.data.logs.list(TENANT, list);
    expect(
      logs.some(
        (it) =>
          it.type === LogTypes.FAILED_LOGIN &&
          it.description?.startsWith("Google Workspace sign-in required"),
      ),
    ).toBe(true);
  }

  async function createUser(
    server: TestServer,
    user_id: string,
    email: string,
    rest: { linked_to?: string } = {},
  ) {
    await server.env.data.users.create(TENANT, {
      user_id,
      email,
      email_verified: true,
      provider: user_id.split("|")[0] ?? "",
      connection: user_id.startsWith("google-apps|")
        ? WORKSPACE
        : (user_id.split("|")[0] ?? ""),
      is_social: false,
      ...rest,
    });
  }

  async function createSession(server: TestServer, user_id: string) {
    const { data } = server.env;
    const expires_at = new Date(Date.now() + 3_600_000).toISOString();
    const login = await data.loginSessions.create(TENANT, {
      expires_at,
      csrf_token: "csrf",
      authParams: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
      },
    });
    const session = await data.sessions.create(TENANT, {
      id: "old-session",
      user_id,
      login_session_id: login.id,
      clients: ["clientId"],
      expires_at,
      used_at: new Date().toISOString(),
      device,
    });
    await data.loginSessions.update(TENANT, login.id, {
      session_id: session.id,
    });
    return { session, login };
  }

  const refresh = (server: TestServer, refresh_token: string) =>
    server.oauthApp.request(
      "/oauth/token",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token,
          client_id: "clientId",
          client_secret: "clientSecret",
        }),
      },
      server.env,
    );

  const redeem = async (server: TestServer, url: URL | undefined) => {
    const response = await server.oauthApp.request(
      "/oauth/token",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: url?.searchParams.get("code") ?? "",
          redirect_uri: "https://example.com/callback",
          client_id: "clientId",
          client_secret: "clientSecret",
        }),
      },
      server.env,
    );
    expect(response.status).toBe(200);
    const body: { access_token: string; refresh_token: string } =
      await response.json();
    return body;
  };

  describe("off by default", () => {
    it("leaves the Google button as it was", async () => {
      const server = await setup({});
      const url = await startLogin(server, GOOGLE);
      expect(url.searchParams.has("prompt")).toBe(false);
      expect(url.searchParams.get("scope")).toBe("email profile");

      const { url: done } = await googleSignIn(server);
      expect(done?.searchParams.get("code")).toBeTruthy();
      expect(await users(server)).toContain("google-oauth2|1001");
    });

    it("leaves other logins and existing sessions as they were", async () => {
      const server = await setup({ enforced_domains: [] });
      const other = await signIn(
        server,
        "mock-strategy",
        {},
        `asserts-verified:7:${ANNA}`,
      );
      expect(other.url?.searchParams.get("code")).toBeTruthy();

      const { session } = await createSession(server, "email|userId");
      const response = await authorize(
        server,
        {},
        `tenantId-auth-token=${session.id}`,
      );
      expect(response.headers.get("location")).toContain("code=");
    });
  });

  describe("the Google button", () => {
    it("lets the user choose an account, and asks for the claims", async () => {
      const server = await setup();
      const url = await startLogin(server, GOOGLE);
      expect(url.searchParams.get("prompt")).toBe("select_account");
      expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual([
        "email",
        "openid",
        "profile",
      ]);
    });

    it("sends a Workspace account to its connection and creates nothing", async () => {
      const server = await setup();
      const before = await users(server);
      const { url } = await googleSignIn(server);
      expect(url?.origin).toBe("https://accounts.google.com");
      expect(url?.searchParams.get("client_id")).toBe("workspace-client");
      expect(url?.searchParams.get("login_hint")).toBe(ANNA);
      expect(url?.searchParams.get("hd")).toBe("acme.example");
      expect(await users(server)).toEqual(before);
      expect(await sessions(server)).toEqual([]);

      // The same login continues and ends at the application.
      const done = await callback(
        server,
        url?.searchParams.get("state") ?? "",
        "code",
        account({ aud: "workspace-client" }),
      );
      expect(done.url?.origin).toBe("https://example.com");
      expect(done.url?.searchParams.get("state")).toBe("state");
      expect(done.url?.searchParams.get("code")).toBeTruthy();
      expect(await users(server)).toContain(`google-apps|${ANNA}`);
      expect(await users(server)).not.toContain("google-oauth2|1001");
    });

    it("does not trust the hint: another account is refused", async () => {
      const server = await setup();
      const { url } = await googleSignIn(server);
      const result = await callback(
        server,
        url?.searchParams.get("state") ?? "",
        "code",
        personal({ aud: "workspace-client" }),
      );
      expect(result.url?.searchParams.get("code") ?? null).toBeNull();
      expect(await sessions(server)).toEqual([]);
    });

    it("keeps working for personal accounts and other organizations", async () => {
      const server = await setup();
      const own = await googleSignIn(server, personal());
      expect(own.url?.searchParams.get("code")).toBeTruthy();
      const other = await googleSignIn(
        server,
        account({
          sub: "3003",
          email: "bo@other.example",
          hd: "other.example",
        }),
      );
      expect(other.url?.searchParams.get("code")).toBeTruthy();
      expect(await users(server)).toEqual(
        expect.arrayContaining(["google-oauth2|2002", "google-oauth2|3003"]),
      );
    });

    it("does not cover subdomains", async () => {
      const server = await setup();
      const { url } = await googleSignIn(
        server,
        account({ email: "bo@sub.acme.example", hd: "sub.acme.example" }),
      );
      expect(url?.searchParams.get("code")).toBeTruthy();
    });

    it("refuses a consumer account with a company email", async () => {
      const server = await setup();
      await expectDenied(
        server,
        await googleSignIn(server, account({ hd: undefined })),
      );
      expect(await users(server)).not.toContain("google-oauth2|1001");
    });

    it.each([
      ["issuer", { iss: "https://accounts.example" }],
      ["audience", { aud: "another-client" }],
      ["expiry", { exp: 1 }],
    ])("refuses an ID token with the wrong %s", async (_name, claims) => {
      const server = await setup();
      await expectDenied(server, await googleSignIn(server, account(claims)));
    });

    it("picks none of two connections for a domain", async () => {
      const server = await setup();
      await server.env.data.connections.create(TENANT, {
        ...workspaceConnection({ enforced_domains: ["acme.example"] }),
        id: "con_second",
        name: "second",
      });
      await expectDenied(server, await googleSignIn(server));
      await expectDenied(server, await workspaceSignIn(server));
    });

    it("refuses when the application lacks the connection", async () => {
      const server = await setup();
      await server.env.data.clientConnections.updateByClient(
        TENANT,
        "clientId",
        ["con_google"],
      );
      await expectDenied(server, await googleSignIn(server));
    });
  });

  describe("plus-addresses that skip home realm discovery", () => {
    const PLUS = "anna+test@acme.example";

    async function enterEmail(server: TestServer, email: string) {
      const started = await authorize(server);
      const state =
        new URL(
          started.headers.get("location") ?? "",
          "http://localhost:3000",
        ).searchParams.get("state") ?? "";
      const response = await u2Screen(
        server.u2App,
        server.env,
        "login/identifier",
      ).$post({ query: { state }, form: { username: email } });
      const location = response.headers.get("location");
      return { state, url: location ? new URL(location) : undefined };
    }

    /** Another connection, with the exception, takes the domain as well. */
    const claimDomain = (server: TestServer) =>
      server.env.data.connections.update(TENANT, "mock-strategy", {
        options: {
          client_id: "mockClientId",
          client_secret: "mockClientSecret",
          domain_aliases: ["acme.example"],
          hrd_skip_plus_addresses: true,
        },
      });

    it("go to Google Workspace all the same when the domain is enforced", async () => {
      const server = await setup(
        { hrd_skip_plus_addresses: true, enforced_domains: ["acme.example"] },
        { mockEmail: true },
      );
      const { url } = await enterEmail(server, PLUS);
      expect(url?.searchParams.get("client_id")).toBe("workspace-client");
      expect(url?.searchParams.get("login_hint")).toBe(PLUS);
      expect(await server.getSentEmails()).toEqual([]);

      // The exception works again once the domain isn't enforced.
      await server.env.data.connections.update(TENANT, `con_${WORKSPACE}`, {
        options: workspaceConnection({ hrd_skip_plus_addresses: true }).options,
      });
      expect((await enterEmail(server, PLUS)).url).toBeUndefined();
      expect(await server.getSentEmails()).toHaveLength(1);
    });

    it("keep their route, and are refused, when only another connection claims the enforced domain", async () => {
      const server = await setup();
      await claimDomain(server);
      // The application doesn't have the Workspace connection.
      await server.env.data.clientConnections.updateByClient(
        TENANT,
        "clientId",
        ["email", "mock-strategy"],
      );
      const { url } = await enterEmail(server, PLUS);
      expect(url?.searchParams.get("login_hint")).toBe(PLUS);
      await expectDenied(
        server,
        await callback(server, "code", `asserts-verified:7:${PLUS}`),
      );
    });

    it("are refused with an emailed code when no connection could be picked", async () => {
      const server = await setup(
        { hrd_skip_plus_addresses: true, enforced_domains: ["acme.example"] },
        { mockEmail: true },
      );
      await claimDomain(server);
      const { state, url } = await enterEmail(server, PLUS);
      expect(url).toBeUndefined();
      const otp = (await server.getSentEmails()).at(-1)?.data.code ?? "";
      expect(otp).not.toBe("");
      const response = await u2Screen(
        server.u2App,
        server.env,
        "login/email-otp-challenge",
      ).$post({ query: { state }, form: { code: otp } });
      expect(await response.text()).toContain(REQUIRED);
      expect(response.headers.get("location")).toBeNull();
      await expectDenied(server, { response });
    });
  });

  describe("other ways in", () => {
    it("refuses another identity provider, even one that verifies the email", async () => {
      const server = await setup();
      await expectDenied(
        server,
        await signIn(server, "mock-strategy", {}, `asserts-verified:7:${ANNA}`),
      );
      expect(await users(server)).not.toContain("mock-strategy|7");
    });

    it("refuses a password", async () => {
      const server = await setup();
      const id = `${USERNAME_PASSWORD_PROVIDER}|anna`;
      await server.env.data.users.create(TENANT, {
        user_id: id,
        email: ANNA,
        email_verified: true,
        provider: USERNAME_PASSWORD_PROVIDER,
        connection: Strategy.USERNAME_PASSWORD,
        is_social: false,
      });
      await server.env.data.passwords.create(TENANT, {
        user_id: id,
        password: await bcryptjs.hash("Test1234!", 4),
        algorithm: "bcrypt",
      });
      const login = () =>
        testClient(server.oauthApp, server.env).co.authenticate.$post({
          json: {
            client_id: "clientId",
            credential_type: "http://auth0.com/oauth/grant-type/password-realm",
            realm: Strategy.USERNAME_PASSWORD,
            password: "Test1234!",
            username: ANNA,
          },
        });
      const refused = await login();
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({
        error: "access_denied",
        error_description: REQUIRED,
      });

      await enforce(server, []);
      expect((await login()).status).toBe(200);
    });

    it("refuses an emailed code", async () => {
      const server = await setup(undefined, { mockEmail: true });
      const token = await getAdminToken();
      await testClient(server.managementApp, server.env).email.providers.$post(
        {
          header: { "tenant-id": TENANT },
          json: { name: "mock-email", credentials: { api_key: "apiKey" } },
        },
        { headers: { authorization: `Bearer ${token}` } },
      );
      const oauth = testClient(server.oauthApp, server.env);
      await oauth.passwordless.start.$post(
        {
          json: {
            client_id: "clientId",
            connection: "email",
            email: ANNA,
            send: "code",
            authParams: { scope: "openid offline_access" },
          },
        },
        { headers: { "x-real-ip": "1.2.3.4" } },
      );
      const otp = (await server.getSentEmails()).at(-1)?.data.code ?? "";
      expect(otp).not.toBe("");
      const response = await oauth.oauth.token.$post(
        {
          form: {
            grant_type: "http://auth0.com/oauth/grant-type/passwordless/otp",
            otp,
            client_id: "clientId",
            realm: "email",
            username: ANNA,
          },
        },
        { headers: { "tenant-id": TENANT } },
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error_description: REQUIRED,
      });
      expect(await sessions(server)).toEqual([]);
      expect(await refreshTokens(server)).toEqual([]);
    });

    it("refuses to impersonate a protected account", async () => {
      const server = await setup();
      await createUser(server, "email|anna", ANNA);
      const { login } = await createSession(server, "email|userId");
      await server.env.data.userPermissions.create(TENANT, "email|userId", {
        user_id: "email|userId",
        resource_server_identifier: "https://api.example.com/",
        permission_name: "users:impersonate",
      });
      const impersonate = u2Screen(server.u2App, server.env, "impersonate");
      const submit = (user_id: string) =>
        impersonate.$post({
          query: { state: login.id },
          form: { impersonate: "true", user_id },
        });
      const refused = await submit("email|anna");
      expect(refused.headers.get("location") ?? "").not.toContain("code=");
      expect(await refused.text()).not.toContain("code=");

      await enforce(server, []);
      const allowed = await submit("email|anna");
      expect(
        `${allowed.headers.get("location")} ${await allowed.text()}`,
      ).toContain("code=");
    });
  });

  describe.each(["kysely", "drizzle"] as const)(
    "linked identities (%s)",
    (adapter) => {
      it("refuses a private login linked to a protected account", async () => {
        const server = await setup(undefined, { adapter });
        await createUser(server, `google-apps|${ANNA}`, ANNA);
        await createUser(
          server,
          "google-oauth2|2002",
          "anna@personal.example",
          {
            linked_to: `google-apps|${ANNA}`,
          },
        );
        const result = await googleSignIn(server, personal());
        if (adapter === "drizzle") {
          // This adapter doesn't return `linked_to`, so the login is not
          // resolved to the protected account, but stays its own.
          expect((await sessions(server)).map((it) => it.user_id)).toEqual([
            "google-oauth2|2002",
          ]);
          return;
        }
        await expectDenied(server, result);

        await enforce(server, []);
        const { url } = await googleSignIn(server, personal());
        expect(url?.searchParams.get("code")).toBeTruthy();
      });

      it("protects a private account that a work identity is linked to", async () => {
        const server = await setup(undefined, { adapter });
        await createUser(server, "google-oauth2|2002", "anna@personal.example");
        await createUser(server, `google-apps|${ANNA}`, ANNA, {
          linked_to: "google-oauth2|2002",
        });
        await expectDenied(server, await googleSignIn(server, personal()));

        await workspaceSignIn(server);
        expect((await sessions(server))[0]?.authentication?.methods).toEqual([
          {
            name: "federated",
            timestamp: expect.any(String),
            connection: WORKSPACE,
            hosted_domain: "acme.example",
          },
        ]);
      });
    },
  );

  describe("existing sessions", () => {
    const silent = async (server: TestServer, cookie: string) =>
      (
        await authorize(
          server,
          {
            prompt: "none",
            response_mode: AuthorizationResponseMode.WEB_MESSAGE,
          },
          cookie,
        )
      ).text();

    it("keeps one that started with the required sign-in, also from before", async () => {
      const server = await setup({});
      const { cookie: id } = await workspaceSignIn(server);
      expect(id).toBeTruthy();
      await enforce(server, ["acme.example"]);

      const cookie = `tenantId-auth-token=${id}`;
      const response = await authorize(server, {}, cookie);
      expect(response.headers.get("location")).toContain("code=");
      expect(await silent(server, cookie)).toContain('"code"');
    });

    it("asks for a new sign-in on any other, once the domain is enforced", async () => {
      const server = await setup({});
      await createUser(server, "email|anna", ANNA);
      const { session } = await createSession(server, "email|anna");
      const cookie = `tenantId-auth-token=${session.id}`;
      const before = await authorize(server, {}, cookie);
      expect(before.headers.get("location")).toContain("code=");

      await enforce(server, ["acme.example"]);
      const after = await authorize(server, {}, cookie);
      expect(after.status).toBe(302);
      expect(after.headers.get("location")).not.toContain("code=");
      expect(after.headers.get("location")).toMatch(/\/u2?\/login/);
      expect(await silent(server, cookie)).toContain("login_required");
    });

    it("asks for a sign-in when an action makes the account a protected one", async () => {
      const server = await setup();
      const { session } = await createSession(server, "email|userId");
      const cookie = `tenantId-auth-token=${session.id}`;
      expect(await silent(server, cookie)).toContain('"code"');

      server.env.hooks = {
        onExecutePostLogin: async () => {
          await server.env.data.users.update(TENANT, "email|userId", {
            email: ANNA,
          });
        },
      };
      const response = await silent(server, cookie);
      expect(response).toContain("login_required");
      expect(response).not.toContain('"code"');
    });

    it.each(["email", "sms"])(
      "says why a login that waited on the %s code screen can't go on",
      async (channel) => {
        const server = await setup();
        await createUser(server, "email|anna", ANNA);
        const { login } = await createSession(server, "email|anna");
        await server.env.data.loginSessions.update(TENANT, login.id, {
          state: LoginSessionState.AUTHENTICATED,
          user_id: "email|anna",
          authParams: { ...login.authParams, username: ANNA },
        });
        const response = await u2Screen(
          server.u2App,
          server.env,
          `login/${channel}-otp-challenge`,
        ).$post({ query: { state: login.id }, form: { code: "123456" } });
        expect(await response.text()).toContain(REQUIRED);
      },
    );

    it("does not touch sessions of unprotected accounts", async () => {
      const server = await setup();
      const { session } = await createSession(server, "email|userId");
      const cookie = `tenantId-auth-token=${session.id}`;
      const response = await authorize(server, {}, cookie);
      expect(response.headers.get("location")).toContain("code=");
    });

    it("protects the account page", async () => {
      const server = await setup();
      await createUser(server, "email|anna", ANNA);
      const { session } = await createSession(server, "email|anna");
      const response = await server.oauthApp.request(
        "/account?client_id=clientId",
        { headers: { cookie: `tenantId-auth-token=${session.id}` } },
        server.env,
      );
      expect(response.headers.get("location")).toContain("/login/");
    });

    it("refuses a code issued before the domain was enforced", async () => {
      const server = await setup({});
      const { url } = await googleSignIn(server);
      await enforce(server, ["acme.example"]);
      const response = await server.oauthApp.request(
        "/oauth/token",
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code: url?.searchParams.get("code") ?? "",
            redirect_uri: "https://example.com/callback",
            client_id: "clientId",
            client_secret: "clientSecret",
          }),
        },
        server.env,
      );
      expect(response.status).toBe(400);
      expect(await refreshTokens(server)).toEqual([]);
    });
  });

  describe("refresh tokens", () => {
    it("keep working when issued for the required sign-in, even without a session", async () => {
      const server = await setup({});
      const { url } = await workspaceSignIn(server);
      const { refresh_token } = await redeem(server, url);
      await enforce(server, ["acme.example"]);
      const first = await refresh(server, refresh_token);
      expect(first.status).toBe(200);

      for (const session of await sessions(server)) {
        await server.env.data.sessions.remove(TENANT, session.id);
      }
      const next: { refresh_token?: string } = await first.json();
      expect(
        (await refresh(server, next.refresh_token ?? refresh_token)).status,
      ).toBe(200);
    });

    it("are refused when issued for another sign-in, and come back when turned off", async () => {
      const server = await setup({});
      const { url } = await googleSignIn(server);
      const { refresh_token } = await redeem(server, url);
      await enforce(server, ["acme.example"]);

      const refused = await refresh(server, refresh_token);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({
        error: "invalid_grant",
        error_description: REQUIRED,
      });

      await enforce(server, []);
      expect((await refresh(server, refresh_token)).status).toBe(200);
    });

    it("from a custom token exchange are no proof of a sign-in", async () => {
      const server = await setup();
      await createUser(server, `google-apps|${ANNA}`, ANNA);
      const { wireToken } = await createTestRefreshToken(server.env, TENANT, {
        id: "cte-token",
        login_id: "",
        user_id: `google-apps|${ANNA}`,
        client_id: "clientId",
        resource_servers: [
          { audience: "https://example.com", scopes: "openid" },
        ],
        auth_connection: WORKSPACE,
        auth_strategy: {
          strategy: Strategy.GOOGLE_APPS,
          strategy_type: "enterprise",
        },
        device,
        rotating: false,
      });
      expect((await refresh(server, wireToken)).status).toBe(403);
    });
  });

  it("exchanges an access token only with a session that complies", async () => {
    const server = await setup({});
    const { data } = server.env;
    await data.clients.create(TENANT, {
      client_id: "exchange",
      client_secret: "secret",
      name: "Exchange",
      organization_usage: "allow",
      grant_types: ["urn:ietf:params:oauth:grant-type:token-exchange"],
    });
    await data.organizations.create(TENANT, { id: "org_1", name: "org_1" });
    const { cookie: sid } = await workspaceSignIn(server);
    const user_id = `google-apps|${ANNA}`;
    await data.userOrganizations.create(TENANT, {
      user_id,
      organization_id: "org_1",
    });
    await enforce(server, ["acme.example"]);

    const key = await getCertificate();
    const exchange = async (session?: string) =>
      server.oauthApp.request(
        "/oauth/token",
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
            subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
            subject_token: await signJWT(
              "RS256",
              pemToBuffer(key.pkcs7 ?? ""),
              {
                iss: "http://localhost:3000/",
                sub: user_id,
                aud: "https://example.com",
                scope: "",
                tenant_id: TENANT,
                sid: session,
              },
              {
                includeIssuedTimestamp: true,
                expiresInSeconds: 3600,
                headers: { kid: key.kid },
              },
            ),
            client_id: "exchange",
            client_secret: "secret",
            organization: "org_1",
          }),
        },
        server.env,
      );
    expect((await exchange(sid)).status).toBe(200);
    // An expired session shows nothing, even while its row is still there.
    const past = new Date(Date.now() - 1000).toISOString();
    for (const field of ["expires_at", "idle_expires_at"]) {
      const live = await data.sessions.get(TENANT, sid ?? "");
      await data.sessions.update(TENANT, sid ?? "", { [field]: past });
      expect((await exchange(sid)).status).toBe(403);
      await data.sessions.update(TENANT, sid ?? "", {
        expires_at:
          live?.expires_at ?? new Date(Date.now() + 1e6).toISOString(),
        idle_expires_at:
          live?.idle_expires_at ?? new Date(Date.now() + 1e6).toISOString(),
      });
      expect((await exchange(sid)).status).toBe(200);
    }

    const refused = await exchange();
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      error: "invalid_grant",
      error_description: REQUIRED,
    });
  });

  describe("management API", () => {
    const call = async (
      server: TestServer,
      method: string,
      path: string,
      body: unknown,
    ) =>
      server.managementApp.request(
        path,
        {
          method,
          headers: {
            authorization: `Bearer ${await getAdminToken()}`,
            "tenant-id": TENANT,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        },
        server.env,
      );
    const path = `/connections/con_${WORKSPACE}`;
    const stored = async (server: TestServer) =>
      (await server.env.data.connections.get(TENANT, `con_${WORKSPACE}`))
        ?.options.enforced_domains;

    it("turns enforcement on, keeps it on updates and turns it off", async () => {
      const server = await setup({});
      const { options } = workspaceConnection();
      const update = (extra: object) =>
        call(server, "PATCH", path, { options: { ...options, ...extra } });

      expect((await update({})).status).toBe(200);
      expect(await stored(server)).toBeUndefined();
      expect(
        (await update({ enforced_domains: ["ACME.example"] })).status,
      ).toBe(200);
      expect(await stored(server)).toEqual(["acme.example"]);
      // Options are replaced as a whole; a client without the field keeps it.
      expect((await update({})).status).toBe(200);
      expect(await stored(server)).toEqual(["acme.example"]);
      expect((await update({ enforced_domains: [] })).status).toBe(200);
      expect(await stored(server)).toEqual([]);
    });

    it("refuses a domain that is not the connection's own", async () => {
      const server = await setup({});
      const response = await call(server, "PATCH", path, {
        options: {
          ...workspaceConnection().options,
          enforced_domains: ["other.example"],
        },
      });
      expect(response.status).toBe(400);
      expect(await stored(server)).toBeUndefined();
    });

    it("refuses a second connection for an enforced domain", async () => {
      const server = await setup();
      const response = await call(server, "POST", "/connections", {
        name: "second",
        strategy: Strategy.GOOGLE_APPS,
        options: workspaceConnection({ enforced_domains: ["acme.example"] })
          .options,
      });
      expect(response.status).toBe(400);
    });

    it("refuses other strategies", async () => {
      const server = await setup();
      const response = await call(server, "POST", "/connections", {
        name: "social",
        strategy: Strategy.GOOGLE_OAUTH2,
        options: { enforced_domains: ["acme.example"] },
      });
      expect(response.status).toBe(400);
    });
  });
});
