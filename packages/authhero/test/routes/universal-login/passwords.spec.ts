import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import bcryptjs from "bcryptjs";
import {
  DATABASE_CONNECTION_STRATEGY,
  LogTypes,
  AuthorizationResponseType,
  Strategy,
  StrategyType,
} from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { u2Screen } from "../../helpers/u2-screen";
import { USERNAME_PASSWORD_PROVIDER } from "../../../src/constants";

type TestServer = Awaited<ReturnType<typeof getTestServer>>;

/**
 * Request a password reset code on /u2 and return the code from the email.
 * The screens flow defaults to the "code" verification method.
 */
async function requestPasswordResetCode(
  {
    u2App,
    env,
    getSentEmails,
  }: Pick<TestServer, "u2App" | "env" | "getSentEmails">,
  state: string,
  email: string,
) {
  const response = await u2Screen(u2App, env, "reset-password/request").$post({
    query: { state },
    form: { email },
  });
  expect(response.status).toBe(200);
  const sentEmails = getSentEmails();
  const code = sentEmails[sentEmails.length - 1]?.data.code;
  if (!code) {
    throw new Error("No reset code found in email");
  }
  return code;
}

/** Submit the reset code with a new password on /u2 */
function submitPasswordReset(
  { u2App, env }: Pick<TestServer, "u2App" | "env">,
  state: string,
  code: string,
  password: string,
  confirmPassword = password,
) {
  return u2Screen(u2App, env, "reset-password/code").$post({
    query: { state },
    form: { code, password, confirm_password: confirmPassword },
  });
}

describe("passwords", () => {
  it("should login using a password", async () => {
    const { u2App, oauthApp, env, getSentEmails } = await getTestServer({
      mockEmail: true,
      testTenantLanguage: "en",
    });
    const oauthClient = testClient(oauthApp, env);

    // Create a password user
    await env.data.users.create("tenantId", {
      email: "foo2@example.com",
      email_verified: true,
      name: "Test User",
      nickname: "Test User",
      picture: "https://example.com/test.png",
      connection: Strategy.USERNAME_PASSWORD,
      provider: USERNAME_PASSWORD_PROVIDER,
      is_social: false,
      user_id: `${USERNAME_PASSWORD_PROVIDER}|userId`,
    });

    // Add the password
    await env.data.passwords.create("tenantId", {
      user_id: `${USERNAME_PASSWORD_PROVIDER}|userId`,
      password: await bcryptjs.hash("password", 10),
      algorithm: "bcrypt",
    });

    const authorizeResponse = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        nonce: "nonce",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });

    expect(authorizeResponse.status).toBe(302);

    const location = authorizeResponse.headers.get("location");
    const universalUrl = new URL(`https://example.com${location}`);
    const state = universalUrl.searchParams.get("state");
    if (!state) {
      throw new Error("No state found");
    }

    // --------------------------------
    // enter email
    // --------------------------------
    const enterEmailGetResponse = await u2Screen(
      u2App,
      env,
      "login/identifier",
    ).$get({
      query: { state },
    });
    expect(enterEmailGetResponse.status).toBe(200);

    const enterEmailPostResponse = await u2Screen(
      u2App,
      env,
      "login/identifier",
    ).$post({
      query: { state },
      form: { username: "foo2@example.com" },
    });
    expect(enterEmailPostResponse.status).toBe(200);

    // --------------------------------
    // enter invalid password
    // --------------------------------
    const enterPasswordGetResponse = await u2Screen(
      u2App,
      env,
      "enter-password",
    ).$get({
      query: { state },
    });
    expect(enterPasswordGetResponse.status).toBe(200);

    const enterInvalidPasswordPostResponse = await u2Screen(
      u2App,
      env,
      "enter-password",
    ).$post({
      query: { state },
      form: { password: "invalid-password" },
    });

    expect(enterInvalidPasswordPostResponse.status).toBe(400);
    const enterInvalidPasswordText =
      await enterInvalidPasswordPostResponse.text();
    expect(enterInvalidPasswordText).toContain("Wrong password");

    // --------------------------------
    // enter password
    // --------------------------------
    const enterPasswordPostResponse = await u2Screen(
      u2App,
      env,
      "enter-password",
    ).$post({
      query: { state },
      form: { password: "password" },
    });

    expect(enterPasswordPostResponse.status).toBe(302);
    const enterCodeLocation = enterPasswordPostResponse.headers.get("location");
    if (!enterCodeLocation) {
      throw new Error("No location header found");
    }

    const redirectUri = new URL(enterCodeLocation);
    expect(redirectUri.pathname).toEqual("/callback");
    expect(redirectUri.searchParams.get("code")).toBeTypeOf("string");
    expect(redirectUri.searchParams.get("state")).toBe("state");

    const user = await env.data.users.get(
      "tenantId",
      `${USERNAME_PASSWORD_PROVIDER}|userId`,
    );
    if (!user) {
      throw new Error("User not found");
    }
    expect(user.app_metadata.strategy).toBe(Strategy.USERNAME_PASSWORD);

    // The login session must record how the user authenticated. This is what
    // analytics/session-strategy recovery read back, and the password path
    // (createFrontChannelAuthResponse without a /authorize/resume hop) used
    // to drop it, leaving auth_strategy NULL for all password logins.
    const completedLoginSession = await env.data.loginSessions.get(
      "tenantId",
      state,
    );
    expect(completedLoginSession?.auth_strategy).toEqual({
      strategy: Strategy.USERNAME_PASSWORD,
      strategy_type: StrategyType.DATABASE,
    });

    // --------------------------------
    // request password reset
    // --------------------------------

    const authorizeResponse2 = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        nonce: "nonce",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });

    expect(authorizeResponse2.status).toBe(302);

    const location2 = authorizeResponse2.headers.get("location");
    const universalUrl2 = new URL(`https://example.com${location2}`);
    const state2 = universalUrl2.searchParams.get("state");
    if (!state2) {
      throw new Error("No state found");
    }

    await u2Screen(u2App, env, "login/identifier").$post({
      query: { state: state2 },
      form: { username: "foo2@example.com" },
    });

    const passwordResetCode = await requestPasswordResetCode(
      { u2App, env, getSentEmails },
      state2,
      "foo2@example.com",
    );

    // --------------------------------
    // enter new password
    // --------------------------------

    const resetPasswordResponse = await submitPasswordReset(
      { u2App, env },
      state2,
      passwordResetCode,
      "yByF#s4IO7wROi",
    );

    expect(resetPasswordResponse.status).toBe(302);
  });

  it("should log the real connection name and id when the password connection has a custom name and the canonical auth0 strategy", async () => {
    // Regression test: a tenant whose database connection uses the canonical
    // "auth0" strategy and a custom name (e.g. "password") logged successful
    // password logins with the generic Username-Password-Authentication
    // literal and an empty connection_id, because the realm fallback only
    // matched the legacy name-as-strategy spelling.
    const { u2App, oauthApp, env } = await getTestServer({
      testTenantLanguage: "en",
    });
    const oauthClient = testClient(oauthApp, env);

    // Replace the default password connection with one shaped like a
    // production tenant: custom name + canonical "auth0" strategy.
    await env.data.connections.remove("tenantId", Strategy.USERNAME_PASSWORD);
    await env.data.connections.create("tenantId", {
      id: "con_customPassword",
      name: "password",
      strategy: DATABASE_CONNECTION_STRATEGY,
      options: {},
    });

    await env.data.users.create("tenantId", {
      email: "custom-conn@example.com",
      email_verified: true,
      name: "Custom Connection User",
      nickname: "customconn",
      connection: Strategy.USERNAME_PASSWORD,
      provider: USERNAME_PASSWORD_PROVIDER,
      is_social: false,
      user_id: `${USERNAME_PASSWORD_PROVIDER}|customConnUser`,
    });
    await env.data.passwords.create("tenantId", {
      user_id: `${USERNAME_PASSWORD_PROVIDER}|customConnUser`,
      password: await bcryptjs.hash("password", 10),
      algorithm: "bcrypt",
    });

    const authorizeResponse = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        nonce: "nonce",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });
    expect(authorizeResponse.status).toBe(302);

    const location = authorizeResponse.headers.get("location");
    const universalUrl = new URL(`https://example.com${location}`);
    const state = universalUrl.searchParams.get("state");
    if (!state) {
      throw new Error("No state found");
    }

    const identifierResponse = await u2Screen(
      u2App,
      env,
      "login/identifier",
    ).$post({
      query: { state },
      form: { username: "custom-conn@example.com" },
    });
    expect(identifierResponse.status).toBe(200);

    const enterPasswordPostResponse = await u2Screen(
      u2App,
      env,
      "enter-password",
    ).$post({
      query: { state },
      form: { password: "password" },
    });
    expect(enterPasswordPostResponse.status).toBe(302);

    const { logs } = await env.data.logs.list("tenantId", {
      page: 0,
      per_page: 100,
      include_totals: false,
    });
    const successLoginLog = logs.find(
      (log) => log.type === LogTypes.SUCCESS_LOGIN,
    );
    expect(successLoginLog).toBeDefined();
    expect(successLoginLog?.connection).toBe("password");
    expect(successLoginLog?.connection_id).toBe("con_customPassword");
  });

  it("should log password reset request when email is sent", async () => {
    const { u2App, oauthApp, env, getSentEmails } = await getTestServer({
      mockEmail: true,
      testTenantLanguage: "en",
    });
    const oauthClient = testClient(oauthApp, env);

    // Create a password user
    await env.data.users.create("tenantId", {
      email: "reset-log@example.com",
      email_verified: true,
      name: "Reset Log User",
      nickname: "resetlog",
      connection: Strategy.USERNAME_PASSWORD,
      provider: USERNAME_PASSWORD_PROVIDER,
      is_social: false,
      user_id: `${USERNAME_PASSWORD_PROVIDER}|resetLog123`,
    });

    // Add the password
    await env.data.passwords.create("tenantId", {
      user_id: `${USERNAME_PASSWORD_PROVIDER}|resetLog123`,
      password: await bcryptjs.hash("password", 10),
      algorithm: "bcrypt",
    });

    // Start authorization flow
    const authorizeResponse = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        nonce: "nonce",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });

    const location = authorizeResponse.headers.get("location");
    const universalUrl = new URL(`https://example.com${location}`);
    const state = universalUrl.searchParams.get("state");
    if (!state) throw new Error("No state found");

    // Enter email
    await u2Screen(u2App, env, "login/identifier").$post({
      query: { state },
      form: { username: "reset-log@example.com" },
    });

    // Request password reset
    const forgotPasswordResponse = await u2Screen(
      u2App,
      env,
      "reset-password/request",
    ).$post({
      query: { state },
      form: { email: "reset-log@example.com" },
    });

    expect(forgotPasswordResponse.status).toBe(200);

    // Check logs for password reset request
    const { logs } = await env.data.logs.list("tenantId", {
      page: 0,
      per_page: 100,
      include_totals: false,
    });

    // Look for SUCCESS_CHANGE_PASSWORD_REQUEST log
    const passwordResetRequestLog = logs.find(
      (log) => log.type === LogTypes.SUCCESS_CHANGE_PASSWORD_REQUEST,
    );

    expect(passwordResetRequestLog).toBeDefined();
    expect(passwordResetRequestLog?.description).toBe("reset-log@example.com");
  });

  it("should log successful password change when password reset is completed", async () => {
    const { u2App, oauthApp, env, getSentEmails } = await getTestServer({
      mockEmail: true,
      testTenantLanguage: "en",
    });
    const oauthClient = testClient(oauthApp, env);

    // Create a password user
    await env.data.users.create("tenantId", {
      email: "reset-complete@example.com",
      email_verified: true,
      name: "Reset Complete User",
      nickname: "resetcomplete",
      connection: Strategy.USERNAME_PASSWORD,
      provider: USERNAME_PASSWORD_PROVIDER,
      is_social: false,
      user_id: `${USERNAME_PASSWORD_PROVIDER}|resetComplete456`,
    });

    // Add the password
    await env.data.passwords.create("tenantId", {
      user_id: `${USERNAME_PASSWORD_PROVIDER}|resetComplete456`,
      password: await bcryptjs.hash("password", 10),
      algorithm: "bcrypt",
    });

    // Start authorization flow
    const authorizeResponse = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        nonce: "nonce",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });

    const location = authorizeResponse.headers.get("location");
    const universalUrl = new URL(`https://example.com${location}`);
    const state = universalUrl.searchParams.get("state");
    if (!state) throw new Error("No state found");

    // Enter email
    await u2Screen(u2App, env, "login/identifier").$post({
      query: { state },
      form: { username: "reset-complete@example.com" },
    });

    // Request a password reset code
    const passwordResetCode = await requestPasswordResetCode(
      { u2App, env, getSentEmails },
      state,
      "reset-complete@example.com",
    );

    // Submit new password
    const resetPasswordResponse = await submitPasswordReset(
      { u2App, env },
      state,
      passwordResetCode,
      "yByF#s4IO7wROi",
    );

    expect(resetPasswordResponse.status).toBe(302);

    // Check logs for successful password change
    const { logs } = await env.data.logs.list("tenantId", {
      page: 0,
      per_page: 100,
      include_totals: false,
    });

    // Look for SUCCESS_CHANGE_PASSWORD log
    const passwordResetSuccessLog = logs.find(
      (log) => log.type === LogTypes.SUCCESS_CHANGE_PASSWORD,
    );

    expect(passwordResetSuccessLog).toBeDefined();
    expect(passwordResetSuccessLog?.user_id).toBe(
      `${USERNAME_PASSWORD_PROVIDER}|resetComplete456`,
    );
    // The reset flow never sets ctx.connection, so the log must carry the
    // resolved database connection explicitly — otherwise both fields are empty.
    expect(passwordResetSuccessLog?.connection).toBe(
      Strategy.USERNAME_PASSWORD,
    );
    expect(passwordResetSuccessLog?.connection_id).toBe(
      Strategy.USERNAME_PASSWORD,
    );
  });

  it("should successfully change password and allow login with new password", async () => {
    const { u2App, oauthApp, env, getSentEmails } = await getTestServer({
      mockEmail: true,
      testTenantLanguage: "en",
    });
    const oauthClient = testClient(oauthApp, env);

    const oldPassword = "OldP@ssw0rd!";
    const newPassword = "NewP@ssw0rd!";

    // Create a password user
    await env.data.users.create("tenantId", {
      email: "change-password@example.com",
      email_verified: true,
      name: "Change Password User",
      nickname: "changepass",
      connection: Strategy.USERNAME_PASSWORD,
      provider: USERNAME_PASSWORD_PROVIDER,
      is_social: false,
      user_id: `${USERNAME_PASSWORD_PROVIDER}|changePass789`,
    });

    // Add the password
    await env.data.passwords.create("tenantId", {
      user_id: `${USERNAME_PASSWORD_PROVIDER}|changePass789`,
      password: await bcryptjs.hash(oldPassword, 10),
      algorithm: "bcrypt",
    });

    // Verify old password works initially
    const initialAuthorize = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        nonce: "nonce",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });
    const initialLocation = initialAuthorize.headers.get("location");
    const initialUrl = new URL(`https://example.com${initialLocation}`);
    const initialState = initialUrl.searchParams.get("state");
    if (!initialState) throw new Error("No state found");

    await u2Screen(u2App, env, "login/identifier").$post({
      query: { state: initialState },
      form: { username: "change-password@example.com" },
    });

    const initialLoginResponse = await u2Screen(
      u2App,
      env,
      "enter-password",
    ).$post({
      query: { state: initialState },
      form: { password: oldPassword },
    });
    expect(initialLoginResponse.status).toBe(302);

    // Start password reset flow
    const authorizeResponse = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state2",
        nonce: "nonce2",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });

    const location = authorizeResponse.headers.get("location");
    const universalUrl = new URL(`https://example.com${location}`);
    const state = universalUrl.searchParams.get("state");
    if (!state) throw new Error("No state found");

    await u2Screen(u2App, env, "login/identifier").$post({
      query: { state },
      form: { username: "change-password@example.com" },
    });

    // Request a password reset code
    const passwordResetCode = await requestPasswordResetCode(
      { u2App, env, getSentEmails },
      state,
      "change-password@example.com",
    );

    // Submit new password
    const resetPasswordResponse = await submitPasswordReset(
      { u2App, env },
      state,
      passwordResetCode,
      newPassword,
    );

    expect(resetPasswordResponse.status).toBe(302);

    // Verify the password record was updated
    const currentPassword = await env.data.passwords.get(
      "tenantId",
      `${USERNAME_PASSWORD_PROVIDER}|changePass789`,
    );
    expect(currentPassword).toBeDefined();
    expect(currentPassword?.is_current).toBe(true);

    // Verify new password works
    const newAuthorize = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state3",
        nonce: "nonce3",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });
    const newLocation = newAuthorize.headers.get("location");
    const newUrl = new URL(`https://example.com${newLocation}`);
    const newState = newUrl.searchParams.get("state");
    if (!newState) throw new Error("No state found");

    await u2Screen(u2App, env, "login/identifier").$post({
      query: { state: newState },
      form: { username: "change-password@example.com" },
    });

    const newPasswordLoginResponse = await u2Screen(
      u2App,
      env,
      "enter-password",
    ).$post({
      query: { state: newState },
      form: { password: newPassword },
    });
    expect(newPasswordLoginResponse.status).toBe(302);

    // Verify old password no longer works
    const oldAuthorize = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state4",
        nonce: "nonce4",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });
    const oldLocation = oldAuthorize.headers.get("location");
    const oldUrl = new URL(`https://example.com${oldLocation}`);
    const oldState = oldUrl.searchParams.get("state");
    if (!oldState) throw new Error("No state found");

    await u2Screen(u2App, env, "login/identifier").$post({
      query: { state: oldState },
      form: { username: "change-password@example.com" },
    });

    const oldPasswordLoginResponse = await u2Screen(
      u2App,
      env,
      "enter-password",
    ).$post({
      query: { state: oldState },
      form: { password: oldPassword },
    });
    expect(oldPasswordLoginResponse.status).toBe(400);
  });

  it("should clear failed-login lockout after a screens-path password reset", async () => {
    const { u2App, oauthApp, env, getSentEmails } = await getTestServer({
      mockEmail: true,
      testTenantLanguage: "en",
    });
    const oauthClient = testClient(oauthApp, env);

    const newPassword = "NewP@ssw0rd!";
    const userId = `${USERNAME_PASSWORD_PROVIDER}|screensLockedOut123`;

    // Create a password user
    await env.data.users.create("tenantId", {
      email: "screens-locked-out@example.com",
      email_verified: true,
      name: "Screens Locked Out User",
      nickname: "screenslockedout",
      connection: Strategy.USERNAME_PASSWORD,
      provider: USERNAME_PASSWORD_PROVIDER,
      is_social: false,
      user_id: userId,
    });

    await env.data.passwords.create("tenantId", {
      user_id: userId,
      password: await bcryptjs.hash("OldP@ssw0rd!", 10),
      algorithm: "bcrypt",
    });

    // Simulate a lockout: 3 recent failed-login timestamps (>= the 3 limit
    // enforced in passwordGrant within the 5-minute window).
    const nowIso = new Date().toISOString();
    await env.data.userActivity.upsert("tenantId", userId, {
      failed_logins: [nowIso, nowIso, nowIso],
    });

    // Start the password reset flow
    const authorizeResponse = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        nonce: "nonce",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });

    const location = authorizeResponse.headers.get("location");
    const universalUrl = new URL(`https://example.com${location}`);
    const state = universalUrl.searchParams.get("state");
    if (!state) throw new Error("No state found");

    // Request a reset code through the screens (u2) forgot-password route. The
    // screens flow defaults to the "code" verification method, so the user gets
    // a 6-digit code by email rather than a link.
    await u2Screen(u2App, env, "reset-password/request").$post({
      query: { state },
      form: { email: "screens-locked-out@example.com" },
    });

    const sentEmails = getSentEmails();
    const passwordResetEmail = sentEmails[sentEmails.length - 1];
    const resetCode = passwordResetEmail.data.code;
    if (!resetCode) {
      throw new Error("No reset code found in email");
    }

    // Complete the reset through the screens reset-password-code route, which
    // calls resetPassword's clearFailedLogins path via executePasswordReset.
    const resetPasswordResponse = await u2Screen(
      u2App,
      env,
      "reset-password/code",
    ).$post({
      query: { state },
      form: {
        code: resetCode,
        password: newPassword,
        confirm_password: newPassword,
      },
    });

    expect(resetPasswordResponse.status).toBe(302);

    // The failed-login counter should be cleared by the reset, and the reset
    // itself stamped on the activity row.
    const activityAfterReset = await env.data.userActivity.get(
      "tenantId",
      userId,
    );
    expect(activityAfterReset?.failed_logins ?? []).toEqual([]);
    expect(activityAfterReset?.last_password_reset).toBeDefined();

    // The scp (password-changed) log must carry the resolved connection —
    // both reset routes logged empty connection/connection_id in prod.
    const { logs: resetLogs } = await env.data.logs.list("tenantId", {
      page: 0,
      per_page: 100,
      include_totals: false,
    });
    const scpLog = resetLogs.find(
      (log) => log.type === LogTypes.SUCCESS_CHANGE_PASSWORD,
    );
    expect(scpLog?.connection).toBe(Strategy.USERNAME_PASSWORD);
    expect(scpLog?.connection_id).toBe(Strategy.USERNAME_PASSWORD);

    // And the user should be able to log in immediately with the new password
    // rather than being blocked by the stale lockout.
    const newAuthorize = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state2",
        nonce: "nonce2",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });
    const newLocation = newAuthorize.headers.get("location");
    const newUrl = new URL(`https://example.com${newLocation}`);
    const newState = newUrl.searchParams.get("state");
    if (!newState) throw new Error("No state found");

    await u2Screen(u2App, env, "login/identifier").$post({
      query: { state: newState },
      form: { username: "screens-locked-out@example.com" },
    });

    const newPasswordLoginResponse = await u2Screen(
      u2App,
      env,
      "enter-password",
    ).$post({
      query: { state: newState },
      form: { password: newPassword },
    });
    expect(newPasswordLoginResponse.status).toBe(302);
  });

  it("should reject weak passwords during reset", async () => {
    const { u2App, oauthApp, env, getSentEmails } = await getTestServer({
      mockEmail: true,
      testTenantLanguage: "en",
    });
    const oauthClient = testClient(oauthApp, env);

    // Create a password user
    await env.data.users.create("tenantId", {
      email: "weak-password@example.com",
      email_verified: true,
      name: "Weak Password User",
      nickname: "weakpass",
      connection: Strategy.USERNAME_PASSWORD,
      provider: USERNAME_PASSWORD_PROVIDER,
      is_social: false,
      user_id: `${USERNAME_PASSWORD_PROVIDER}|weakPass123`,
    });

    // Add the password
    await env.data.passwords.create("tenantId", {
      user_id: `${USERNAME_PASSWORD_PROVIDER}|weakPass123`,
      password: await bcryptjs.hash("OldP@ssw0rd!", 10),
      algorithm: "bcrypt",
    });

    // Start password reset flow
    const authorizeResponse = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        nonce: "nonce",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });

    const location = authorizeResponse.headers.get("location");
    const universalUrl = new URL(`https://example.com${location}`);
    const state = universalUrl.searchParams.get("state");
    if (!state) throw new Error("No state found");

    await u2Screen(u2App, env, "login/identifier").$post({
      query: { state },
      form: { username: "weak-password@example.com" },
    });

    // Request a password reset code
    const passwordResetCode = await requestPasswordResetCode(
      { u2App, env, getSentEmails },
      state,
      "weak-password@example.com",
    );

    // Submit new password
    const weakPasswordResponse1 = await submitPasswordReset(
      { u2App, env },
      state,
      passwordResetCode,
      "short",
    );
    expect(weakPasswordResponse1.status).toBe(400);
    const weakPasswordText1 = await weakPasswordResponse1.text();
    expect(weakPasswordText1).toContain("at least 8 characters");

    // Try to set a password without uppercase
    const weakPasswordResponse2 = await submitPasswordReset(
      { u2App, env },
      state,
      passwordResetCode,
      "lowercase123!",
    );
    expect(weakPasswordResponse2.status).toBe(400);
    const weakPasswordText2 = await weakPasswordResponse2.text();
    expect(weakPasswordText2).toContain("uppercase letter");
  });

  it("should use connection password policy by strategy lookup, not by name", async () => {
    // This test verifies the fix for the bug where reset-password would use default
    // password policy instead of the actual connection's policy.
    //
    // The bug occurred because:
    // 1. Users are created with connection: Strategy.USERNAME_PASSWORD (hardcoded)
    // 2. But the actual connection might have name: USERNAME_PASSWORD_PROVIDER with strategy: Strategy.USERNAME_PASSWORD
    // 3. getPasswordPolicy looked up by connection NAME, not finding the connection
    // 4. This caused default policy (8 chars, uppercase, etc.) to be applied instead
    //
    // The fix: Look up connection by STRATEGY first, then use that connection's policy

    const { u2App, oauthApp, env, getSentEmails } = await getTestServer({
      mockEmail: true,
      testTenantLanguage: "en",
    });
    const oauthClient = testClient(oauthApp, env);

    // Delete the default Username-Password-Authentication connection
    await env.data.connections.remove("tenantId", Strategy.USERNAME_PASSWORD);

    // Create a connection with a DIFFERENT name but same strategy, with lenient password policy
    await env.data.connections.create("tenantId", {
      id: "custom-pwd-conn",
      name: USERNAME_PASSWORD_PROVIDER, // Different name than Strategy.USERNAME_PASSWORD
      strategy: Strategy.USERNAME_PASSWORD, // But same strategy
      options: {
        passwordPolicy: "none", // No complexity requirements
        password_complexity_options: {
          min_length: 6, // Lower than default 8
        },
      },
    });

    // Create a user with connection Strategy.USERNAME_PASSWORD (mimicking the bug scenario)
    // In real code, users often get created with this hardcoded value
    await env.data.users.create("tenantId", {
      email: "policy-test@example.com",
      email_verified: true,
      name: "Policy Test User",
      nickname: "policytest",
      connection: Strategy.USERNAME_PASSWORD, // This doesn't match connection name (username-password)
      provider: USERNAME_PASSWORD_PROVIDER,
      is_social: false,
      user_id: `${USERNAME_PASSWORD_PROVIDER}|policyTest123`,
    });

    // Add a password
    await env.data.passwords.create("tenantId", {
      user_id: `${USERNAME_PASSWORD_PROVIDER}|policyTest123`,
      password: await bcryptjs.hash("OldP@ss123!", 10),
      algorithm: "bcrypt",
    });

    // Start password reset flow
    const authorizeResponse = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        nonce: "nonce",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });

    const location = authorizeResponse.headers.get("location");
    const universalUrl = new URL(`https://example.com${location}`);
    const state = universalUrl.searchParams.get("state");
    if (!state) throw new Error("No state found");

    await u2Screen(u2App, env, "login/identifier").$post({
      query: { state },
      form: { username: "policy-test@example.com" },
    });

    const passwordResetCode = await requestPasswordResetCode(
      { u2App, env, getSentEmails },
      state,
      "policy-test@example.com",
    );

    // This simple password should PASS because the connection has:
    // - passwordPolicy: "none" (no complexity requirements)
    // - min_length: 6
    //
    // If the bug is present (looking up by user.connection name instead of by strategy),
    // this would FAIL because default policy requires 8 chars + uppercase + lowercase + number + special
    const simplePasswordResponse = await submitPasswordReset(
      { u2App, env },
      state,
      passwordResetCode,
      "simple", // 6 chars, no complexity - should pass with policy "none"
    );

    // If this assertion fails with status 400, the bug is back!
    // The error message would say something like "at least 8 characters" or "uppercase letter"
    expect(simplePasswordResponse.status).toBe(302);

    // Verify the new password works
    const authorizeResponse2 = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state2",
        nonce: "nonce2",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });

    const location2 = authorizeResponse2.headers.get("location");
    const universalUrl2 = new URL(`https://example.com${location2}`);
    const state2 = universalUrl2.searchParams.get("state");
    if (!state2) throw new Error("No state found");

    await u2Screen(u2App, env, "login/identifier").$post({
      query: { state: state2 },
      form: { username: "policy-test@example.com" },
    });

    const loginWithNewPassword = await u2Screen(
      u2App,
      env,
      "enter-password",
    ).$post({
      query: { state: state2 },
      form: { password: "simple" },
    });

    expect(loginWithNewPassword.status).toBe(302);
  });

  it("renders the reset screen instead of a JSON error when signups are disabled and the user does not exist", async () => {
    const { u2App, oauthApp, env, getSentEmails } = await getTestServer({
      mockEmail: true,
      testTenantLanguage: "en",
    });
    const oauthClient = testClient(oauthApp, env);

    // Disable signups on the password connection.
    await env.data.connections.update(
      "tenantId",
      "Username-Password-Authentication",
      { options: { disable_signup: true } },
    );

    const authorizeResponse = await oauthClient.authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        nonce: "nonce",
        scope: "openid email profile",
        response_type: AuthorizationResponseType.CODE,
      },
    });
    const location = authorizeResponse.headers.get("location");
    const state = new URL(`https://example.com${location}`).searchParams.get(
      "state",
    );
    if (!state) throw new Error("No state found");

    const response = await u2Screen(u2App, env, "reset-password/request").$post(
      {
        query: { state },
        form: { email: "does-not-exist@example.com" },
      },
    );

    // Previously the signup hook threw JSONHTTPException(400) here, surfacing
    // a raw JSON error on the page. The request should now succeed silently.
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain("Signups are disabled");

    // No reset email should be sent for an account that doesn't exist.
    expect(getSentEmails().length).toBe(0);
  });
});
