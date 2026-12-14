import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import { getTestServer } from "../../helpers/test-server";
import { createSessions } from "../../helpers/create-session";
import { u2Screen } from "../../helpers/u2-screen";
import { parseJWT } from "../../../src/utils/jwt";
import {
  AuthParams,
  LogTypes,
  AuthorizationResponseType,
  Strategy,
} from "@authhero/adapter-interfaces";
import { USERNAME_PASSWORD_PROVIDER } from "../../../src/constants";

type TestServer = Awaited<ReturnType<typeof getTestServer>>;
type TestEnv = TestServer["env"];

async function createUser(env: TestEnv, id: string, email: string) {
  await env.data.users.create("tenantId", {
    user_id: `${USERNAME_PASSWORD_PROVIDER}|${id}`,
    email,
    email_verified: true,
    provider: USERNAME_PASSWORD_PROVIDER,
    connection: Strategy.USERNAME_PASSWORD,
    is_social: false,
  });
}

async function grantImpersonation(env: TestEnv, userId: string) {
  await env.data.userPermissions.create("tenantId", userId, {
    user_id: userId,
    resource_server_identifier: "https://api.example.com/",
    permission_name: "users:impersonate",
  });
}

/**
 * Create a login session whose linked session belongs to `userId`, as it is
 * after the impersonate page hook interrupted the login.
 */
async function createLinkedLoginSession(
  env: TestEnv,
  userId: string,
  authParams: Partial<AuthParams> = {},
) {
  const loginSession = await env.data.loginSessions.create("tenantId", {
    expires_at: new Date(Date.now() + 1000 * 60 * 5).toISOString(),
    csrf_token: "csrfToken",
    authParams: {
      client_id: "clientId",
      scope: "openid",
      redirect_uri: "https://example.com/callback",
      ...authParams,
    },
  });

  const session = await env.data.sessions.create("tenantId", {
    id: `session-${loginSession.id}`,
    user_id: userId,
    login_session_id: loginSession.id,
    clients: ["clientId"],
    expires_at: new Date(Date.now() + 1000 * 60 * 60).toISOString(),
    device: {
      last_ip: "",
      initial_ip: "",
      last_user_agent: "",
      initial_user_agent: "",
      initial_asn: "",
      last_asn: "",
    },
  });

  await env.data.loginSessions.update("tenantId", loginSession.id, {
    session_id: session.id,
  });

  return loginSession;
}

/** Submit the u2 impersonate form (no-JS form post). */
function postImpersonate(
  { u2App, env }: TestServer,
  state: string,
  form: Record<string, string>,
) {
  return u2Screen(u2App, env, "impersonate").$post({
    query: { state },
    form,
  });
}

function addImpersonatePageHook(env: TestEnv, hookId: string) {
  // Page hooks are recognized by the postUserLoginHook function
  const originalHooksList = env.data.hooks.list;
  env.data.hooks.list = async (tenant_id: string, query?: any) => {
    const result = await originalHooksList(tenant_id, query);
    result.hooks.push({
      hook_id: hookId,
      enabled: true,
      trigger_id: "post-user-login",
      page_id: "impersonate",
      permission_required: "users:impersonate",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      synchronous: false,
    } as any);
    return result;
  };
}

describe("impersonation routes", () => {
  describe("impersonate page", () => {
    it("should complete silently without the impersonation page when an existing session is reused", async () => {
      const { oauthApp, env } = await getTestServer();
      const oauthClient = testClient(oauthApp, env);

      // Create user with impersonation permission
      await env.data.users.create("tenantId", {
        user_id: `${USERNAME_PASSWORD_PROVIDER}|user123`,
        email: "user@example.com",
        email_verified: true,
        provider: USERNAME_PASSWORD_PROVIDER,
        connection: Strategy.USERNAME_PASSWORD,
        is_social: false,
      });

      // Assign impersonation permission to the user
      await env.data.userPermissions.create(
        "tenantId",
        `${USERNAME_PASSWORD_PROVIDER}|user123`,
        {
          user_id: `${USERNAME_PASSWORD_PROVIDER}|user123`,
          resource_server_identifier: "https://api.example.com/",
          permission_name: "users:impersonate",
        },
      );

      // Mock the hooks.list method to return a page hook for impersonation
      // Page hooks are not stored in the database but recognized by the postUserLoginHook function
      const originalHooksList = env.data.hooks.list;
      env.data.hooks.list = async (tenant_id: string, query?: any) => {
        const result = await originalHooksList(tenant_id, query);
        // Add a page hook to the results
        result.hooks.push({
          hook_id: "hook_impersonate_001",
          enabled: true,
          trigger_id: "post-user-login",
          page_id: "impersonate",
          permission_required: "users:impersonate",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          synchronous: false,
          // This is neither a webhook nor form hook, but a page hook
        } as any);
        return result;
      };

      // Create an existing session (simulating a user who was already logged in)
      const { session: existingSession } = await createSessions(env.data);

      // Update the session to use our test user
      await env.data.sessions.update("tenantId", existingSession.id, {
        user_id: `${USERNAME_PASSWORD_PROVIDER}|user123`,
      });

      // Start a new authorization flow (with existing session cookie)
      const authorizeResponse = await oauthClient.authorize.$get(
        {
          query: {
            client_id: "clientId",
            redirect_uri: "https://example.com/callback",
            state: "auth-state",
            nonce: "nonce",
            scope: "openid email profile",
            response_type: AuthorizationResponseType.CODE,
          },
        },
        {
          headers: {
            cookie: `tenantId-auth-token=${existingSession.id}`,
          },
        },
      );

      expect(authorizeResponse.status).toBe(302);

      // SSO session reuse must NOT interrupt with the impersonation page —
      // page hooks only run on fresh interactive logins. The flow completes
      // silently and redirects back to the app with a code.
      const authorizeLocation = authorizeResponse.headers.get("location");
      expect(authorizeLocation).not.toContain("/u2/impersonate");

      const redirectUri = new URL(authorizeLocation!);
      expect(redirectUri.hostname).toBe("example.com");
      expect(redirectUri.pathname).toBe("/callback");
      expect(redirectUri.searchParams.get("code")).toBeTruthy();
      expect(redirectUri.searchParams.get("state")).toBe("auth-state");
    });

    it("returns 400 when no session is linked to the login session", async () => {
      const server = await getTestServer();
      const { u2App, env } = server;

      const loginSession = await env.data.loginSessions.create("tenantId", {
        expires_at: new Date(Date.now() + 1000 * 60 * 5).toISOString(),
        csrf_token: "csrfToken",
        authParams: {
          client_id: "clientId",
          username: "user@example.com",
          scope: "openid",
        },
      });

      const response = await u2App.request(
        `/screen/impersonate?state=${encodeURIComponent(loginSession.id)}`,
        { method: "GET", headers: { Accept: "application/json" } },
        env,
      );
      expect(response.status).toBe(400);

      const postResponse = await postImpersonate(server, loginSession.id, {
        continue: "true",
      });
      expect(postResponse.status).toBe(400);
    });

    it("denies access when the user lacks the impersonation permission", async () => {
      const server = await getTestServer();
      const { u2App, env } = server;
      const userId = `${USERNAME_PASSWORD_PROVIDER}|user123`;
      await createUser(env, "user123", "user@example.com");
      const loginSession = await createLinkedLoginSession(env, userId);

      const response = await u2App.request(
        `/screen/impersonate?state=${encodeURIComponent(loginSession.id)}`,
        { method: "GET", headers: { Accept: "application/json" } },
        env,
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.screen.title).toBe("Access Denied");
      expect(body.screen.components).toEqual([]);
    });

    it("denies the switch when the user lacks the impersonation permission", async () => {
      const server = await getTestServer();
      const { env } = server;
      const userId = `${USERNAME_PASSWORD_PROVIDER}|user123`;
      await createUser(env, "user123", "user@example.com");
      await createUser(env, "target123", "target@example.com");
      const loginSession = await createLinkedLoginSession(env, userId);

      const response = await postImpersonate(server, loginSession.id, {
        impersonate: "true",
        user_id: `${USERNAME_PASSWORD_PROVIDER}|target123`,
      });

      expect(response.status).toBe(403);
      const session = await env.data.sessions.get(
        "tenantId",
        loginSession.session_id ?? `session-${loginSession.id}`,
      );
      expect(session?.user_id).toBe(userId);
    });
  });

  describe("Social login with impersonation", () => {
    it("should trigger impersonation page after social login callback when user has permission", async () => {
      const { oauthApp, env } = await getTestServer();
      const oauthClient = testClient(oauthApp, env);

      // Create user with impersonation permission
      // Note: mock-strategy returns sub: "123" for any code that's not "foo@example.com"
      await env.data.users.create("tenantId", {
        user_id: "mock-strategy|123",
        email: "hello@example.com",
        email_verified: true,
        provider: "mock-strategy",
        connection: "mock-strategy",
        is_social: true,
      });

      // Assign impersonation permission to the user
      await env.data.userPermissions.create("tenantId", "mock-strategy|123", {
        user_id: "mock-strategy|123",
        resource_server_identifier: "https://api.example.com/",
        permission_name: "users:impersonate",
      });

      // Mock the hooks.list method to return a page hook for impersonation
      // Page hooks are not stored in the database but recognized by the postUserLoginHook function
      const originalHooksList = env.data.hooks.list;
      env.data.hooks.list = async (tenant_id: string, query?: any) => {
        const result = await originalHooksList(tenant_id, query);
        result.hooks.push({
          hook_id: "hook_impersonate_social",
          enabled: true,
          trigger_id: "post-user-login",
          page_id: "impersonate",
          permission_required: "users:impersonate",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          synchronous: false,
        } as any);
        return result;
      };

      // Create a connection for social login
      await env.data.connections.create("tenantId", {
        id: "google-connection",
        name: "mock-strategy",
        strategy: "mock-strategy",
        options: {
          client_id: "google-client-id",
          client_secret: "google-client-secret",
        },
      });

      // Create login session (simulating /authorize redirect to Google)
      const loginSession = await env.data.loginSessions.create("tenantId", {
        expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
        csrf_token: "csrfToken",
        authParams: {
          client_id: "clientId",
          redirect_uri: "https://example.com/callback",
          state: "auth-state",
          scope: "openid email profile",
          response_type: AuthorizationResponseType.CODE,
        },
      });

      // Create state code (simulating what connectionAuth creates)
      const state = await env.data.codes.create("tenantId", {
        code_id: "oauth2-state-123",
        code_type: "oauth2_state",
        login_id: loginSession.id,
        connection_id: "google-connection",
        code_verifier: "verifier",
        expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
      });

      // Simulate callback from Google (user returns with auth code)
      // The mock-strategy returns sub: "123" and email: "hello@example.com" for any code
      const callbackResponse = await oauthClient.callback.$get({
        query: {
          state: state.code_id,
          code: "test-auth-code",
        },
      });

      // Debug: log error if status is not what we expect
      if (callbackResponse.status !== 302) {
        const errorText = await callbackResponse.text();
        console.error(
          "Callback error (status " + callbackResponse.status + "):",
          errorText,
        );
        throw new Error(
          `Expected 302, got ${callbackResponse.status}: ${errorText}`,
        );
      }

      // The callback hops to /authorize/resume; the impersonation hook fires
      // during the resume step.
      expect(callbackResponse.status).toBe(302);
      expect(callbackResponse.headers.get("location")).toEqual(
        `/authorize/resume?state=${loginSession.id}`,
      );

      const resumeResponse = await oauthClient.authorize.resume.$get({
        query: { state: loginSession.id },
      });
      expect(resumeResponse.status).toBe(302);
      const resumeLocation = resumeResponse.headers.get("location");
      expect(resumeLocation).toContain("/u2/impersonate");
      expect(resumeLocation).toContain(`state=${loginSession.id}`);
    });

    it("should complete social login normally when user does not have impersonation permission", async () => {
      const { oauthApp, env } = await getTestServer();
      const oauthClient = testClient(oauthApp, env);

      // Create user WITHOUT impersonation permission
      // Note: mock-strategy returns sub: "123" for any code that's not "foo@example.com"
      await env.data.users.create("tenantId", {
        user_id: "mock-strategy|123",
        email: "hello@example.com",
        email_verified: true,
        provider: "mock-strategy",
        connection: "mock-strategy",
        is_social: true,
      });

      // Mock the hooks.list method to return a page hook for impersonation
      // Page hooks are not stored in the database but recognized by the postUserLoginHook function
      const originalHooksList = env.data.hooks.list;
      env.data.hooks.list = async (tenant_id: string, query?: any) => {
        const result = await originalHooksList(tenant_id, query);
        result.hooks.push({
          hook_id: "hook_impersonate_social_2",
          enabled: true,
          trigger_id: "post-user-login",
          page_id: "impersonate",
          permission_required: "users:impersonate",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          synchronous: false,
        } as any);
        return result;
      };

      // Create a connection for social login
      await env.data.connections.create("tenantId", {
        id: "google-connection-2",
        name: "mock-strategy",
        strategy: "mock-strategy",
        options: {
          client_id: "google-client-id",
          client_secret: "google-client-secret",
        },
      });

      // Create login session
      const loginSession = await env.data.loginSessions.create("tenantId", {
        expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
        csrf_token: "csrfToken",
        authParams: {
          client_id: "clientId",
          redirect_uri: "https://example.com/callback",
          state: "auth-state",
          scope: "openid email profile",
          response_type: AuthorizationResponseType.CODE,
        },
      });

      // Create state code
      const state = await env.data.codes.create("tenantId", {
        code_id: "oauth2-state-456",
        code_type: "oauth2_state",
        login_id: loginSession.id,
        connection_id: "google-connection-2",
        code_verifier: "verifier",
        expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
      });

      // Simulate callback from Google
      const callbackResponse = await oauthClient.callback.$get({
        query: {
          state: state.code_id,
          code: "test-auth-code-2",
        },
      });

      // Callback hops to /authorize/resume, which then redirects to the
      // client's redirect_uri with the authorization code.
      expect(callbackResponse.status).toBe(302);
      expect(callbackResponse.headers.get("location")).toEqual(
        `/authorize/resume?state=${loginSession.id}`,
      );

      const resumeResponse = await oauthClient.authorize.resume.$get({
        query: { state: loginSession.id },
      });
      expect(resumeResponse.status).toBe(302);
      const resumeLocation = resumeResponse.headers.get("location");
      expect(resumeLocation).toContain("https://example.com/callback");
      expect(resumeLocation).toContain("code=");
      expect(resumeLocation).toContain("state=auth-state");
      // Should NOT redirect to impersonation page
      expect(resumeLocation).not.toContain("/u2/impersonate");
    });

    it("should work with linked social accounts and check permissions on primary user", async () => {
      const { oauthApp, env } = await getTestServer();
      const oauthClient = testClient(oauthApp, env);

      // Create primary user with impersonation permission
      await env.data.users.create("tenantId", {
        user_id: `${USERNAME_PASSWORD_PROVIDER}|primary-user`,
        email: "admin@example.com",
        email_verified: true,
        provider: USERNAME_PASSWORD_PROVIDER,
        connection: Strategy.USERNAME_PASSWORD,
        is_social: false,
      });

      // Assign impersonation permission to PRIMARY user
      await env.data.userPermissions.create(
        "tenantId",
        `${USERNAME_PASSWORD_PROVIDER}|primary-user`,
        {
          user_id: `${USERNAME_PASSWORD_PROVIDER}|primary-user`,
          resource_server_identifier: "https://api.example.com/",
          permission_name: "users:impersonate",
        },
      );

      // Create linked Google account (using mock-strategy)
      // Note: mock-strategy returns sub: "foo" for code "foo@example.com"
      await env.data.users.create("tenantId", {
        user_id: "mock-strategy|foo",
        email: "foo@example.com",
        email_verified: true,
        provider: "mock-strategy",
        connection: "mock-strategy",
        is_social: true,
        linked_to: `${USERNAME_PASSWORD_PROVIDER}|primary-user`, // Linked to primary user
      });

      // Mock the hooks.list method to return a page hook for impersonation
      // Page hooks are not stored in the database but recognized by the postUserLoginHook function
      const originalHooksList = env.data.hooks.list;
      env.data.hooks.list = async (tenant_id: string, query?: any) => {
        const result = await originalHooksList(tenant_id, query);
        result.hooks.push({
          hook_id: "hook_impersonate_linked",
          enabled: true,
          trigger_id: "post-user-login",
          page_id: "impersonate",
          permission_required: "users:impersonate",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          synchronous: false,
        } as any);
        return result;
      };

      // Create a connection
      await env.data.connections.create("tenantId", {
        id: "google-connection-3",
        name: "mock-strategy",
        strategy: "mock-strategy",
        options: {
          client_id: "google-client-id",
          client_secret: "google-client-secret",
        },
      });

      // Create login session
      const loginSession = await env.data.loginSessions.create("tenantId", {
        expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
        csrf_token: "csrfToken",
        authParams: {
          client_id: "clientId",
          redirect_uri: "https://example.com/callback",
          state: "auth-state",
          scope: "openid email profile",
          response_type: AuthorizationResponseType.CODE,
        },
      });

      // Create state code
      const state = await env.data.codes.create("tenantId", {
        code_id: "oauth2-state-789",
        code_type: "oauth2_state",
        login_id: loginSession.id,
        connection_id: "google-connection-3",
        code_verifier: "verifier",
        expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
      });

      // Simulate callback from Google (authenticating with linked account)
      // Use "foo@example.com" as code to get sub: "foo" from mock-strategy
      const callbackResponse = await oauthClient.callback.$get({
        query: {
          state: state.code_id,
          code: "foo@example.com",
        },
      });

      // Callback hops to /authorize/resume; the impersonation check runs there.
      expect(callbackResponse.status).toBe(302);
      expect(callbackResponse.headers.get("location")).toEqual(
        `/authorize/resume?state=${loginSession.id}`,
      );

      const resumeResponse = await oauthClient.authorize.resume.$get({
        query: { state: loginSession.id },
      });
      expect(resumeResponse.status).toBe(302);
      const resumeLocation = resumeResponse.headers.get("location");
      expect(resumeLocation).toContain("/u2/impersonate");
      expect(resumeLocation).toContain(`state=${loginSession.id}`);
    });
  });

  describe("Impersonation token claims and logging", () => {
    async function setupSwitch(
      server: TestServer,
      suffix: string,
      authParams: Partial<AuthParams> = {},
    ) {
      const { env } = server;
      const adminId = `${USERNAME_PASSWORD_PROVIDER}|admin-${suffix}`;
      const targetId = `${USERNAME_PASSWORD_PROVIDER}|target-${suffix}`;
      await createUser(env, `admin-${suffix}`, `admin-${suffix}@example.com`);
      await createUser(env, `target-${suffix}`, `target-${suffix}@example.com`);
      await grantImpersonation(env, adminId);
      const loginSession = await createLinkedLoginSession(
        env,
        adminId,
        authParams,
      );
      return { adminId, targetId, state: loginSession.id };
    }

    it("should include act claim with impersonating user in access token according to RFC 8693", async () => {
      const server = await getTestServer();
      const { adminId, targetId, state } = await setupSwitch(server, "act", {
        scope: "openid profile email",
        audience: "https://api.example.com/",
        response_type: AuthorizationResponseType.TOKEN_ID_TOKEN,
      });

      const response = await postImpersonate(server, state, {
        impersonate: "true",
        user_id: targetId,
      });

      expect(response.status).toBe(302);
      const location = response.headers.get("location");
      expect(location).toBeTruthy();

      const redirectUrl = new URL(location!);
      const accessTokenValue = new URLSearchParams(
        redirectUrl.hash.substring(1),
      ).get("access_token");
      expect(accessTokenValue).toBeTruthy();

      const payload = parseJWT(accessTokenValue!)?.payload as any;
      expect(payload.sub).toBe(targetId);
      expect(payload.act).toEqual({ sub: adminId });
    });

    it("should log the impersonation with both users in the description", async () => {
      const server = await getTestServer();
      const { env } = server;
      const { targetId, state } = await setupSwitch(server, "log");

      const response = await postImpersonate(server, state, {
        impersonate: "true",
        user_id: targetId,
      });
      expect(response.status).toBe(302);

      const { logs } = await env.data.logs.list("tenantId", {
        page: 0,
        per_page: 100,
        include_totals: false,
      });

      const impersonationLog = logs.find(
        (log) => log.type === LogTypes.SUCCESS_IMPERSONATION,
      );

      expect(impersonationLog).toBeDefined();
      expect(impersonationLog?.user_id).toBe(targetId);
      expect(impersonationLog?.description).toContain("admin-log@example.com");
      expect(impersonationLog?.description).toContain("target-log@example.com");
    });

    it("should respect the original response_type from authorize request (authorization code flow)", async () => {
      const server = await getTestServer();
      const { targetId, state } = await setupSwitch(server, "code-flow", {
        scope: "openid profile email",
        response_type: AuthorizationResponseType.CODE,
        state: "original-state",
      });

      const response = await postImpersonate(server, state, {
        impersonate: "true",
        user_id: targetId,
      });

      expect(response.status).toBe(302);
      const redirectUrl = new URL(response.headers.get("location")!);

      // The original request used response_type=code, so impersonation
      // returns a code and no tokens in the fragment.
      expect(redirectUrl.searchParams.get("code")).toBeTruthy();
      expect(redirectUrl.searchParams.get("state")).toBe("original-state");
      expect(redirectUrl.hash).toBe("");
      expect(redirectUrl.searchParams.get("access_token")).toBeNull();
    });

    it("should respect the original response_type from authorize request (implicit flow)", async () => {
      const server = await getTestServer();
      const { adminId, targetId, state } = await setupSwitch(
        server,
        "implicit-flow",
        {
          scope: "openid profile email",
          response_type: AuthorizationResponseType.TOKEN_ID_TOKEN,
          state: "original-state-implicit",
          audience: "https://example.com",
        },
      );

      const response = await postImpersonate(server, state, {
        impersonate: "true",
        user_id: targetId,
      });

      expect(response.status).toBe(302);
      const redirectUrl = new URL(response.headers.get("location")!);

      expect(redirectUrl.hash).toContain("access_token");
      const fragmentParams = new URLSearchParams(redirectUrl.hash.substring(1));
      expect(fragmentParams.get("state")).toBe("original-state-implicit");
      expect(redirectUrl.searchParams.get("code")).toBeNull();

      const payload = parseJWT(fragmentParams.get("access_token")!)
        ?.payload as any;
      expect(payload.sub).toBe(targetId);
      expect(payload.act).toEqual({ sub: adminId });
    });
  });

  describe("Password login with impersonation", () => {
    it("should allow impersonation after password login", async () => {
      const server = await getTestServer({ mockEmail: true });
      const { u2App, oauthApp, env } = server;
      const oauthClient = testClient(oauthApp, env);

      const adminId = `${USERNAME_PASSWORD_PROVIDER}|admin-pwd`;
      const targetId = `${USERNAME_PASSWORD_PROVIDER}|target-pwd`;
      await createUser(env, "admin-pwd", "admin-pwd@example.com");
      const bcryptjs = (await import("bcryptjs")).default;
      await env.data.passwords.create("tenantId", {
        user_id: adminId,
        password: await bcryptjs.hash("adminpassword123", 10),
        algorithm: "bcrypt",
        is_current: true,
      });
      await grantImpersonation(env, adminId);
      await createUser(env, "target-pwd", "target-pwd@example.com");
      addImpersonatePageHook(env, "hook_impersonate_pwd");

      const authorizeResponse = await oauthClient.authorize.$get({
        query: {
          client_id: "clientId",
          redirect_uri: "https://example.com/callback",
          state: "auth-state",
          nonce: "nonce",
          scope: "openid email profile",
          response_type: AuthorizationResponseType.CODE,
        },
      });

      expect(authorizeResponse.status).toBe(302);
      const authorizeUrl = new URL(
        `https://example.com${authorizeResponse.headers.get("location")}`,
      );
      const state = authorizeUrl.searchParams.get("state")!;
      expect(state).toBeTruthy();

      const identifierResponse = await u2Screen(
        u2App,
        env,
        "login/identifier",
      ).$post({
        query: { state },
        form: { username: "admin-pwd@example.com" },
      });
      // Without a Referer the no-JS post renders the next screen in place.
      expect(identifierResponse.status).toBe(200);

      const passwordResponse = await u2Screen(
        u2App,
        env,
        "enter-password",
      ).$post({
        query: { state },
        form: { password: "adminpassword123" },
      });
      expect(passwordResponse.status).toBe(302);

      // After entering the password, the post-login page hook redirects
      // straight to the impersonation page.
      const passwordLocation = passwordResponse.headers.get("location");
      expect(passwordLocation).toContain("/u2/impersonate");
      const impersonateState = new URL(
        `https://example.com${passwordLocation}`,
      ).searchParams.get("state")!;
      expect(impersonateState).toBeTruthy();

      const screenResponse = await u2App.request(
        `/screen/impersonate?state=${encodeURIComponent(impersonateState)}`,
        { method: "GET", headers: { Accept: "application/json" } },
        env,
      );
      expect(screenResponse.status).toBe(200);
      expect(JSON.stringify(await screenResponse.json())).toContain(
        "admin-pwd@example.com",
      );

      const switchResponse = await postImpersonate(server, impersonateState, {
        impersonate: "true",
        user_id: targetId,
      });

      expect(switchResponse.status).toBe(302);
      const finalRedirectUrl = new URL(switchResponse.headers.get("location")!);
      expect(finalRedirectUrl.searchParams.get("code")).toBeTruthy();
    });
  });
});
