import { describe, it, expect, vi, afterEach } from "vitest";
import { LoginSessionState, Session } from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import {
  ACTOR_ID,
  SESSION_ID,
  SUBJECT_ID,
  TestServer,
  TokenBody,
  authorize,
  claims,
  exchangeCode,
  impersonate,
  impersonateAndExchange,
  seedLogin,
  seedUsers,
  submit,
  userIdOfCode,
} from "../../helpers/impersonation";
import { isReassignedSession } from "../../../src/helpers/impersonation";
import { parseJWT } from "../../../src/utils/jwt";
import {
  formatRefreshToken,
  generateRefreshTokenParts,
  hashRefreshTokenSecret,
} from "../../../src/utils/refresh-token-format";

async function setup(session?: Parameters<typeof seedUsers>[1]) {
  const server = await getTestServer();
  await seedUsers(server.env, session);
  return server;
}

const getSession = (server: TestServer, id = SESSION_ID) =>
  server.env.data.sessions.get("tenantId", id);

function locationOf(response: Response) {
  return new URL(response.headers.get("location") ?? "", "http://localhost");
}

/** A second client of the same tenant, sharing the browser session. */
async function createOtherClient(server: TestServer) {
  await server.env.data.clients.create("tenantId", {
    client_id: "otherClient",
    client_secret: "otherSecret",
    name: "Other",
    callbacks: ["https://example.com/callback"],
    web_origins: ["https://example.com"],
  });
}

/** MFA for everybody, with a TOTP factor for the signed-in user. */
async function requireTotp(server: TestServer) {
  const tenant = await server.env.data.tenants.get("tenantId");
  await server.env.data.tenants.update("tenantId", {
    mfa: {
      ...tenant?.mfa,
      policy: "always",
      factors: { ...tenant?.mfa?.factors, otp: true },
    },
  });
  await server.env.data.authenticationMethods.create("tenantId", {
    user_id: ACTOR_ID,
    type: "totp",
    totp_secret: "JBSWY3DPEHPK3PXP",
    confirmed: true,
  });
}

/** What the challenge screen leaves behind once the code was right. */
async function passTotpChallenge(server: TestServer, state: string) {
  const login = await server.env.data.loginSessions.get("tenantId", state);
  await server.env.data.loginSessions.update("tenantId", state, {
    state: LoginSessionState.AUTHENTICATED,
    state_data: JSON.stringify({
      ...JSON.parse(login?.state_data ?? "{}"),
      mfa_verified: true,
      mfa_method: "totp",
    }),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the browser session during an impersonation", () => {
  it("keeps belonging to the signed-in user, with their methods", async () => {
    const methods = [
      { name: "mfa", type: "totp", timestamp: new Date().toISOString() },
    ];
    const server = await setup({ authentication: { methods } });

    const { state } = await impersonateAndExchange(server);

    expect(await getSession(server)).toMatchObject({
      user_id: ACTOR_ID,
      authentication: {
        methods,
        impersonations: [{ client_id: "clientId", user_id: SUBJECT_ID }],
      },
    });
    expect(
      await server.env.data.loginSessions.get("tenantId", state),
    ).toMatchObject({ user_id: ACTOR_ID, state: LoginSessionState.COMPLETED });
  });

  it("a new login continues as the signed-in user, who can then renew silently", async () => {
    const server = await setup();
    await impersonateAndExchange(server);

    const login = await authorize(server);
    expect(login.status).toBe(302);
    expect(
      await userIdOfCode(server, locationOf(login).searchParams.get("code")),
    ).toBe(ACTOR_ID);
    expect((await getSession(server))?.authentication?.impersonations).toEqual(
      [],
    );

    const silent = await authorize(server, { prompt: "none" });
    expect(
      await userIdOfCode(server, locationOf(silent).searchParams.get("code")),
    ).toBe(ACTOR_ID);
  });

  it("silent authentication asks for a login and keeps the session", async () => {
    const server = await setup();
    await impersonateAndExchange(server);

    const silent = await authorize(server, { prompt: "none" });

    const { searchParams } = locationOf(silent);
    expect(searchParams.get("error")).toBe("login_required");
    expect(searchParams.has("code")).toBe(false);
    expect(silent.headers.getSetCookie()).toEqual([]);
    expect((await getSession(server))?.revoked_at).toBeFalsy();
  });

  it("silent authentication of another client gives the signed-in user", async () => {
    const server = await setup();
    await createOtherClient(server);
    await impersonateAndExchange(server);

    const silent = await authorize(server, {
      prompt: "none",
      client_id: "otherClient",
    });

    expect(
      await userIdOfCode(server, locationOf(silent).searchParams.get("code")),
    ).toBe(ACTOR_ID);
  });

  it("continuing as yourself forgets a user picked earlier in the login", async () => {
    const server = await setup();
    const state = await seedLogin(server.env);
    await server.env.data.loginSessions.update("tenantId", state, {
      state: LoginSessionState.AUTHENTICATED,
      state_data: JSON.stringify({
        impersonation: {
          user_id: SUBJECT_ID,
          impersonator: { user_id: ACTOR_ID },
        },
      }),
    });

    const response = await submit(server, state, { continue: "true" });

    const body: { redirect: string } = await response.json();
    const code = new URL(body.redirect).searchParams.get("code");
    expect(await userIdOfCode(server, code)).toBe(ACTOR_ID);
  });
});

describe("an impersonation that needs MFA first", () => {
  async function pendingMfa() {
    const server = await setup();
    await requireTotp(server);
    const { state, redirect } = await impersonateRelative(server);
    expect(redirect).toContain("/mfa/totp-challenge");

    await passTotpChallenge(server, state);
    const resume = () =>
      server.oauthApp.request(
        `/authorize/resume?state=${state}`,
        {},
        server.env,
      );
    return { server, resume };
  }

  async function impersonateRelative(server: TestServer) {
    const state = await seedLogin(server.env);
    const response = await submit(server, state, {
      impersonate: "true",
      user_id: SUBJECT_ID,
    });
    const body: { redirect: string } = await response.json();
    return { state, redirect: body.redirect };
  }

  it("asks for the signed-in user's factor and then goes on", async () => {
    const { server, resume } = await pendingMfa();

    const response = await resume();

    expect(
      await userIdOfCode(server, locationOf(response).searchParams.get("code")),
    ).toBe(SUBJECT_ID);
    const session = await getSession(server);
    expect(session?.user_id).toBe(ACTOR_ID);
    expect(session?.authentication?.methods).toMatchObject([{ name: "mfa" }]);
    expect(session?.authentication?.impersonations).toHaveLength(1);
  });

  it("stops when the permission is gone by then", async () => {
    const { server, resume } = await pendingMfa();
    await server.env.data.userPermissions.remove("tenantId", ACTOR_ID, {
      resource_server_identifier: "https://api.example.com/",
      permission_name: "users:impersonate",
    });

    const response = await resume();

    expect(response.status).toBe(403);
  });
});

describe("the signed-in user's next login pauses for another step", () => {
  const scope = "openid read:articles";

  /** After the resumed login the client is the signed-in user's again. */
  async function expectSignedInUserAgain(server: TestServer, state: string) {
    const resumed = await server.oauthApp.request(
      `/authorize/resume?state=${state}`,
      { headers: { cookie: `tenantId-auth-token=${SESSION_ID}` } },
      server.env,
    );
    expect(
      await userIdOfCode(server, locationOf(resumed).searchParams.get("code")),
    ).toBe(ACTOR_ID);
    expect((await getSession(server))?.authentication?.impersonations).toEqual(
      [],
    );

    const silent = await authorize(server, { prompt: "none", scope });
    expect(
      await userIdOfCode(server, locationOf(silent).searchParams.get("code")),
    ).toBe(ACTOR_ID);
  }

  it("consent", async () => {
    const server = await setup();
    await server.env.data.clients.update("tenantId", "clientId", {
      is_first_party: false,
    });
    await server.env.data.grants?.create("tenantId", {
      user_id: SUBJECT_ID,
      clientID: "clientId",
      scope: ["read:articles"],
    });
    await impersonateAndExchange(server, { scope });

    const login = locationOf(await authorize(server, { scope }));
    expect(login.pathname).toContain("/consent");
    const state = login.searchParams.get("state") ?? "";
    const approved = await server.u2App.request(
      `/consent?state=${state}`,
      {
        method: "POST",
        headers: {
          cookie: `tenantId-auth-token=${SESSION_ID}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "",
      },
      server.env,
    );
    expect(approved.headers.get("location")).toContain("/authorize/resume");

    await expectSignedInUserAgain(server, state);
  });

  it("MFA", async () => {
    const server = await setup();
    await impersonateAndExchange(server, { scope });
    await requireTotp(server);

    const login = locationOf(await authorize(server, { scope }));
    expect(login.pathname).toContain("/mfa/totp-challenge");
    const state = login.searchParams.get("state") ?? "";
    await passTotpChallenge(server, state);

    await expectSignedInUserAgain(server, state);
  });
});

describe("logout after an impersonation", () => {
  async function setupLogout() {
    const server = await setup();
    await createOtherClient(server);
    for (const id of ["clientId", "otherClient"]) {
      await server.env.data.clients.update("tenantId", id, {
        oidc_logout: { backchannel_logout_urls: [`https://${id}.example.com`] },
      });
    }
    await server.env.data.sessions.update("tenantId", SESSION_ID, {
      clients: ["clientId", "otherClient"],
    });
    // The other user's own browser session
    const actorSession = await getSession(server);
    await server.env.data.sessions.create("tenantId", {
      id: "subject-session",
      user_id: SUBJECT_ID,
      login_session_id: actorSession?.login_session_id ?? "",
      clients: ["clientId"],
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      device: {
        last_ip: "",
        initial_ip: "",
        last_user_agent: "",
        initial_user_agent: "",
        initial_asn: "",
        last_asn: "",
      },
    });
    const { tokens } = await impersonateAndExchange(server);
    const delivered = new Map<string, Record<string, unknown>>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const token = new URLSearchParams(String(init?.body)).get(
          "logout_token",
        );
        delivered.set(new URL(url).hostname, {
          ...parseJWT(token ?? "")?.payload,
        });
        return new Response("");
      }),
    );
    return { server, tokens, delivered };
  }

  it.each(["/v2/logout", "/oidc/logout"])(
    "%s ends the signed-in user's session only",
    async (path) => {
      const { server, tokens, delivered } = await setupLogout();
      const query =
        path === "/v2/logout"
          ? "client_id=clientId"
          : `id_token_hint=${tokens.id_token}`;

      const response = await server.oauthApp.request(
        `${path}?${query}`,
        { headers: { cookie: `tenantId-auth-token=${SESSION_ID}` } },
        server.env,
      );

      expect(response.status).toBeLessThan(400);
      expect((await getSession(server))?.revoked_at).toBeTruthy();
      expect(
        (await getSession(server, "subject-session"))?.revoked_at,
      ).toBeFalsy();
      await vi.waitFor(() => expect(delivered.size).toBe(2));
      expect(delivered.get("clientid.example.com")).toMatchObject({
        sid: SESSION_ID,
      });
      expect(delivered.get("clientid.example.com")).not.toHaveProperty("sub");
      expect(delivered.get("otherclient.example.com")).toMatchObject({
        sid: SESSION_ID,
        sub: ACTOR_ID,
      });

      // The tokens end with the session
      const userinfo = await server.oauthApp.request(
        "/userinfo",
        { headers: { authorization: `Bearer ${tokens.access_token}` } },
        server.env,
      );
      expect(userinfo.status).toBe(401);
    },
  );
});

describe("logins that can't be continued as another user", () => {
  it.each([
    ["device", { deviceFlow: { deviceCodeHash: "hash" } }],
    ["connect", { connect: { integration_type: "wordpress" } }],
    ["account", { account: { screen: "account" } }],
  ])("%s", async (_name, data) => {
    const server = await setup();
    const state = await seedLogin(server.env);
    await server.env.data.loginSessions.update("tenantId", state, {
      state_data: JSON.stringify({ hookId: "page:impersonate", ...data }),
    });

    const response = await submit(server, state, {
      impersonate: "true",
      user_id: SUBJECT_ID,
    });

    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain("not available");
    expect((await getSession(server))?.user_id).toBe(ACTOR_ID);
  });

  it("a third-party client the user has not consented to", async () => {
    const server = await setup();
    await server.env.data.clients.update("tenantId", "clientId", {
      is_first_party: false,
    });
    const state = await seedLogin(server.env);

    const refused = await submit(server, state, {
      impersonate: "true",
      user_id: SUBJECT_ID,
    });
    expect(refused.status).toBe(400);

    await server.env.data.grants?.create("tenantId", {
      user_id: SUBJECT_ID,
      clientID: "clientId",
      scope: ["openid", "email", "profile", "offline_access"],
    });
    const { redirect } = await impersonate(server);
    expect(redirect.searchParams.get("code")).toBeTruthy();
  });

  it("a session that has ended", async () => {
    const server = await setup();
    const state = await seedLogin(server.env);
    await server.env.data.sessions.update("tenantId", SESSION_ID, {
      revoked_at: new Date().toISOString(),
    });

    const response = await submit(server, state, {
      impersonate: "true",
      user_id: SUBJECT_ID,
    });

    expect(response.status).toBe(400);
  });
});

describe("a single-page app with the code flow and PKCE", () => {
  it("first page load gets the tokens, a reload asks for a login", async () => {
    const server = await setup();

    // The first load: redeem the code from the redirect, then call an API.
    const { tokens } = await impersonateAndExchange(server);
    expect(claims(tokens.access_token)).toMatchObject({
      sub: SUBJECT_ID,
      act: { sub: ACTOR_ID },
    });
    const userinfo = await server.oauthApp.request(
      "/userinfo",
      { headers: { authorization: `Bearer ${tokens.access_token}` } },
      server.env,
    );
    expect(await userinfo.json()).toMatchObject({ sub: SUBJECT_ID });

    // The reload: the SDK's hidden iframe.
    const silent = await authorize(server, {
      prompt: "none",
      response_mode: "web_message",
    });
    expect(silent.status).toBe(200);
    const page = await silent.text();
    expect(page).toContain("login_required");
    expect(page).not.toContain(SUBJECT_ID);

    // The app then sends the browser to log in: the signed-in user, unmarked.
    const login = await authorize(server);
    const response = await exchangeCode(
      server,
      locationOf(login).searchParams.get("code"),
      false,
    );
    expect(response.status).toBe(200);
    const next: TokenBody = await response.json();
    expect(claims(next.access_token).sub).toBe(ACTOR_ID);
    expect(claims(next.access_token)).not.toHaveProperty("act");
  });
});

describe("ordinary sessions are never taken for a reassigned one", () => {
  const timestamp = "2026-01-01T00:00:00.000Z";
  const stored: [string, Session["authentication"]][] = [
    ["no record (password, code, social, SAML, older sessions)", undefined],
    ["a completed MFA", { methods: [{ name: "mfa", timestamp }] }],
    [
      "a Google Workspace sign-in",
      {
        methods: [
          {
            name: "federated",
            timestamp,
            connection: "workspace",
            hosted_domain: "example.com",
          },
        ],
      },
    ],
    [
      "no methods, acting as another user in another client",
      {
        methods: [],
        impersonations: [
          {
            client_id: "otherClient",
            user_id: SUBJECT_ID,
            started_at: timestamp,
          },
        ],
      },
    ],
    [
      "no methods, after acting as another user",
      { methods: [], impersonations: [] },
    ],
  ];

  // The first drizzle test also loads that adapter.
  const options = { timeout: 20_000 };
  describe.each(["kysely", "drizzle"] as const)("%s", options, (adapter) => {
    it.each(stored)("%s", async (_name, authentication) => {
      const server = await getTestServer({ adapter });
      await seedUsers(server.env, { authentication });
      // An unrelated write must not turn it into one either.
      await server.env.data.sessions.update("tenantId", SESSION_ID, {
        used_at: new Date().toISOString(),
      });

      const session = await getSession(server);
      expect(session?.authentication).toEqual(authentication);
      expect(session && isReassignedSession(session)).toBe(false);

      const silent = await authorize(server, { prompt: "none" });
      expect(
        await userIdOfCode(server, locationOf(silent).searchParams.get("code")),
      ).toBe(ACTOR_ID);
    });
  });
});

describe("a session an earlier version handed to another user", () => {
  const reassigned = {
    user_id: SUBJECT_ID,
    authentication: { methods: [] },
  };

  it("does not log anybody in", async () => {
    const server = await setup(reassigned);

    const login = await authorize(server);
    expect(locationOf(login).pathname).toContain("/login");

    const silent = await authorize(server, { prompt: "none" });
    expect(locationOf(silent).searchParams.get("error")).toBe("login_required");
  });

  it.each([
    [SUBJECT_ID, 403],
    [ACTOR_ID, 200],
  ])("a refresh token of %s under it gives %i", async (user_id, status) => {
    const server = await setup(reassigned);
    const { lookup, secret } = generateRefreshTokenParts();
    await server.env.data.refreshTokens.create("tenantId", {
      id: "legacy-refresh-token",
      login_id: "",
      session_id: SESSION_ID,
      user_id,
      client_id: "clientId",
      resource_servers: [{ audience: "https://example.com", scopes: "openid" }],
      device: {
        last_ip: "",
        initial_ip: "",
        last_user_agent: "",
        initial_user_agent: "",
        initial_asn: "",
        last_asn: "",
      },
      rotating: false,
      token_lookup: lookup,
      token_hash: await hashRefreshTokenSecret(secret),
      family_id: "legacy-refresh-token",
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    });

    const response = await server.oauthApp.request(
      "/oauth/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: "clientId",
          client_secret: "clientSecret",
          refresh_token: formatRefreshToken(lookup, secret),
        }).toString(),
      },
      server.env,
    );

    expect(response.status).toBe(status);
    if (status === 403) {
      expect(await response.json()).toMatchObject({
        error_description: "Refresh token is no longer valid",
      });
    }
  });
});
