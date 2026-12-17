import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthorizationResponseType } from "@authhero/adapter-interfaces";
import { MockGoogle } from "../helpers/mock-google";
import { TestServer, getTestServer } from "../helpers/test-server";

/**
 * The redirect_uri a connection hands to its IdP: `options.callback_url`, or
 * `/login/callback` on the tenant's own host, wherever the login started.
 * The callback redeems the code with the URL the login was started with.
 */

const TENANT = "tenantId";
const CUSTOM_DOMAIN = "login.acme.example";
const SHARED_HOST = "localhost:3000";

describe("connection callback URL", () => {
  let google: MockGoogle;

  beforeEach(() => {
    google = new MockGoogle().install();
    google.claims = {
      sub: "2001",
      email: "anna@acme.example",
      email_verified: true,
      hd: "acme.example",
    };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function setup(
    options: { callback_url?: string; customDomain?: boolean } = {},
  ) {
    const server = await getTestServer();
    await server.env.data.connections.create(TENANT, {
      id: "con_google",
      name: "acme",
      strategy: "google-apps",
      options: {
        client_id: "google-client",
        client_secret: "google-secret",
        domain: "acme.example",
        ...(options.callback_url ? { callback_url: options.callback_url } : {}),
      },
    });
    if (options.customDomain) {
      await server.env.data.customDomains.create(TENANT, {
        custom_domain_id: "cd-acme",
        domain: CUSTOM_DOMAIN,
        type: "auth0_managed_certs",
      });
      await server.env.data.customDomains.update(TENANT, "cd-acme", {
        status: "ready",
      });
    }
    return server;
  }

  async function authorize(
    server: TestServer,
    params: Record<string, string>,
  ): Promise<URL> {
    const query = new URLSearchParams({
      client_id: "clientId",
      redirect_uri: "https://example.com/callback",
      response_type: AuthorizationResponseType.CODE,
      ...params,
    });
    const response = await server.oauthApp.request(
      `http://${SHARED_HOST}/authorize?${query}`,
      { headers: { host: SHARED_HOST } },
      server.env,
    );
    expect(response.status, await response.clone().text()).toBe(302);
    return new URL(
      response.headers.get("location") ?? "",
      `http://${SHARED_HOST}`,
    );
  }

  /**
   * A direct `/authorize?connection=` on the shared host; returns Google's
   * consent URL. Its login session has no authorization_url.
   */
  async function startLogin(server: TestServer): Promise<URL> {
    return authorize(server, { state: "client-state", connection: "acme" });
  }

  /**
   * A universal login on the shared host where the user then picks the
   * connection (like the login page's buttons): its login session keeps the
   * authorization_url, so /authorize/resume can hop back. Returns Google's
   * consent URL.
   */
  async function startUniversalLogin(server: TestServer): Promise<URL> {
    const loginPage = await authorize(server, { state: "client-state" });
    const loginState = loginPage.searchParams.get("state") ?? "";
    expect(loginState).not.toBe("");
    const loginSession = await server.env.data.loginSessions.get(
      TENANT,
      loginState,
    );
    expect(loginSession?.authorization_url).toContain(SHARED_HOST);
    return authorize(server, { state: loginState, connection: "acme" });
  }

  async function callback(server: TestServer, host: string, state: string) {
    return server.oauthApp.request(
      `http://${host}/login/callback?${new URLSearchParams({ state, code: "code" })}`,
      { headers: { host } },
      server.env,
    );
  }

  function exchangedRedirectUri() {
    return google.tokenRequests.at(-1)?.get("redirect_uri");
  }

  it("stays on the shared host when the tenant has no host of its own", async () => {
    const server = await setup();
    const consent = await startLogin(server);
    const redirectUri = consent.searchParams.get("redirect_uri");
    expect(redirectUri).toBe(`http://${SHARED_HOST}/login/callback`);

    const state = consent.searchParams.get("state") ?? "";
    const response = await callback(server, SHARED_HOST, state);
    expect(response.status, await response.clone().text()).toBe(302);
    expect(exchangedRedirectUri()).toBe(redirectUri);
  });

  it("uses the tenant's custom domain when a universal login starts on the shared host", async () => {
    const server = await setup({ customDomain: true });
    const consent = await startUniversalLogin(server);
    const redirectUri = consent.searchParams.get("redirect_uri");
    expect(redirectUri).toBe(`https://${CUSTOM_DOMAIN}/login/callback`);

    const state = consent.searchParams.get("state") ?? "";
    const stored = await server.env.data.codes.get(
      TENANT,
      state,
      "oauth2_state",
    );
    expect(stored?.redirect_uri).toBe(redirectUri);

    // The IdP sends the browser to the custom domain; the code is redeemed
    // there with the same redirect_uri.
    const response = await callback(server, CUSTOM_DOMAIN, state);
    expect(response.status, await response.clone().text()).toBe(302);
    expect(exchangedRedirectUri()).toBe(redirectUri);
  });

  it("keeps a direct /authorize?connection= login on the host it started on", async () => {
    // Nothing would hop the browser back to the shared host after the
    // callback, and the session cookie is written on the callback's host: a
    // later prompt=none on the shared host has to find it.
    const server = await setup({ customDomain: true });
    const consent = await startLogin(server);
    const redirectUri = consent.searchParams.get("redirect_uri");
    expect(redirectUri).toBe(`http://${SHARED_HOST}/login/callback`);

    const state = consent.searchParams.get("state") ?? "";
    const response = await callback(server, SHARED_HOST, state);
    expect(response.status, await response.clone().text()).toBe(302);
    expect(exchangedRedirectUri()).toBe(redirectUri);
  });

  it("hops back from the tenant's custom domain to the shared host a login started on", async () => {
    const server = await setup({ customDomain: true });
    const loginSession = await server.env.data.loginSessions.create(TENANT, {
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      csrf_token: "csrf",
      authorization_url: `http://${SHARED_HOST}/authorize?client_id=clientId`,
      authParams: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
      },
    });

    const response = await server.oauthApp.request(
      `https://${CUSTOM_DOMAIN}/authorize/resume?state=${loginSession.id}`,
      { headers: { host: CUSTOM_DOMAIN } },
      server.env,
    );
    expect(response.status, await response.clone().text()).toBe(302);
    const back = new URL(response.headers.get("location") ?? "");
    expect(back.host).toBe(SHARED_HOST);
    expect(back.pathname).toBe("/authorize/resume");
  });

  it("hops back over https when the deployment is https", async () => {
    // The login was stored as http: (a TLS-terminating proxy that dropped the
    // scheme); the hop carries the login session's state, so it is upgraded.
    const server = await setup({ customDomain: true });
    server.env.ISSUER = `https://${SHARED_HOST}/`;
    const loginSession = await server.env.data.loginSessions.create(TENANT, {
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      csrf_token: "csrf",
      authorization_url: `http://${SHARED_HOST}/authorize?client_id=clientId`,
      authParams: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
      },
    });

    const response = await server.oauthApp.request(
      `https://${CUSTOM_DOMAIN}/authorize/resume?state=${loginSession.id}`,
      { headers: { host: CUSTOM_DOMAIN } },
      server.env,
    );
    expect(response.status, await response.clone().text()).toBe(302);
    const back = new URL(response.headers.get("location") ?? "");
    expect(back.protocol).toBe("https:");
    expect(back.host).toBe(SHARED_HOST);
    expect(back.pathname).toBe("/authorize/resume");
  });

  it("hops a callback on the custom domain back over https", async () => {
    // A Universal Login on the shared host, stored as http: (a
    // TLS-terminating proxy that dropped the scheme): the callback lands on
    // the custom domain and sends the browser back with the authenticated
    // login session's state, so only over https.
    const server = await setup({ customDomain: true });
    const consent = await startUniversalLogin(server);
    expect(consent.searchParams.get("redirect_uri")).toBe(
      `https://${CUSTOM_DOMAIN}/login/callback`,
    );
    server.env.ISSUER = `https://${SHARED_HOST}/`;

    const state = consent.searchParams.get("state") ?? "";
    const response = await callback(server, CUSTOM_DOMAIN, state);
    expect(response.status, await response.clone().text()).toBe(302);
    const back = new URL(response.headers.get("location") ?? "");
    expect(back.protocol).toBe("https:");
    expect(back.host).toBe(SHARED_HOST);
    expect(back.pathname).toBe("/authorize/resume");
  });

  it("doesn't hop to a host outside the deployment", async () => {
    const server = await setup({ customDomain: true });
    const loginSession = await server.env.data.loginSessions.create(TENANT, {
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      csrf_token: "csrf",
      authorization_url: "https://evil.example/authorize?client_id=clientId",
      authParams: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
      },
    });

    const response = await server.oauthApp.request(
      `https://${CUSTOM_DOMAIN}/authorize/resume?state=${loginSession.id}`,
      { headers: { host: CUSTOM_DOMAIN } },
      server.env,
    );
    expect(response.headers.get("location") ?? "").not.toContain(
      "evil.example",
    );
  });

  it("keeps an explicit callback_url", async () => {
    const pinned = "https://auth.example.org/login/callback";
    const server = await setup({ callback_url: pinned, customDomain: true });
    const consent = await startLogin(server);
    expect(consent.searchParams.get("redirect_uri")).toBe(pinned);

    const state = consent.searchParams.get("state") ?? "";
    await callback(server, SHARED_HOST, state);
    expect(exchangedRedirectUri()).toBe(pinned);
  });

  it("still completes logins started before the redirect_uri was stored", async () => {
    const server = await setup({ customDomain: true });
    const consent = await startLogin(server);
    const state = consent.searchParams.get("state") ?? "";

    // A state row written by the previous version: no redirect_uri, and the
    // login ran on the shared host.
    const row = await server.env.data.codes.get(TENANT, state, "oauth2_state");
    expect(row).toBeTruthy();
    await server.env.data.codes.remove(TENANT, state);
    await server.env.data.codes.create(TENANT, {
      code_id: state,
      code_type: "oauth2_state",
      login_id: row!.login_id,
      connection_id: row!.connection_id,
      code_verifier: row!.code_verifier,
      expires_at: row!.expires_at,
    });

    const response = await callback(server, SHARED_HOST, state);
    expect(response.status, await response.clone().text()).toBe(302);
    expect(exchangedRedirectUri()).toBe(`http://${SHARED_HOST}/login/callback`);
  });
});
