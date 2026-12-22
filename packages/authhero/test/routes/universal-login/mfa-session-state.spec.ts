import { describe, it, expect } from "vitest";
import {
  AuthorizationResponseType,
  LoginSessionState,
} from "@authhero/adapter-interfaces";
import { MFA_LOCKOUT_REASON } from "../../../src/authentication-flows/mfa-attempts";
import { getTestServer } from "../../helpers/test-server";

const USER_ID = "email|userId";
const PHONE = "+46701234567";
const BASE_PATHS = ["/u", "/u2"] as const;

type TestServer = Awaited<ReturnType<typeof getTestServer>>;

/** Every MFA screen, with a submission that would be accepted during MFA. */
const MFA_SCREENS: {
  screenId: string;
  path: string;
  data: Record<string, string>;
}[] = [
  {
    screenId: "mfa-login-options",
    path: "mfa/login-options",
    data: { "factor_enroll-phone": "true" },
  },
  {
    screenId: "mfa-phone-enrollment",
    path: "mfa/phone-enrollment",
    data: { phone_number: PHONE },
  },
  {
    screenId: "mfa-phone-challenge",
    path: "mfa/phone-challenge",
    data: { action: "resend" },
  },
  {
    screenId: "mfa-totp-enrollment",
    path: "mfa/totp-enrollment",
    data: { code: "123456" },
  },
  {
    screenId: "mfa-totp-challenge",
    path: "mfa/totp-challenge",
    data: { code: "123456", remember_browser: "true" },
  },
];

async function setup() {
  const server = await getTestServer({
    mockEmail: true,
    testTenantLanguage: "en",
  });
  await server.env.data.tenants.update("tenantId", {
    mfa: {
      policy: "always",
      factors: {
        sms: true,
        otp: true,
        email: false,
        push_notification: false,
        webauthn_roaming: false,
        webauthn_platform: false,
        recovery_code: false,
        duo: false,
      },
    },
  });
  return server;
}

function request(
  { app, env }: TestServer,
  path: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
) {
  return app.request(
    path,
    { ...init, headers: { "tenant-id": "tenantId", ...init.headers } },
    env,
  );
}

function form(data: Record<string, string>) {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(data).toString(),
  };
}

function json(data: Record<string, string>) {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ data }),
  };
}

/**
 * All the ways to reach one screen: page and screen API, GET and POST. The
 * screen API answers a plain form post with the screen to show as a 200.
 */
function requestsFor(
  basePath: string,
  screen: (typeof MFA_SCREENS)[number],
  id: string,
) {
  const state = `state=${encodeURIComponent(id)}`;
  const page = `${basePath}/${screen.path}?${state}`;
  const api = `${basePath}/screen/${screen.screenId}?${state}`;
  return [
    { path: page, status: 400, init: { method: "GET" } },
    { path: page, status: 400, init: form(screen.data) },
    {
      path: api,
      status: 400,
      init: { method: "GET", headers: { accept: "application/json" } },
    },
    { path: api, status: 400, init: json(screen.data) },
    { path: api, status: 200, init: form(screen.data) },
  ];
}

function createLoginSession(server: TestServer, state: LoginSessionState) {
  return server.env.data.loginSessions.create("tenantId", {
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    csrf_token: "csrfToken",
    authParams: {
      client_id: "clientId",
      redirect_uri: "https://example.com/callback",
      scope: "openid",
      response_type: AuthorizationResponseType.CODE,
      state: "state",
    },
    user_id: USER_ID,
    state,
  });
}

function listMethods(server: TestServer) {
  return server.env.data.authenticationMethods.list("tenantId", USER_ID);
}

/** Request every MFA screen every way; each must be refused without effects. */
async function expectAllRefused(server: TestServer, id: string) {
  const methods = await listMethods(server);
  const before = await server.env.data.loginSessions.get("tenantId", id);
  for (const basePath of BASE_PATHS) {
    for (const screen of MFA_SCREENS) {
      for (const { path, status, init } of requestsFor(basePath, screen, id)) {
        const label = `${init.method} ${path}`;
        const response = await request(server, path, init);
        expect.soft(response.status, label).toBe(status);
        expect.soft(response.headers.get("set-cookie"), label).toBeNull();
        const body = await response.text();
        if (init.method === "POST") {
          expect.soft(body, label).toContain("The link is no longer valid");
        }
        expect.soft(body, label).not.toContain("secret_key");
        expect.soft(body, label).not.toContain("factor_");
      }
    }
  }
  expect.soft(await listMethods(server)).toEqual(methods);
  expect.soft(server.getSentSms()).toEqual([]);
  expect(await server.env.data.loginSessions.get("tenantId", id)).toEqual(
    before,
  );
}

describe("MFA screens and the login session state", () => {
  it.each([
    LoginSessionState.PENDING,
    LoginSessionState.AUTHENTICATED,
    LoginSessionState.AWAITING_EMAIL_VERIFICATION,
    LoginSessionState.AWAITING_HOOK,
    LoginSessionState.AWAITING_CONTINUATION,
    LoginSessionState.COMPLETED,
    LoginSessionState.FAILED,
    LoginSessionState.EXPIRED,
  ])("are not available in a login session that is %s", async (state) => {
    const server = await setup();
    const { id } = await createLoginSession(server, state);
    await expectAllRefused(server, id);
  });

  it("are not available in a pending login when the user has a factor", async () => {
    const server = await setup();
    const phone = await server.env.data.authenticationMethods.create(
      "tenantId",
      {
        user_id: USER_ID,
        type: "phone",
        phone_number: PHONE,
        confirmed: true,
      },
    );
    const { id } = await createLoginSession(server, LoginSessionState.PENDING);
    await expectAllRefused(server, id);

    const chosen = await request(
      server,
      `/u/mfa/login-options?state=${encodeURIComponent(id)}`,
      form({ [`factor_${phone.id}`]: "true" }),
    );
    expect.soft(chosen.status).toBe(400);
    expect(server.getSentSms()).toEqual([]);
  });

  it.each(MFA_SCREENS)(
    "report too many failed attempts when $screenId is reloaded",
    async ({ screenId, path }) => {
      const server = await setup();
      const { id } = await createLoginSession(server, LoginSessionState.FAILED);
      await server.env.data.loginSessions.update("tenantId", id, {
        failure_reason: MFA_LOCKOUT_REASON,
      });
      const verifiesCode = ![
        "mfa-login-options",
        "mfa-phone-enrollment",
      ].includes(screenId);
      for (const basePath of BASE_PATHS) {
        for (const url of [
          `${basePath}/${path}?state=${encodeURIComponent(id)}`,
          `${basePath}/screen/${screenId}?state=${encodeURIComponent(id)}`,
        ]) {
          const response = await request(server, url);
          const body = await response.text();
          expect.soft(response.status, url).toBe(verifiesCode ? 200 : 400);
          if (verifiesCode) {
            expect.soft(body, url).toContain("maximum number of failed");
          }
          expect.soft(body, url).not.toContain("secret_key");
          expect.soft(body, url).not.toContain('name="code"');
        }
      }
      expect(await listMethods(server)).toEqual([]);
      expect(server.getSentSms()).toEqual([]);
    },
  );

  const accountSubmissions: Record<string, string>[] = [
    { action: "submit_phone", phone_number: PHONE },
    { action: "verify_code", code: "123456" },
  ];
  it.each([
    "account/security/totp-enrollment",
    "account/security/phone-enrollment",
    "account/passkeys",
  ])("leave %s to a signed-in browser", async (path) => {
    const server = await setup();
    const { id } = await createLoginSession(
      server,
      LoginSessionState.AWAITING_MFA,
    );
    for (const basePath of BASE_PATHS) {
      const url = `${basePath}/${path}?state=${encodeURIComponent(id)}`;
      for (const data of accountSubmissions) {
        const response = await request(server, url, form(data));
        expect.soft(response.status, url).toBe(302);
        expect
          .soft(response.headers.get("location"), url)
          .toMatch(/^\/u\/login/);
      }
      const page = await request(server, url);
      expect.soft(await page.text(), url).not.toContain("secret_key");
    }
    expect(await listMethods(server)).toEqual([]);
    expect(server.getSentSms()).toEqual([]);
  });
});
