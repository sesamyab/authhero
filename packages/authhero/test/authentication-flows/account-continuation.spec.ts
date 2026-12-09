import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import { getTestServer } from "../helpers/test-server";
import { codeRecipientState } from "../../src/helpers/code-recipient";
import { accountLoginSessionScreen } from "../../src/helpers/account-state";

/**
 * A user without a session who opens `GET /account` is sent to log in. Once
 * they have, they must land on the account screen the link asked for
 * (screen_hint), not be sent to redirect_url as if it were an OAuth callback.
 */
describe("account flow login continuation", () => {
  async function startColdAccountFlow(screenHint?: "change-email") {
    const { oauthApp, universalApp, env } = await getTestServer({
      mockEmail: true,
    });
    const oauthClient = testClient(oauthApp, env);

    const response = await oauthClient.account.$get({
      query: {
        client_id: "clientId",
        redirect_url: "https://example.com/callback",
        login_hint: "reader@example.com",
        ...(screenHint ? { screen_hint: screenHint } : {}),
      },
    });
    expect(response.status).toBe(302);
    const loginUrl = new URL(
      response.headers.get("location")!,
      "http://localhost",
    );
    expect(loginUrl.pathname).toContain("/login/identifier");
    const state = loginUrl.searchParams.get("state")!;

    // The user submitted their email on the login screen and got a code.
    await env.data.codes.create("tenantId", {
      code_id: "123456",
      code_type: "otp",
      login_id: state,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      state: codeRecipientState("reader@example.com"),
    });

    return { universalClient: testClient(universalApp, env), env, state };
  }

  it("opens the change-email screen after the login", async () => {
    const { universalClient, env, state } =
      await startColdAccountFlow("change-email");

    const response = await universalClient.login["email-otp-challenge"].$post({
      query: { state },
      form: { code: "123456" },
    });

    expect(response.status).toBe(302);
    const url = new URL(response.headers.get("location")!, "http://localhost");
    expect(url.pathname).toBe("/u2/account/change-email");
    expect(url.searchParams.get("state")).toBe(state);
    // The account screens read the user from the session cookie.
    expect(response.headers.get("set-cookie")).toBeTruthy();

    // Not completed as an OAuth request: no code went to redirect_url.
    const after = await env.data.loginSessions.get("tenantId", state);
    expect(after?.state).not.toBe("completed");
    expect(after?.session_id).toBeTruthy();
    expect(after?.authParams.redirect_uri).toBe("https://example.com/callback");
  });

  it("opens the account page when no screen_hint was given", async () => {
    const { universalClient, state } = await startColdAccountFlow();

    const response = await universalClient.login["email-otp-challenge"].$post({
      query: { state },
      form: { code: "123456" },
    });

    expect(response.status).toBe(302);
    const url = new URL(response.headers.get("location")!, "http://localhost");
    expect(url.pathname).toBe("/u2/account");
    expect(url.searchParams.get("state")).toBe(state);
  });
});

describe("account flow social login continuation", () => {
  it("opens the change-email screen after a social login", async () => {
    const { oauthApp, env } = await getTestServer();
    const oauthClient = testClient(oauthApp, env);

    const accountResponse = await oauthClient.account.$get({
      query: {
        client_id: "clientId",
        redirect_url: "https://example.com/callback",
        screen_hint: "change-email",
      },
    });
    const state = new URL(
      accountResponse.headers.get("location")!,
      "http://localhost",
    ).searchParams.get("state")!;

    // What the login widget's social button sends: no response_type, since
    // the account login session has none.
    const authorizeResponse = await oauthClient.authorize.$get(
      {
        query: {
          client_id: "clientId",
          connection: "mock-strategy",
          state,
          redirect_uri: "https://example.com/callback",
        },
      },
      { headers: { origin: "https://example.com" } },
    );
    expect(authorizeResponse.status).toBe(302);
    expect(authorizeResponse.headers.get("location")).not.toContain("error=");

    const callbackResponse = await oauthClient.login.callback.$get({
      query: { state: "code", code: "entra-mismatch" },
    });
    expect(callbackResponse.status).toBe(302);
    const resumeUrl = new URL(
      callbackResponse.headers.get("location")!,
      "http://localhost",
    );
    expect(resumeUrl.pathname).toBe("/authorize/resume");

    const resumeResponse = await oauthApp.request(
      `/authorize/resume?state=${encodeURIComponent(state)}`,
      { method: "GET" },
      env,
    );
    expect(resumeResponse.status).toBe(302);
    const finalUrl = new URL(
      resumeResponse.headers.get("location")!,
      "http://localhost",
    );
    expect(finalUrl.pathname).toBe("/u2/account/change-email");
    expect(finalUrl.searchParams.get("state")).toBe(state);
  });
});

describe("accountLoginSessionScreen", () => {
  it("reads the screen from state_data.account", () => {
    expect(
      accountLoginSessionScreen(
        JSON.stringify({ account: { screen: "change-email" } }),
      ),
    ).toBe("change-email");
  });

  it("returns undefined for other login sessions", () => {
    expect(accountLoginSessionScreen(undefined)).toBeUndefined();
    expect(accountLoginSessionScreen("")).toBeUndefined();
    expect(
      accountLoginSessionScreen(JSON.stringify({ connect: { domain: "x" } })),
    ).toBeUndefined();
    expect(accountLoginSessionScreen("{not json")).toBeUndefined();
  });
});
