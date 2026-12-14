import { describe, it, expect } from "vitest";
import { getTestServer } from "../../helpers/test-server";

type TestEnv = Awaited<ReturnType<typeof getTestServer>>["env"];

const USER_ID = "email|account-apps";
const OTHER_USER_ID = "email|account-apps-other";
const THIRD_PARTY_CLIENT = "thirdPartyClient";

const device = {
  last_ip: "",
  initial_ip: "",
  last_user_agent: "",
  initial_user_agent: "",
  initial_asn: "",
  last_asn: "",
};

async function seed(env: TestEnv) {
  for (const user_id of [USER_ID, OTHER_USER_ID]) {
    await env.data.users.create("tenantId", {
      user_id,
      email: `${user_id.split("|")[1]}@example.com`,
      email_verified: true,
      connection: "email",
      provider: "email",
      is_social: false,
    });
  }

  await env.data.clients.create("tenantId", {
    client_id: THIRD_PARTY_CLIENT,
    name: "Partner Reader",
    callbacks: ["https://partner.example.com/callback"],
  });

  const loginSession = await env.data.loginSessions.create("tenantId", {
    expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
    csrf_token: "csrf",
    authParams: { client_id: "clientId" },
  });

  await env.data.sessions.create("tenantId", {
    id: "account-apps-session",
    user_id: USER_ID,
    clients: ["clientId"],
    expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
    used_at: new Date().toISOString(),
    login_session_id: loginSession.id,
    device,
  });

  return loginSession.id;
}

function createRefreshToken(
  env: TestEnv,
  id: string,
  user_id: string,
  client_id: string,
  last_exchanged_at?: string,
) {
  return env.data.refreshTokens.create("tenantId", {
    id,
    login_id: "ls1",
    user_id,
    client_id,
    device,
    resource_servers: [],
    rotating: false,
    ...(last_exchanged_at ? { last_exchanged_at } : {}),
  });
}

const headers = {
  "tenant-id": "tenantId",
  cookie: "tenantId-auth-token=account-apps-session",
};

const formHeaders = {
  ...headers,
  "content-type": "application/x-www-form-urlencoded",
};

describe("u2 account apps", () => {
  it("lists the applications the user has granted access to", async () => {
    const { u2App, env } = await getTestServer();
    const state = await seed(env);

    await env.data.grants.create("tenantId", {
      user_id: USER_ID,
      clientID: THIRD_PARTY_CLIENT,
      scope: ["openid", "read:articles"],
    });
    // Another user's grant must not show up.
    await env.data.grants.create("tenantId", {
      user_id: OTHER_USER_ID,
      clientID: "clientId",
      scope: ["write:secret"],
    });
    await createRefreshToken(
      env,
      "rt-used",
      USER_ID,
      THIRD_PARTY_CLIENT,
      "2026-03-04T10:00:00.000Z",
    );

    const response = await u2App.request(
      `/account/apps?state=${encodeURIComponent(state)}`,
      { method: "GET", headers },
      env,
    );

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("Authorized Apps");
    expect(body).toContain("Partner Reader");
    expect(body).toContain("read:articles");
    expect(body).toContain(
      `Last used ${new Date("2026-03-04T10:00:00.000Z").toLocaleDateString("en")}`,
    );
    expect(body).toContain("Revoke access");
    expect(body).not.toContain("write:secret");
  });

  it("shows an empty state without grants", async () => {
    const { u2App, env } = await getTestServer();
    const state = await seed(env);

    const response = await u2App.request(
      `/account/apps?state=${encodeURIComponent(state)}`,
      { method: "GET", headers },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toContain(
      "You haven't given any applications access to your account.",
    );
  });

  it("revokes a grant and the refresh tokens of that client only", async () => {
    const { u2App, env } = await getTestServer();
    const state = await seed(env);

    const grant = await env.data.grants.create("tenantId", {
      user_id: USER_ID,
      clientID: THIRD_PARTY_CLIENT,
      scope: ["read:articles"],
    });
    await createRefreshToken(env, "rt-partner", USER_ID, THIRD_PARTY_CLIENT);
    await createRefreshToken(env, "rt-first-party", USER_ID, "clientId");
    await createRefreshToken(
      env,
      "rt-other-user",
      OTHER_USER_ID,
      THIRD_PARTY_CLIENT,
    );

    const response = await u2App.request(
      `/account/apps?state=${encodeURIComponent(state)}`,
      {
        method: "POST",
        headers: formHeaders,
        body: `action=${encodeURIComponent(`revoke_grant:${grant.id}`)}`,
      },
      env,
    );

    const body = await response.text();
    expect(body).toContain("Access revoked.");
    expect(body).not.toContain("Partner Reader");

    expect(await env.data.grants.getById("tenantId", grant.id)).toBeNull();
    expect(
      (await env.data.refreshTokens.get("tenantId", "rt-partner"))?.revoked_at,
    ).toBeTruthy();
    expect(
      (await env.data.refreshTokens.get("tenantId", "rt-first-party"))
        ?.revoked_at,
    ).toBeFalsy();
    expect(
      (await env.data.refreshTokens.get("tenantId", "rt-other-user"))
        ?.revoked_at,
    ).toBeFalsy();
  });

  it("refuses to revoke another user's grant", async () => {
    const { u2App, env } = await getTestServer();
    const state = await seed(env);

    const otherGrant = await env.data.grants.create("tenantId", {
      user_id: OTHER_USER_ID,
      clientID: THIRD_PARTY_CLIENT,
      scope: ["read:articles"],
    });
    await createRefreshToken(
      env,
      "rt-other-user",
      OTHER_USER_ID,
      THIRD_PARTY_CLIENT,
    );

    const response = await u2App.request(
      `/account/apps?state=${encodeURIComponent(state)}`,
      {
        method: "POST",
        headers: formHeaders,
        body: `action=${encodeURIComponent(`revoke_grant:${otherGrant.id}`)}`,
      },
      env,
    );

    expect(await response.text()).toContain("Failed to revoke access");
    expect(
      await env.data.grants.getById("tenantId", otherGrant.id),
    ).not.toBeNull();
    expect(
      (await env.data.refreshTokens.get("tenantId", "rt-other-user"))
        ?.revoked_at,
    ).toBeFalsy();
  });

  it("links to the page from the account hub with a grant count", async () => {
    const { u2App, env } = await getTestServer();
    const state = await seed(env);

    await env.data.grants.create("tenantId", {
      user_id: USER_ID,
      clientID: THIRD_PARTY_CLIENT,
      scope: ["read:articles"],
    });

    const response = await u2App.request(
      `/account?state=${encodeURIComponent(state)}`,
      { method: "GET", headers },
      env,
    );

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("/account/apps?state=");
    expect(body).toContain("1 app");
  });

  it("requires a signed-in session", async () => {
    const { u2App, env } = await getTestServer();
    const state = await seed(env);

    const response = await u2App.request(
      `/account/apps?state=${encodeURIComponent(state)}`,
      { method: "GET", headers: { "tenant-id": "tenantId" } },
      env,
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("login");
  });
});
