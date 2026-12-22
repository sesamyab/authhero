import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import bcryptjs from "bcryptjs";
import {
  AuthorizationResponseType,
  CodeExecutor,
  MfaPolicy,
  Strategy,
  decodeBase32,
} from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { getAdminToken } from "../../helpers/token";
import { USERNAME_PASSWORD_PROVIDER } from "../../../src/constants";
import { generateTOTP } from "../../../src/utils/totp";

const EMAIL = "password-user@example.com";
const PASSWORD = "Password1!";
const USER_ID = `${USERNAME_PASSWORD_PROVIDER}|passwordUserId`;
const PHONE = "+46701234567";
const TOTP_SECRET = "JBSWY3DPEHPK3PXP";

type TestServer = Awaited<ReturnType<typeof getTestServer>>;

/** Runs every post-login action as `api.multifactor.enable("any")`. */
const requireMfaExecutor: CodeExecutor = {
  async execute() {
    return {
      success: true,
      durationMs: 1,
      apiCalls: [{ method: "multifactor.enable", args: ["any"] }],
      logs: [],
    };
  },
};

async function setup(
  options: { policy?: MfaPolicy; sms?: boolean; action?: boolean } = {},
) {
  const server = await getTestServer({
    mockEmail: true,
    testTenantLanguage: "en",
    ...(options.action ? { codeExecutor: requireMfaExecutor } : {}),
  });
  const { data } = server.env;
  await data.tenants.update("tenantId", {
    mfa: {
      policy: options.policy ?? "always",
      factors: {
        sms: options.sms ?? false,
        otp: true,
        email: false,
        push_notification: false,
        webauthn_roaming: false,
        webauthn_platform: false,
        recovery_code: false,
        duo: false,
      },
      allow_remember_browser: true,
    },
  });
  await data.promptSettings.set("tenantId", { identifier_first: true });
  await data.connections.remove("tenantId", "email");
  await data.connections.update("tenantId", Strategy.USERNAME_PASSWORD, {
    strategy: Strategy.USERNAME_PASSWORD,
  });
  await data.users.create("tenantId", {
    email: EMAIL,
    email_verified: true,
    connection: Strategy.USERNAME_PASSWORD,
    provider: USERNAME_PASSWORD_PROVIDER,
    is_social: false,
    user_id: USER_ID,
  });
  await data.passwords.create("tenantId", {
    user_id: USER_ID,
    password: await bcryptjs.hash(PASSWORD, 10),
    algorithm: "bcrypt",
    is_current: true,
  });
  if (options.action) {
    const action = await data.actions.create("tenantId", {
      name: "require-mfa",
      code: "exports.onExecutePostLogin = async () => {};",
    });
    await data.hooks.create("tenantId", {
      trigger_id: "post-user-login",
      enabled: true,
      code_id: action.id,
      synchronous: true,
    });
  }
  return server;
}

function get({ app, env }: TestServer, path: string, cookie?: string) {
  return app.request(
    path,
    { headers: { "tenant-id": "tenantId", ...(cookie ? { cookie } : {}) } },
    env,
  );
}

function post(
  { app, env }: TestServer,
  path: string,
  data: Record<string, string>,
  cookie?: string,
) {
  return app.request(
    path,
    {
      method: "POST",
      headers: {
        "tenant-id": "tenantId",
        "content-type": "application/x-www-form-urlencoded",
        ...(cookie ? { cookie } : {}),
      },
      body: new URLSearchParams(data).toString(),
    },
    env,
  );
}

function location(response: Response) {
  const value = response.headers.get("location");
  if (!value) throw new Error(`No location on a ${response.status} response`);
  return value;
}

/** Sign in with the password; returns where the login continues. */
async function passwordLogin(server: TestServer, cookie?: string) {
  const query = new URLSearchParams({
    client_id: "clientId",
    redirect_uri: "https://example.com/callback",
    state: "state",
    scope: "openid",
    response_type: AuthorizationResponseType.CODE,
    prompt: "login",
  });
  const identifierUrl = location(await get(server, `/authorize?${query}`));
  const { search } = new URL(identifierUrl, "http://localhost");
  await post(server, identifierUrl, { username: EMAIL });
  let next = location(
    await post(
      server,
      `/u/enter-password${search}`,
      { password: PASSWORD },
      cookie,
    ),
  );
  // A hook sends the login through /u/continue before MFA.
  for (let hops = 0; hops < 3 && !isMfaOrDone(next); hops++) {
    next = location(await get(server, next, cookie));
  }
  return { next, search };
}

function isMfaOrDone(url: string) {
  return url.startsWith("/u/mfa/") || url.startsWith("https://");
}

function expectSignedIn(response: Response) {
  expect(response.status).toBe(302);
  const callback = new URL(location(response));
  expect(callback.origin + callback.pathname).toBe(
    "https://example.com/callback",
  );
  expect(callback.searchParams.get("code")).toBeTruthy();
}

function listMethods(server: TestServer) {
  return server.env.data.authenticationMethods.list("tenantId", USER_ID);
}

async function secretOnPage(server: TestServer, url: string) {
  const page = await get(server, url);
  expect(page.status).toBe(200);
  const [method, ...others] = (await listMethods(server)).filter(
    (m) => m.type === "totp",
  );
  expect(others).toEqual([]);
  if (!method?.totp_secret) throw new Error("No TOTP secret stored");
  expect(await page.text()).toContain(method.totp_secret);
  return method.totp_secret;
}

/** Open the enrollment page and submit the code for the secret it shows. */
async function enrollTotp(server: TestServer, url: string) {
  const secret = decodeBase32(await secretOnPage(server, url));
  return post(server, url, { code: await generateTOTP(secret) });
}

function lastSmsCode(server: TestServer) {
  const code = server.getSentSms().at(-1)?.data.code;
  if (!code) throw new Error("No SMS code sent");
  return code;
}

describe("MFA during a login", () => {
  it.each([
    ["the tenant policy", { policy: "always" }],
    ["a post-login action", { policy: "never", action: true }],
  ] as const)(
    "enrolls an authenticator app when %s requires MFA",
    async (_, options) => {
      const server = await setup(options);
      const { next, search } = await passwordLogin(server);
      expect(next).toBe(`/u/mfa/totp-enrollment${search}`);

      const enrolled = await enrollTotp(server, next);
      expect(enrolled.status).toBe(302);
      expect(location(enrolled)).toBe(`/u/mfa/totp-challenge${search}`);
      expect((await get(server, location(enrolled))).status).toBe(200);
      expect((await listMethods(server)).map((m) => m.confirmed)).toEqual([
        true,
      ]);
    },
  );

  it("keeps the same secret when the enrollment is reloaded or resumed", async () => {
    const server = await setup();
    const { next, search } = await passwordLogin(server);
    const secret = await secretOnPage(server, next);

    expect(await secretOnPage(server, next)).toBe(secret);
    expect(await secretOnPage(server, next.replace("/u/", "/u2/"))).toBe(
      secret,
    );
    const resumed = await get(server, `/authorize/resume${search}`);
    expect(location(resumed)).toBe(next);
    expect(await secretOnPage(server, location(resumed))).toBe(secret);

    // A rejected code keeps the enrollment going as well.
    expect((await post(server, next, { code: "abc" })).status).toBe(400);
    expect(await secretOnPage(server, next)).toBe(secret);
  });

  it("lets the user go back and enroll another factor", async () => {
    const server = await setup({ sms: true });
    const { next, search } = await passwordLogin(server);
    expect(next).toBe(`/u/mfa/login-options${search}`);

    const totp = location(
      await post(server, next, { "factor_enroll-totp": "true" }),
    );
    await secretOnPage(server, totp);
    const options = await get(server, next);
    expect(options.status).toBe(200);
    expect(await options.text()).toContain("factor_enroll-phone");

    const phone = location(
      await post(server, next, { "factor_enroll-phone": "true" }),
    );
    expect((await get(server, phone)).status).toBe(200);
    const challenge = location(
      await post(server, phone, { phone_number: PHONE }),
    );
    expect(challenge).toBe(`/u/mfa/phone-challenge${search}`);
    expect((await get(server, challenge)).status).toBe(200);
    expectSignedIn(
      await post(server, challenge, { code: lastSmsCode(server) }),
    );

    // The login is over, so its MFA screens are too.
    for (const url of [next, totp, phone, challenge]) {
      expect((await get(server, url)).status, url).toBe(400);
    }
  });

  it("lets the user correct the phone number", async () => {
    const server = await setup({ sms: true });
    const { next } = await passwordLogin(server);
    const phone = location(
      await post(server, next, { "factor_enroll-phone": "true" }),
    );
    await post(server, phone, { phone_number: "+46701111111" });
    expect((await get(server, phone)).status).toBe(200);
    const challenge = location(
      await post(server, phone, { phone_number: PHONE }),
    );
    expect(server.getSentSms().map((sms) => sms.to)).toEqual([
      "+46701111111",
      PHONE,
    ]);
    expectSignedIn(
      await post(server, challenge, { code: lastSmsCode(server) }),
    );
  });

  it("challenges an enrolled user, who can choose a factor and be remembered", async () => {
    const server = await setup({ sms: true });
    await server.env.data.authenticationMethods.create("tenantId", {
      user_id: USER_ID,
      type: "phone",
      phone_number: PHONE,
      confirmed: true,
    });
    const totp = await server.env.data.authenticationMethods.create(
      "tenantId",
      {
        user_id: USER_ID,
        type: "totp",
        totp_secret: TOTP_SECRET,
        confirmed: true,
      },
    );

    const { next, search } = await passwordLogin(server);
    expect(next).toBe(`/u/mfa/login-options${search}`);
    const challenge = location(
      await post(server, next, { [`factor_${totp.id}`]: "true" }),
    );
    expect(challenge).toBe(`/u/mfa/totp-challenge${search}`);
    const page = await get(server, challenge);
    expect(await page.text()).toContain("remember_browser");
    const done = await post(server, challenge, {
      code: await generateTOTP(decodeBase32(TOTP_SECRET)),
      remember_browser: "true",
    });
    expectSignedIn(done);

    const cookie = done.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .filter((value) => value?.includes("remember"))
      .join("; ");
    expect(cookie).not.toBe("");
    const again = await passwordLogin(server, cookie);
    expect(again.next).toMatch(/^https:\/\/example\.com\/callback\?/);
  });

  it("enrolls from an enrollment link", async () => {
    const server = await setup();
    const client = testClient(server.managementApp, server.env);
    const created = await client.guardian.enrollments.ticket.$post(
      { json: { user_id: USER_ID }, header: { "tenant-id": "tenantId" } },
      { headers: { authorization: `Bearer ${await getAdminToken()}` } },
    );
    expect(created.status).toBe(201);
    const { ticket_url } = await created.json();
    const { pathname, search } = new URL(ticket_url);
    const enrollment = location(await get(server, pathname + search));
    expect(enrollment).toMatch(/^\/u\/mfa\/totp-enrollment\?/);
    await secretOnPage(server, enrollment);

    const enrolled = await enrollTotp(server, enrollment);
    expect(enrolled.status).toBe(200);
    expect((await listMethods(server)).map((m) => m.confirmed)).toEqual([true]);
  });
});
