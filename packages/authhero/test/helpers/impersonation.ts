import {
  AuthParams,
  AuthorizationResponseType,
  CodeChallengeMethod,
  LoginSessionState,
  Session,
  Strategy,
} from "@authhero/adapter-interfaces";
import { expect } from "vitest";
import { getTestServer } from "./test-server";
import { USERNAME_PASSWORD_PROVIDER } from "../../src/constants";
import { computeCodeChallenge } from "../../src/utils/crypto";
import { parseJWT } from "../../src/utils/jwt";

export const ACTOR_ID = `${USERNAME_PASSWORD_PROVIDER}|admin`;
export const ACTOR_EMAIL = "admin@example.com";
export const SUBJECT_ID = "email|target";
export const SUBJECT_EMAIL = "target@example.com";
export const SESSION_ID = "impersonation-session";
const CODE_VERIFIER = "v".repeat(64);

export type TestServer = Awaited<ReturnType<typeof getTestServer>>;
type TestEnv = TestServer["env"];

const DEVICE = {
  last_ip: "",
  initial_ip: "",
  last_user_agent: "",
  initial_user_agent: "",
  initial_asn: "",
  last_asn: "",
};

/** The user with the permission, the user to act as, and their session. */
export async function seedUsers(env: TestEnv, session: Partial<Session> = {}) {
  await env.data.users.create("tenantId", {
    user_id: ACTOR_ID,
    email: ACTOR_EMAIL,
    email_verified: true,
    provider: USERNAME_PASSWORD_PROVIDER,
    connection: Strategy.USERNAME_PASSWORD,
    is_social: false,
  });
  await env.data.users.create("tenantId", {
    user_id: SUBJECT_ID,
    email: SUBJECT_EMAIL,
    email_verified: true,
    provider: "email",
    connection: "email",
    is_social: false,
  });
  await env.data.userPermissions.create("tenantId", ACTOR_ID, {
    user_id: ACTOR_ID,
    resource_server_identifier: "https://api.example.com/",
    permission_name: "users:impersonate",
  });
  const loginSession = await env.data.loginSessions.create("tenantId", {
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    csrf_token: "csrfToken",
    authParams: { client_id: "clientId" },
  });
  await env.data.sessions.create("tenantId", {
    id: SESSION_ID,
    login_session_id: loginSession.id,
    user_id: ACTOR_ID,
    clients: ["clientId"],
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    used_at: new Date().toISOString(),
    device: DEVICE,
    ...session,
  });
}

/** A login waiting on the impersonate page, as the post-login page hook leaves it. */
export async function seedLogin(
  env: TestEnv,
  authParams: Partial<AuthParams> = {},
) {
  const loginSession = await env.data.loginSessions.create("tenantId", {
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    csrf_token: "csrfToken",
    authParams: {
      client_id: "clientId",
      redirect_uri: "https://example.com/callback",
      scope: "openid email profile offline_access",
      response_type: AuthorizationResponseType.CODE,
      state: "auth-state",
      nonce: "nonce",
      code_challenge: await computeCodeChallenge(CODE_VERIFIER, "S256"),
      code_challenge_method: CodeChallengeMethod.S256,
      ...authParams,
    },
    state: LoginSessionState.AWAITING_HOOK,
    state_data: JSON.stringify({ hookId: "page:impersonate" }),
  });
  await env.data.loginSessions.update("tenantId", loginSession.id, {
    session_id: SESSION_ID,
    user_id: ACTOR_ID,
    auth_connection: Strategy.USERNAME_PASSWORD,
    auth_strategy: {
      strategy: Strategy.USERNAME_PASSWORD,
      strategy_type: "database",
    },
  });
  return loginSession.id;
}

/** Submit the impersonate screen through the screen API. */
export function submit(
  server: TestServer,
  state: string,
  data: Record<string, string>,
) {
  return server.u2App.request(
    `/screen/impersonate?state=${encodeURIComponent(state)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data }),
    },
    server.env,
  );
}

/** Act as the subject and return where the browser is sent. */
export async function impersonate(
  server: TestServer,
  authParams: Partial<AuthParams> = {},
) {
  const state = await seedLogin(server.env, authParams);
  const response = await submit(server, state, {
    impersonate: "true",
    user_id: SUBJECT_ID,
  });
  expect(response.status).toBe(200);
  const body: { redirect: string } = await response.json();
  return { state, redirect: new URL(body.redirect) };
}

/** Redeem a code with PKCE only, or with the secret for a login without PKCE. */
export function exchangeCode(
  server: TestServer,
  code: string | null,
  pkce = true,
) {
  return server.oauthApp.request(
    "/oauth/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: "clientId",
        code: code ?? "",
        redirect_uri: "https://example.com/callback",
        ...(pkce
          ? { code_verifier: CODE_VERIFIER }
          : { client_secret: "clientSecret" }),
      }).toString(),
    },
    server.env,
  );
}

export interface TokenBody {
  access_token: string;
  id_token?: string;
  refresh_token?: string;
  expires_in: number;
}

/** Act as the subject with the code flow and redeem the code. */
export async function impersonateAndExchange(
  server: TestServer,
  authParams: Partial<AuthParams> = {},
) {
  const { state, redirect } = await impersonate(server, authParams);
  const response = await exchangeCode(
    server,
    redirect.searchParams.get("code"),
  );
  expect(response.status).toBe(200);
  const tokens: TokenBody = await response.json();
  return { state, tokens };
}

export function claims(token: string | null | undefined) {
  const parsed = parseJWT(token ?? "");
  if (!parsed) throw new Error("Not a JWT");
  return parsed.payload;
}

/** `/authorize` from the same browser. */
export function authorize(
  server: TestServer,
  query: Record<string, string> = {},
) {
  const params = new URLSearchParams({
    client_id: "clientId",
    redirect_uri: "https://example.com/callback",
    scope: "openid email profile",
    response_type: "code",
    state: "next-state",
    nonce: "next-nonce",
    ...query,
  });
  return server.oauthApp.request(
    `/authorize?${params}`,
    { headers: { cookie: `tenantId-auth-token=${SESSION_ID}` } },
    server.env,
  );
}

export async function userIdOfCode(server: TestServer, code: string | null) {
  const row = await server.env.data.codes.get(
    "tenantId",
    code ?? "",
    "authorization_code",
  );
  return row?.user_id;
}
