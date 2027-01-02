import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { getTestServer } from "../../helpers/test-server";
import { createSessions } from "../../helpers/create-session";
import {
  getAdminToken,
  getCertificate,
  pemToBuffer,
} from "../../helpers/token";
import { signJWT, parseJWT } from "../../../src/utils/jwt";

const BACKCHANNEL_LOGOUT_EVENT =
  "http://schemas.openid.net/event/backchannel-logout";

async function signIdToken(sid: string) {
  const cert = await getCertificate();
  return signJWT(
    "RS256",
    pemToBuffer(cert.pkcs7!),
    {
      aud: "clientId",
      sub: "email|userId",
      iss: "http://localhost:3000/",
      sid,
    },
    {
      includeIssuedTimestamp: true,
      expiresInSeconds: 3600,
      headers: { kid: cert.kid },
    },
  );
}

type Env = Awaited<ReturnType<typeof getTestServer>>["env"];

describe("backchannel logout", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function deliveredLogoutToken(callIndex = 0) {
    const [url, init] = fetchMock.mock.calls[callIndex] ?? [];
    expect(init?.method).toBe("POST");
    expect(init?.headers?.["content-type"]).toBe(
      "application/x-www-form-urlencoded",
    );
    const logout_token = new URLSearchParams(String(init?.body)).get(
      "logout_token",
    );
    expect(logout_token).toBeTruthy();
    const parsed = parseJWT(logout_token!);
    expect(parsed).not.toBeNull();
    return { url: String(url), ...parsed! };
  }

  it("POSTs a signed logout token to the client's registered URL on /oidc/logout", async () => {
    const { oauthApp, env } = await getTestServer();
    const { session } = await createSessions(env.data);

    // Freeze Date only (setTimeout stays real — the delivery helper uses it
    // for its abort timer) so iat/exp are minted from the same instant and
    // the two-minute lifetime can be asserted exactly.
    vi.useFakeTimers({ toFake: ["Date"] });

    await env.data.clients.update("tenantId", "clientId", {
      oidc_logout: {
        backchannel_logout_urls: ["https://rp.example.com/backchannel"],
      },
    });

    const idToken = await signIdToken(session.id);
    const response = await oauthApp.request(
      `/oidc/logout?id_token_hint=${encodeURIComponent(idToken)}`,
      {
        method: "GET",
        headers: {
          host: "auth.example.com",
          cookie: `tenantId-auth-token=${session.id}`,
        },
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const { url, header, payload } = deliveredLogoutToken();
    expect(url).toBe("https://rp.example.com/backchannel");

    expect(header.typ).toBe("logout+jwt");
    expect(header.alg).toBe("RS256");
    expect(header.kid).toBeTypeOf("string");

    expect(payload.iss).toBe("http://localhost:3000/");
    expect(payload.aud).toBe("clientId");
    expect(payload.sub).toBe("email|userId");
    expect(payload.sid).toBe(session.id);
    expect(payload.jti).toBeTypeOf("string");
    expect(payload.events).toEqual({ [BACKCHANNEL_LOGOUT_EVENT]: {} });
    // OIDC Back-Channel Logout 1.0 §2.4 — a logout token MUST NOT contain
    // a nonce, so it can never be replayed as an ID token.
    expect(payload).not.toHaveProperty("nonce");
    expect(payload.iat).toBeTypeOf("number");
    expect(payload.exp).toBeTypeOf("number");
    // §2.4-adjacent hardening: keep the replay window short.
    expect(payload.exp).toBe(Number(payload.iat) + 120);
  });

  it("revokes the session and notifies on /oidc/logout with sid but no cookie", async () => {
    const { oauthApp, env } = await getTestServer();
    const { session } = await createSessions(env.data);

    await env.data.clients.update("tenantId", "clientId", {
      oidc_logout: {
        backchannel_logout_urls: ["https://rp.example.com/backchannel"],
      },
    });

    const idToken = await signIdToken(session.id);
    const response = await oauthApp.request(
      `/oidc/logout?id_token_hint=${encodeURIComponent(idToken)}`,
      {
        method: "GET",
        headers: { host: "auth.example.com" },
      },
      env,
    );

    expect(response.status).toBe(200);

    const sessionAfter = await env.data.sessions.get("tenantId", session.id);
    expect(sessionAfter?.revoked_at).toBeTypeOf("string");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { payload } = deliveredLogoutToken();
    expect(payload.sid).toBe(session.id);
  });

  it("does not call out when the client has no backchannel_logout_urls", async () => {
    const { oauthApp, env } = await getTestServer();
    const { session } = await createSessions(env.data);

    const idToken = await signIdToken(session.id);
    const response = await oauthApp.request(
      `/oidc/logout?id_token_hint=${encodeURIComponent(idToken)}`,
      {
        method: "GET",
        headers: {
          host: "auth.example.com",
          cookie: `tenantId-auth-token=${session.id}`,
        },
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("notifies on /v2/logout", async () => {
    const { oauthApp, env } = await getTestServer();
    const { session } = await createSessions(env.data);

    await env.data.clients.update("tenantId", "clientId", {
      oidc_logout: {
        backchannel_logout_urls: ["https://rp.example.com/backchannel"],
      },
    });

    const response = await oauthApp.request(
      `/v2/logout?client_id=clientId&returnTo=${encodeURIComponent("https://example.com/callback")}`,
      {
        method: "GET",
        headers: {
          host: "auth.example.com",
          cookie: `tenantId-auth-token=${session.id}`,
        },
      },
      env,
    );

    expect(response.status).toBe(302);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { payload } = deliveredLogoutToken();
    expect(payload.sid).toBe(session.id);
  });

  it("notifies when a session is revoked via the management API", async () => {
    const { managementApp, env } = await getTestServer();
    const { session } = await createSessions(env.data);

    await env.data.clients.update("tenantId", "clientId", {
      oidc_logout: {
        backchannel_logout_urls: ["https://rp.example.com/backchannel"],
      },
    });

    const token = await getAdminToken();
    const response = await managementApp.request(
      `/sessions/${session.id}/revoke`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": "tenantId",
        },
      },
      env,
    );

    expect(response.status).toBe(202);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { payload } = deliveredLogoutToken();
    expect(payload.sid).toBe(session.id);
    expect(payload.aud).toBe("clientId");
  });

  it("notifies when a session is deleted via the management API", async () => {
    const { managementApp, env } = await getTestServer();
    const { session } = await createSessions(env.data);

    await env.data.clients.update("tenantId", "clientId", {
      oidc_logout: {
        backchannel_logout_urls: ["https://rp.example.com/backchannel"],
      },
    });

    const token = await getAdminToken();
    const response = await managementApp.request(
      `/sessions/${session.id}`,
      {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": "tenantId",
        },
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { payload } = deliveredLogoutToken();
    expect(payload.sid).toBe(session.id);
  });

  it("sends one token per participating client, addressed to that client", async () => {
    const { oauthApp, env } = await getTestServer();
    const { loginSession } = await createSessions(env.data);

    await env.data.clients.update("tenantId", "clientId", {
      oidc_logout: {
        backchannel_logout_urls: ["https://rp.example.com/backchannel"],
      },
    });
    await env.data.clients.create("tenantId", {
      client_id: "otherClientId",
      name: "Other client",
      oidc_logout: {
        backchannel_logout_urls: ["https://other-rp.example.com/backchannel"],
      },
    });

    const session = await env.data.sessions.create("tenantId", {
      id: "multiClientSession",
      login_session_id: loginSession.id,
      user_id: "email|userId",
      clients: ["clientId", "otherClientId"],
      expires_at: new Date(Date.now() + 1000).toISOString(),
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

    const idToken = await signIdToken(session.id);
    const response = await oauthApp.request(
      `/oidc/logout?id_token_hint=${encodeURIComponent(idToken)}`,
      {
        method: "GET",
        headers: {
          host: "auth.example.com",
          cookie: `tenantId-auth-token=${session.id}`,
        },
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const deliveries = [deliveredLogoutToken(0), deliveredLogoutToken(1)];
    const byAud = new Map(deliveries.map((d) => [d.payload.aud, d.url]));
    expect(byAud.get("clientId")).toBe("https://rp.example.com/backchannel");
    expect(byAud.get("otherClientId")).toBe(
      "https://other-rp.example.com/backchannel",
    );
  });

  async function logoutWithPrivateTarget(allowPrivate: boolean) {
    const { oauthApp, env } = await getTestServer();
    if (allowPrivate) {
      // Local-dev override, used by the conformance setup whose suite lives
      // on localhost.emobix.co.uk.
      env.ALLOW_PRIVATE_OUTBOUND_FETCH = true;
    }
    const { session } = await createSessions(env.data);

    await env.data.clients.update("tenantId", "clientId", {
      oidc_logout: {
        backchannel_logout_urls: ["https://localhost:8443/backchannel"],
      },
    });

    const idToken = await signIdToken(session.id);
    const response = await oauthApp.request(
      `/oidc/logout?id_token_hint=${encodeURIComponent(idToken)}`,
      {
        method: "GET",
        headers: {
          host: "auth.example.com",
          cookie: `tenantId-auth-token=${session.id}`,
        },
      },
      env,
    );
    expect(response.status).toBe(200);
  }

  it("refuses to deliver to private targets by default", async () => {
    await logoutWithPrivateTarget(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("delivers to private targets when ALLOW_PRIVATE_OUTBOUND_FETCH is set", async () => {
    await logoutWithPrivateTarget(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  async function registerBackchannel(env: Env, clientId = "clientId") {
    await env.data.clients.update("tenantId", clientId, {
      oidc_logout: {
        backchannel_logout_urls: ["https://rp.example.com/backchannel"],
      },
    });
  }

  describe("/v2/logout without returnTo", () => {
    async function logout(
      server: Awaited<ReturnType<typeof getTestServer>>,
      headers: Record<string, string> = {},
    ) {
      return server.oauthApp.request(
        "/v2/logout?client_id=clientId",
        {
          method: "GET",
          headers: {
            host: "auth.example.com",
            cookie: "tenantId-auth-token=sessionId",
            ...headers,
          },
        },
        server.env,
      );
    }

    async function expectSessionEnded(env: Env) {
      const session = await env.data.sessions.get("tenantId", "sessionId");
      expect(session?.revoked_at).toBeTypeOf("string");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(deliveredLogoutToken().payload).toMatchObject({
        aud: "clientId",
        sid: "sessionId",
      });
    }

    it("ends the session and redirects to the client's first allowed logout URL", async () => {
      const server = await getTestServer();
      await createSessions(server.env.data);
      await registerBackchannel(server.env);

      const response = await logout(server);

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(
        "https://example.com/callback",
      );
      await expectSessionEnded(server.env);
    });

    it("ignores a Referer that isn't an allowed logout URL", async () => {
      const server = await getTestServer();
      await createSessions(server.env.data);
      await registerBackchannel(server.env);

      const response = await logout(server, {
        referer: "https://evil.example.com/",
      });

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(
        "https://example.com/callback",
      );
      await expectSessionEnded(server.env);
    });

    it("ends the session and answers OK when there is no URL to return to", async () => {
      const server = await getTestServer();
      await createSessions(server.env.data);
      await registerBackchannel(server.env);
      // A wildcard pattern is not a URL that can be redirected to.
      await server.env.data.clients.update("tenantId", "clientId", {
        allowed_logout_urls: ["https://*.example.com/logout"],
      });

      const response = await logout(server);

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("OK");
      expect(response.headers.getSetCookie().join("\n")).toContain(
        "tenantId-auth-token=",
      );
      await expectSessionEnded(server.env);
    });

    it("still refuses an explicit returnTo that isn't allowed, without logging out", async () => {
      const server = await getTestServer();
      await createSessions(server.env.data);
      await registerBackchannel(server.env);

      const response = await server.oauthApp.request(
        `/v2/logout?client_id=clientId&returnTo=${encodeURIComponent("https://evil.example.com/")}`,
        {
          method: "GET",
          headers: {
            host: "auth.example.com",
            cookie: "tenantId-auth-token=sessionId",
          },
        },
        server.env,
      );

      expect(response.status).toBe(400);
      const session = await server.env.data.sessions.get(
        "tenantId",
        "sessionId",
      );
      expect(session?.revoked_at).toBeFalsy();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("notifies a client that joined the session through silent authentication", async () => {
    const server = await getTestServer();
    const { env, oauthApp } = server;
    await createSessions(env.data);
    await env.data.clients.create("tenantId", {
      client_id: "silentClient",
      name: "Silent client",
      is_first_party: true,
      callbacks: ["https://silent.example.com/callback"],
      web_origins: ["https://silent.example.com"],
      allowed_logout_urls: ["https://silent.example.com/"],
    });
    await registerBackchannel(env, "silentClient");

    const params = new URLSearchParams({
      client_id: "silentClient",
      redirect_uri: "https://silent.example.com/callback",
      response_type: "code",
      response_mode: "query",
      scope: "openid",
      state: "state",
      prompt: "none",
    });
    const silent = await oauthApp.request(
      `/authorize?${params}`,
      { headers: { cookie: "tenantId-auth-token=sessionId" } },
      env,
    );
    expect(silent.status).toBe(302);
    expect(
      new URL(silent.headers.get("location") ?? "").searchParams.get("code"),
    ).toBeTruthy();

    const session = await env.data.sessions.get("tenantId", "sessionId");
    expect(session?.clients).toEqual(["clientId", "silentClient"]);

    const response = await oauthApp.request(
      `/v2/logout?client_id=silentClient&returnTo=${encodeURIComponent("https://silent.example.com/")}`,
      { headers: { cookie: "tenantId-auth-token=sessionId" } },
      env,
    );
    expect(response.status).toBe(302);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(deliveredLogoutToken().payload).toMatchObject({
      aud: "silentClient",
      sid: "sessionId",
      sub: "email|userId",
    });
  });

  describe("sessions ended with the user", () => {
    async function managementRequest(
      server: Awaited<ReturnType<typeof getTestServer>>,
      method: string,
      body?: unknown,
    ) {
      const token = await getAdminToken();
      return server.managementApp.request(
        `/users/${encodeURIComponent("email|userId")}`,
        {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "tenant-id": "tenantId",
            ...(body ? { "content-type": "application/json" } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
        server.env,
      );
    }

    it("notifies when the user is blocked", async () => {
      const server = await getTestServer();
      await createSessions(server.env.data);
      await registerBackchannel(server.env);

      const response = await managementRequest(server, "PATCH", {
        blocked: true,
      });

      expect(response.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(deliveredLogoutToken().payload).toMatchObject({
        aud: "clientId",
        sid: "sessionId",
        sub: "email|userId",
      });
    });

    it("ends only the user's sessions when the adapter ignores the session query", async () => {
      const server = await getTestServer();
      const { loginSession } = await createSessions(server.env.data);
      await registerBackchannel(server.env);
      await server.env.data.users.create("tenantId", {
        user_id: "email|otherUser",
        email: "other@example.com",
        email_verified: true,
        connection: "email",
        provider: "email",
        is_social: false,
      });
      await server.env.data.sessions.create("tenantId", {
        id: "otherUserSession",
        login_session_id: loginSession.id,
        user_id: "email|otherUser",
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
      // Like the DynamoDB adapter: `q` is not applied.
      const list = server.env.data.sessions.list.bind(server.env.data.sessions);
      server.env.data.sessions.list = (tenantId, params) =>
        list(tenantId, { ...params, q: undefined });

      const response = await managementRequest(server, "DELETE");

      expect(response.status).toBe(204);
      const other = await server.env.data.sessions.get(
        "tenantId",
        "otherUserSession",
      );
      expect(other?.revoked_at).toBeFalsy();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(deliveredLogoutToken().payload).toMatchObject({
        sid: "sessionId",
        sub: "email|userId",
      });
    });

    it("ends the sessions and notifies when the user is deleted via the management API", async () => {
      const server = await getTestServer();
      await createSessions(server.env.data);
      await registerBackchannel(server.env);

      const response = await managementRequest(server, "DELETE");

      expect(response.status).toBe(204);
      expect(await server.env.data.users.get("tenantId", "email|userId")).toBe(
        null,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(deliveredLogoutToken().payload).toMatchObject({
        aud: "clientId",
        sid: "sessionId",
        sub: "email|userId",
      });
    });

    it.each([
      ["kysely", "before"],
      ["drizzle", "before"],
      ["kysely", "during"],
      ["drizzle", "during"],
    ] as const)(
      "ends the sessions of identities linked to the deleted user (%s, linked %s the deletion)",
      async (adapter, linked) => {
        const server = await getTestServer({ adapter });
        const { loginSession } = await createSessions(server.env.data);
        await registerBackchannel(server.env);
        await server.env.data.users.create("tenantId", {
          user_id: "email|linkedIdentity",
          email: "linked@example.com",
          email_verified: true,
          connection: "email",
          provider: "email",
          is_social: false,
          ...(linked === "before" && { linked_to: "email|userId" }),
        });
        if (linked === "during") {
          // Another request links it after the sessions were ended.
          const { data } = server.env;
          const transaction = data.transaction;
          data.transaction = async (fn, options) => {
            data.transaction = transaction;
            await data.users.update("tenantId", "email|linkedIdentity", {
              linked_to: "email|userId",
            });
            return transaction(fn, options);
          };
        }
        // A session the identity still holds from before it was linked.
        await server.env.data.sessions.create("tenantId", {
          id: "linkedIdentitySession",
          login_session_id: loginSession.id,
          user_id: "email|linkedIdentity",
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

        const response = await managementRequest(server, "DELETE");

        expect(response.status).toBe(204);
        const linkedSession = await server.env.data.sessions.get(
          "tenantId",
          "linkedIdentitySession",
        );
        expect(linkedSession).toBeNull();
        const sids = fetchMock.mock.calls.map(
          (_, index) => deliveredLogoutToken(index).payload.sid,
        );
        expect(sids.sort()).toEqual(["linkedIdentitySession", "sessionId"]);
      },
    );

    it("does not end the sessions when a pre-deletion hook cancels the deletion", async () => {
      const server = await getTestServer({
        hooks: {
          onExecutePreUserDeletion: async (_event, api) => api.cancel(),
        },
      });
      await createSessions(server.env.data);
      await registerBackchannel(server.env);

      const response = await managementRequest(server, "DELETE");

      expect(response.status).toBe(400);
      const session = await server.env.data.sessions.get(
        "tenantId",
        "sessionId",
      );
      expect(session?.revoked_at).toBeFalsy();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("notifies when the user deletes their own account", async () => {
      const server = await getTestServer();
      const { loginSession } = await createSessions(server.env.data);
      await registerBackchannel(server.env);

      const response = await server.u2App.request(
        `/screen/account-delete?state=${encodeURIComponent(loginSession.id)}`,
        {
          method: "POST",
          headers: {
            "tenant-id": "tenantId",
            cookie: "tenantId-auth-token=sessionId",
            "content-type": "application/json",
          },
          body: JSON.stringify({ data: { confirmation: "DELETE" } }),
        },
        server.env,
      );

      // The screen sends the browser on; what matters here is the logout.
      expect(response.status).toBe(302);
      expect(await server.env.data.users.get("tenantId", "email|userId")).toBe(
        null,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(deliveredLogoutToken().payload).toMatchObject({
        aud: "clientId",
        sid: "sessionId",
        sub: "email|userId",
      });
    });

    it.each(["kysely", "drizzle"] as const)(
      "deletes the linked identity the current session belongs to with the account (%s)",
      async (adapter) => {
        const server = await getTestServer({ adapter });
        const { loginSession } = await createSessions(server.env.data);
        // The login session is the user's own, so it is deleted as well.
        await server.env.data.loginSessions.update(
          "tenantId",
          loginSession.id,
          {
            user_id: "email|userId",
            authParams: {
              ...loginSession.authParams,
              redirect_uri: "https://app.example.com/",
            },
          },
        );
        await registerBackchannel(server.env);
        // A post-login action linked the identity this session was created for
        // to the account after the session existed.
        await server.env.data.users.create("tenantId", {
          user_id: "email|secondary",
          email: "secondary@example.com",
          email_verified: true,
          connection: "email",
          provider: "email",
          is_social: false,
          linked_to: "email|userId",
        });
        await server.env.data.sessions.create("tenantId", {
          id: "secondarySession",
          login_session_id: loginSession.id,
          user_id: "email|secondary",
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

        const response = await server.u2App.request(
          `/screen/account-delete?state=${encodeURIComponent(loginSession.id)}`,
          {
            method: "POST",
            headers: {
              "tenant-id": "tenantId",
              cookie: "tenantId-auth-token=secondarySession",
              "content-type": "application/json",
            },
            body: JSON.stringify({ data: { confirmation: "DELETE" } }),
          },
          server.env,
        );

        expect(response.status).toBe(200);
        expect(
          await server.env.data.users.get("tenantId", "email|userId"),
        ).toBe(null);
        expect(await response.json()).toEqual({
          redirect: "https://app.example.com/",
        });
        expect(
          await server.env.data.loginSessions.get("tenantId", loginSession.id),
        ).toBeNull();
        expect(
          await server.env.data.users.get("tenantId", "email|secondary"),
        ).toBeNull();
        expect(
          await server.env.data.sessions.get("tenantId", "secondarySession"),
        ).toBeNull();
        const sids = fetchMock.mock.calls.map(
          (_, index) => deliveredLogoutToken(index).payload.sid,
        );
        expect(sids).toContain("secondarySession");
      },
    );
  });
});
