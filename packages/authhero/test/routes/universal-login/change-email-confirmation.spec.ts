/**
 * The change-email confirmation mid-login (form hook continuation) must not
 * complete the login itself; /u2/continue does. Where the confirmation links
 * to (account hub, application, continue) is covered in u2-parity-gaps.
 */
import { describe, it, expect } from "vitest";
import { getTestServer } from "../../helpers/test-server";
import { createSessions } from "../../helpers/create-session";
import {
  AuthorizationResponseType,
  LoginSessionState,
} from "@authhero/adapter-interfaces";

async function setupContinuation() {
  const server = await getTestServer({ mockEmail: true });
  const { env } = server;
  const { loginSession, session } = await createSessions(env.data);

  const continuationReturnUrl = `/u2/continue?state=${encodeURIComponent(loginSession.id)}`;
  await env.data.loginSessions.update("tenantId", loginSession.id, {
    state: LoginSessionState.AWAITING_CONTINUATION,
    state_data: JSON.stringify({
      continuationScope: ["change-email"],
      continuationReturnUrl,
    }),
    user_id: "email|userId",
    session_id: session.id,
    authParams: {
      client_id: "clientId",
      redirect_uri: "https://example.com/callback",
      response_type: AuthorizationResponseType.CODE,
      scope: "openid",
    },
  });

  return { ...server, state: loginSession.id, continuationReturnUrl };
}

async function postScreen(
  server: Awaited<ReturnType<typeof setupContinuation>>,
  screenId: string,
  data: Record<string, string>,
) {
  return server.u2App.request(
    `/screen/${screenId}?state=${encodeURIComponent(server.state)}`,
    {
      method: "POST",
      headers: { "tenant-id": "tenantId", "Content-Type": "application/json" },
      body: JSON.stringify({ data }),
    },
    server.env,
  );
}

describe("change-email confirmation mid-login", () => {
  it("leaves the continuation to /u2/continue, which completes the login", async () => {
    const server = await setupContinuation();
    const { env, state, continuationReturnUrl } = server;

    const request = await postScreen(server, "account-change-email", {
      email: "newemail@example.com",
    });
    expect(request.status).toBe(200);
    const code = server.getSentEmails().at(-1)?.data.code as string;
    expect(code).toBeTruthy();

    const verify = await postScreen(server, "account-change-email-verify", {
      code,
    });
    expect(verify.status).toBe(200);

    // The confirmation links to the continuation return URL...
    const confirmation = await server.u2App.request(
      `/screen/account-change-email-verify?state=${encodeURIComponent(state)}`,
      { headers: { "tenant-id": "tenantId" } },
      env,
    );
    expect(confirmation.status).toBe(200);
    expect(JSON.stringify(await confirmation.json())).toContain(
      continuationReturnUrl,
    );

    // ...but leaves the login session awaiting the continuation
    const loginSessionMid = await env.data.loginSessions.get("tenantId", state);
    expect(loginSessionMid?.state).toBe(
      LoginSessionState.AWAITING_CONTINUATION,
    );
    const stateData = JSON.parse(loginSessionMid!.state_data!);
    expect(stateData.continuationScope).toEqual(["change-email"]);
    expect(stateData.continuationReturnUrl).toBe(continuationReturnUrl);

    const continueResponse = await server.u2App.request(
      `/continue?state=${encodeURIComponent(state)}`,
      { headers: { "tenant-id": "tenantId" } },
      env,
    );
    expect(continueResponse.status).toBe(302);
    const location = continueResponse.headers.get("location");
    expect(location).toContain("https://example.com/callback");
    expect(location).toContain("code=");

    const loginSessionAfter = await env.data.loginSessions.get(
      "tenantId",
      state,
    );
    expect(loginSessionAfter?.state).toBe(LoginSessionState.COMPLETED);
  });

  it("returns 400 when the login session doesn't exist", async () => {
    const server = await getTestServer();
    const { session } = await createSessions(server.env.data);

    const response = await server.u2App.request(
      `/screen/account-change-email-verify?state=non-existent-state`,
      {
        headers: {
          "tenant-id": "tenantId",
          cookie: `tenantId-auth-token=${session.id}`,
        },
      },
      server.env,
    );
    expect(response.status).toBe(400);
  });
});
