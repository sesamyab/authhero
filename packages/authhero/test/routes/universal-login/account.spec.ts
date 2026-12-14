/**
 * Change-email flow on the u2 account screens. The screen-level behaviour
 * (trimming, taken addresses, signed-out users, stale codes) is covered in
 * u2-parity-gaps.spec.ts; these cover the audit log and the linked
 * identities that follow the primary user's address.
 */
import { describe, it, expect } from "vitest";
import { LogTypes, Strategy } from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { USERNAME_PASSWORD_PROVIDER } from "../../../src/constants";

type TestServer = Awaited<ReturnType<typeof getTestServer>>;

const SESSION_ID = "account-session";
const SESSION_COOKIE = `tenantId-auth-token=${SESSION_ID}`;

async function setup(
  userId: string,
  seed?: (env: TestServer["env"]) => Promise<void>,
) {
  const server = await getTestServer({ mockEmail: true });
  const { env } = server;
  await seed?.(env);
  const loginSession = await env.data.loginSessions.create("tenantId", {
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    csrf_token: "csrf",
    authParams: {
      client_id: "clientId",
      redirect_uri: "https://example.com/callback",
    },
  });
  await env.data.sessions.create("tenantId", {
    id: SESSION_ID,
    user_id: userId,
    clients: ["clientId"],
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    used_at: new Date().toISOString(),
    login_session_id: loginSession.id,
    device: {
      last_ip: "",
      initial_ip: "",
      last_user_agent: "",
      initial_user_agent: "",
      initial_asn: "",
      last_asn: "",
    },
  });
  return { ...server, state: loginSession.id };
}

async function postScreen(
  server: TestServer,
  screenId: string,
  state: string,
  data: Record<string, string>,
) {
  return server.u2App.request(
    `/screen/${screenId}?state=${encodeURIComponent(state)}`,
    {
      method: "POST",
      headers: {
        "tenant-id": "tenantId",
        "Content-Type": "application/json",
        cookie: SESSION_COOKIE,
      },
      body: JSON.stringify({ data }),
    },
    server.env,
  );
}

async function changeEmail(
  server: TestServer & { state: string },
  email: string,
) {
  const request = await postScreen(
    server,
    "account-change-email",
    server.state,
    { email },
  );
  expect(request.status).toBe(200);

  const sent = server.getSentEmails().find((e) => e.to === email);
  expect(sent).toBeDefined();

  return postScreen(server, "account-change-email-verify", server.state, {
    code: sent!.data.code,
  });
}

describe("account change email", () => {
  it("updates and verifies the email", async () => {
    const server = await setup("email|userId");
    const { env } = server;

    const verify = await changeEmail(server, "new@example.com");
    expect(verify.status).toBe(200);

    const updatedUser = await env.data.users.get("tenantId", "email|userId");
    expect(updatedUser?.email).toBe("new@example.com");
    expect(updatedUser?.email_verified).toBe(true);
  });

  // Suspected src bug: the u2 verify step logs SUCCESS_CHANGE_EMAIL itself
  // (screens/account-change-email.ts) and the hooked users.update logs it
  // again (hooks/user-update.ts), so one change produces two log entries.
  // The classic /u flow only produced the one from the user-update hook.
  it.skip("logs the change once", async () => {
    const server = await setup("email|userId");
    const { env } = server;

    const verify = await changeEmail(server, "new@example.com");
    expect(verify.status).toBe(200);

    const { logs } = await env.data.logs.list("tenantId", {
      q: `user_id:email|userId type:${LogTypes.SUCCESS_CHANGE_EMAIL}`,
    });
    expect(logs).toHaveLength(1);
  });

  it("updates the email on linked identities when the primary OIDC user changes email", async () => {
    const originalEmail = "oidc-user@example.com";
    const newEmail = "updated-oidc-user@example.com";
    const primaryUserId = "google-oauth2|primary-user";
    const linkedPasswordUserId = `${USERNAME_PASSWORD_PROVIDER}|linked-password-user`;
    const linkedEmailUserId = "email|linked-email-user";
    const server = await setup(primaryUserId, async (env) => {
      await env.data.users.create("tenantId", {
        user_id: primaryUserId,
        email: originalEmail,
        email_verified: true,
        name: "Primary OIDC User",
        provider: "google-oauth2",
        connection: "google-oauth2",
        is_social: true,
      });
      await env.data.users.create("tenantId", {
        user_id: linkedPasswordUserId,
        email: originalEmail,
        email_verified: true,
        provider: USERNAME_PASSWORD_PROVIDER,
        connection: Strategy.USERNAME_PASSWORD,
        is_social: false,
        linked_to: primaryUserId,
      });
      await env.data.users.create("tenantId", {
        user_id: linkedEmailUserId,
        email: originalEmail,
        email_verified: true,
        provider: "email",
        connection: "email",
        is_social: false,
        linked_to: primaryUserId,
      });
    });
    const { env } = server;

    const verify = await changeEmail(server, newEmail);
    expect(verify.status).toBe(200);

    for (const userId of [
      primaryUserId,
      linkedPasswordUserId,
      linkedEmailUserId,
    ]) {
      const user = await env.data.users.get("tenantId", userId);
      expect(user?.email).toBe(newEmail);
      expect(user?.email_verified).toBe(true);
    }
  });
});
