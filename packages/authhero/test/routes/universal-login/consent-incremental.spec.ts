import { describe, it, expect } from "vitest";
import { getTestServer } from "../../helpers/test-server";
import type { Bindings } from "../../../src/types";

async function setup(env: Bindings, scope: string) {
  const session = await env.data.sessions.create("tenantId", {
    id: `session_${Math.random().toString(36).slice(2)}`,
    login_session_id: "ignored",
    user_id: "email|userId",
    clients: ["clientId"],
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    used_at: new Date().toISOString(),
    device: {
      last_ip: "",
      initial_ip: "",
      last_user_agent: "",
      initial_user_agent: "",
      initial_asn: "",
      last_asn: "",
    },
  });
  const loginSession = await env.data.loginSessions.create("tenantId", {
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    csrf_token: "csrfToken",
    session_id: session.id,
    authParams: {
      client_id: "clientId",
      redirect_uri: "https://example.com/callback",
      scope,
    },
  });
  return { session, loginSession };
}

/** Distinct scope list items: the page carries the screen as HTML and JSON. */
function scopeItems(body: string): string[] {
  return [
    ...new Set([...body.matchAll(/<li[^>]*>([^<]+)<\/li>/g)].map((m) => m[1]!)),
  ];
}

describe("consent — incremental authorization", () => {
  it("asks only for the scopes the user has not granted yet", async () => {
    const { u2App, env } = await getTestServer();
    await env.data.grants.create("tenantId", {
      user_id: "email|userId",
      clientID: "clientId",
      scope: ["read:articles"],
    });
    const { session, loginSession } = await setup(
      env,
      "openid profile read:articles write:articles",
    );

    const response = await u2App.request(
      `/consent?state=${encodeURIComponent(loginSession.id)}`,
      {
        method: "GET",
        headers: {
          "tenant-id": "tenantId",
          cookie: `tenantId-auth-token=${session.id}`,
        },
      },
      env,
    );

    expect(response.status).toBe(200);
    // Basic OIDC scopes are exempt and the granted scope is not asked again.
    expect(scopeItems(await response.text())).toEqual(["write:articles"]);
  });

  it("adds the newly approved scopes to the existing grant", async () => {
    const { u2App, env } = await getTestServer();
    const grant = await env.data.grants.create("tenantId", {
      user_id: "email|userId",
      clientID: "clientId",
      scope: ["read:articles"],
    });
    const { session, loginSession } = await setup(
      env,
      "openid read:articles write:articles",
    );

    const response = await u2App.request(
      `/consent?state=${encodeURIComponent(loginSession.id)}`,
      {
        method: "POST",
        headers: {
          "tenant-id": "tenantId",
          cookie: `tenantId-auth-token=${session.id}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "",
      },
      env,
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("/authorize/resume");

    const stored = await env.data.grants.get(
      "tenantId",
      "email|userId",
      "clientId",
    );
    expect(stored?.id).toBe(grant.id);
    expect(stored?.scope).toEqual(
      expect.arrayContaining(["read:articles", "write:articles"]),
    );
  });

  it("skips the screen when every requested scope is already granted", async () => {
    const { u2App, env } = await getTestServer();
    await env.data.grants.create("tenantId", {
      user_id: "email|userId",
      clientID: "clientId",
      scope: ["read:articles", "write:articles"],
    });
    const { session, loginSession } = await setup(env, "openid read:articles");

    const response = await u2App.request(
      `/consent?state=${encodeURIComponent(loginSession.id)}`,
      {
        method: "GET",
        headers: {
          "tenant-id": "tenantId",
          cookie: `tenantId-auth-token=${session.id}`,
        },
      },
      env,
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("/authorize/resume");
  });
});
