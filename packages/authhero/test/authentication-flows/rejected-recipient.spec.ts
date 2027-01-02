import { describe, expect, it } from "vitest";
import bcryptjs from "bcryptjs";
import { testClient } from "hono/testing";
import {
  AuthorizationResponseType,
  LogTypes,
  Strategy,
} from "@authhero/adapter-interfaces";
import { isRecipientRejection } from "../../src/errors/recipient-rejected-error";
import { getTestServer } from "../helpers/test-server";

const REFUSED = new Error(
  'Mailgun send failed: 400 BAD REQUEST {"message":"to parameter is not a valid address. please check documentation"}',
);
const PASSWORD = "Password1!";
const DOWN = new Error("Mailgun send failed: 503 Service Unavailable");

describe("isRecipientRejection", () => {
  it.each([
    REFUSED.message,
    'Postmark send failed: 422 Unprocessable Entity {"ErrorCode":300,"Message":"Error parsing \'To\': Illegal email address"}',
    'Postmark send failed: 406 {"ErrorCode":406,"Message":"You tried to send to recipient(s) that have been marked as inactive."}',
    'Resend send failed: 422 {"name":"validation_error","message":"Invalid `to` field. The email address needs to follow the format"}',
    "550 5.1.3 Invalid recipient",
    "550 5.1.1 Recipient address rejected: user unknown",
  ])("is true for %s", (message) => {
    expect(isRecipientRejection(new Error(message))).toBe(true);
  });

  it("is true for an error that says so with its code", () => {
    const error = Object.assign(new Error("no"), { code: "invalid_recipient" });
    expect(isRecipientRejection(error)).toBe(true);
    error.message = "550 5.7.1 Recipient rejected";
    expect(isRecipientRejection(error)).toBe(true);
    // An adapter can reject with any value.
    expect(isRecipientRejection({ code: "invalid_recipient" })).toBe(true);
  });

  it.each([{ code: "other" }, {}, null, undefined, REFUSED.message])(
    "is false for %j, which is no error",
    (value) => {
      expect(isRecipientRejection(value)).toBe(false);
    },
  );

  it.each([
    DOWN.message,
    "Mailgun send failed: 401 Unauthorized Invalid private key",
    "Mailgun send failed: 400 from parameter is not a valid address",
    'Resend send failed: 422 {"message":"Invalid `from` field"}',
    "Postmark send failed: 429 Too many requests, invalid recipient",
    "provider down",
    "554 5.7.1 Recipient address rejected: Access denied",
    "550 5.7.1 Recipient address rejected: unauthenticated sender",
    "550 5.7.0 Recipient rejected: daily sending quota exceeded",
  ])("is false for %s", (message) => {
    expect(isRecipientRejection(new Error(message))).toBe(false);
  });
});

describe("an address the mail service refuses", () => {
  async function setup(error: unknown) {
    const server = await getTestServer();
    const { data } = server.env;
    await data.connections.update("tenantId", "email", {
      options: { authentication_method: "code" },
    });
    await data.connections.update("tenantId", Strategy.USERNAME_PASSWORD, {
      strategy: Strategy.USERNAME_PASSWORD,
    });
    if (data.emailService) {
      data.emailService.send = async () => {
        throw error;
      };
    }
    const authorize = (params: Record<string, string> = {}) =>
      testClient(server.oauthApp, server.env).authorize.$get({
        query: {
          client_id: "clientId",
          redirect_uri: "https://example.com/callback",
          state: "state",
          scope: "openid",
          response_type: AuthorizationResponseType.CODE,
          ...params,
        },
      });
    const stateOf = (response: Response) =>
      new URL(
        response.headers.get("location") ?? "",
        "https://example.com",
      ).searchParams.get("state") ?? "";
    const loginState = stateOf(await authorize());
    const post = (screen: string, body: object, state = loginState) =>
      server.u2App.request(
        `/screen/${screen}?state=${state}`,
        {
          method: "POST",
          headers: {
            "tenant-id": "tenantId",
            "content-type": "application/json",
          },
          body: JSON.stringify({ data: body }),
        },
        server.env,
      );
    const start = (email: string) =>
      server.oauthApp.request(
        "/passwordless/start",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_id: "clientId",
            connection: "email",
            email,
            send: "code",
            authParams: {},
          }),
        },
        server.env,
      );
    const changePassword = (email: string) =>
      server.oauthApp.request(
        "/dbconnections/change_password",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_id: "clientId",
            email,
            connection: Strategy.USERNAME_PASSWORD,
          }),
        },
        server.env,
      );
    const createPasswordUser = async (email: string) => {
      await data.users.create("tenantId", {
        user_id: "auth0|owner",
        email,
        email_verified: false,
        provider: "auth0",
        connection: Strategy.USERNAME_PASSWORD,
        is_social: false,
      });
      await data.passwords.create("tenantId", {
        user_id: "auth0|owner",
        password: await bcryptjs.hash(PASSWORD, 4),
        algorithm: "bcrypt",
      });
    };
    const failures = async () => {
      const { logs } = await data.logs.list("tenantId", {
        page: 0,
        per_page: 100,
        include_totals: false,
      });
      return logs.filter(
        ({ type }) => type === LogTypes.FAILED_SENDING_NOTIFICATION,
      );
    };
    return {
      ...server,
      authorize,
      stateOf,
      post,
      start,
      changePassword,
      createPasswordUser,
      failures,
    };
  }

  it.each(["identifier", "login-passwordless-identifier"])(
    "is called invalid on %s, and logged",
    async (screen) => {
      const { post, failures } = await setup(REFUSED);
      const response = await post(screen, { username: "new@example.com" });
      expect(response.status).toBe(400);
      const body = await response.text();
      expect(body).toMatch(/not valid|valid email|invalid/i);
      expect(body).not.toContain("Mailgun");
      expect(await failures()).toHaveLength(1);
    },
  );

  it.each(["identifier", "login-passwordless-identifier"])(
    "is not called invalid on %s with letters outside ASCII",
    async (screen) => {
      const { post, failures } = await setup(REFUSED);
      const response = await post(screen, { username: "néw@example.com" });
      expect(response.status).toBe(200);
      expect((await response.json()).screen.name).toBe("email-otp-challenge");
      // And a resend answers as if the code was sent.
      const resend = await post("email-otp-challenge", { action: "resend" });
      expect(resend.status).toBe(200);
      expect(await failures()).toHaveLength(1);
    },
  );

  it("is called invalid when the adapter rejects with a plain object", async () => {
    const { post, failures } = await setup({ code: "invalid_recipient" });
    const response = await post("identifier", { username: "new@example.com" });
    expect(response.status).toBe(400);
    expect(await failures()).toHaveLength(1);
  });

  it("is not called invalid where the client hides unknown accounts", async () => {
    const { env, post } = await setup(REFUSED);
    await env.data.clients.update("tenantId", "clientId", {
      hide_sign_up_disabled_error: true,
    });
    const response = await post("identifier", { username: "foo@example.com" });
    expect(response.status).toBe(200);
  });

  it("gets the usual page on forgot password", async () => {
    const { post, failures } = await setup(REFUSED);
    const response = await post("forgot-password", {
      email: "new@example.com",
    });
    expect(response.status).toBe(200);
    expect(await failures()).toHaveLength(1);
    const resend = await post("reset-password-code", { action: "resend" });
    expect(resend.status).toBe(200);
  });

  it("gets a 400 from /passwordless/start", async () => {
    const { start } = await setup(REFUSED);
    expect((await start("new@example.com")).status).toBe(400);
    expect((await start("néw@example.com")).status).toBe(200);
  });

  it("does not change other failures", async () => {
    const { post, start } = await setup(DOWN);
    expect(
      (await post("identifier", { username: "new@example.com" })).status,
    ).toBe(500);
    expect(
      (await post("forgot-password", { email: "new@example.com" })).status,
    ).toBe(500);
    expect((await start("néw@example.com")).status).toBe(500);
  });

  const PLAIN = "owner@example.com";
  const ACCENT = "ówner@example.com";

  it.each([
    ["refused", REFUSED, PLAIN, 400],
    ["refused, with letters outside ASCII", REFUSED, ACCENT, 200],
    ["not reached", DOWN, ACCENT, 500],
  ] as const)(
    "on the password page, log in with a code: %s",
    async (_, error, email, status) => {
      const { env, post, createPasswordUser, failures } = await setup(error);
      await env.data.clientConnections.updateByClient("tenantId", "clientId", [
        Strategy.USERNAME_PASSWORD,
        "email",
      ]);
      await env.data.promptSettings.set("tenantId", { identifier_first: true });
      await createPasswordUser(email);
      await post("identifier", {
        username: email,
        login_selection: "password",
      });
      expect(await failures()).toHaveLength(0);

      const response = await post("enter-password", { "send-code": "true" });
      expect(response.status).toBe(status);
      expect(await failures()).toHaveLength(1);
      const body = await response.text();
      expect(body).not.toContain("Mailgun");
      if (status === 400) expect(body).toMatch(/invalid/i);
      if (status === 200) expect(body).toContain("email-otp-challenge");
    },
  );

  it("is called invalid for a login_hint", async () => {
    const { authorize, failures } = await setup(REFUSED);
    const response = await authorize({
      connection: "email",
      login_hint: PLAIN,
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Invalid email address");
    expect(await failures()).toHaveLength(1);
  });

  it("gets the usual page for a login_hint with letters outside ASCII", async () => {
    const { authorize, stateOf, post, failures } = await setup(REFUSED);
    const response = await authorize({
      connection: "email",
      login_hint: ACCENT,
    });
    expect(response.status).toBe(302);
    expect(await failures()).toHaveLength(1);
    const resend = await post(
      "email-otp-challenge",
      { action: "resend" },
      stateOf(response),
    );
    expect(resend.status).toBe(200);
  });

  it("does not hide an outage for a login_hint", async () => {
    const { authorize } = await setup(DOWN);
    const response = await authorize({
      connection: "email",
      login_hint: ACCENT,
    });
    expect(response.status).toBe(500);
  });

  it.each([PLAIN, ACCENT])(
    "gets the answer of an unknown address from /dbconnections/change_password (%s)",
    async (email) => {
      const { changePassword, createPasswordUser, failures } =
        await setup(REFUSED);
      await createPasswordUser(email);
      const response = await changePassword(email);
      expect(await failures()).toHaveLength(1);
      const unknown = await changePassword(`x${email}`);
      expect(response.status).toBe(200);
      expect(unknown.status).toBe(200);
      expect(await response.text()).toBe(await unknown.text());
    },
  );

  it("does not hide an outage from /dbconnections/change_password", async () => {
    const { changePassword, createPasswordUser } = await setup(DOWN);
    await createPasswordUser(ACCENT);
    expect((await changePassword(ACCENT)).status).toBe(500);
  });

  // The password was right, so the answer gives nothing away.
  it.each([PLAIN, ACCENT])(
    "is called invalid for the verification code at login (%s)",
    async (email) => {
      const { env, post, createPasswordUser, failures } = await setup(REFUSED);
      await env.data.clients.update("tenantId", "clientId", {
        client_metadata: { email_validation: "enforced" },
      });
      await createPasswordUser(email);
      await post("identifier", {
        username: email,
        login_selection: "password",
      });
      const response = await post("enter-password", { password: PASSWORD });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("Invalid email address");
      expect(await failures()).toHaveLength(1);
    },
  );
});
