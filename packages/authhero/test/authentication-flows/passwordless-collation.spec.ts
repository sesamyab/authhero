import { testClient } from "hono/testing";
import { describe, expect, it } from "vitest";
import { parseJWT } from "../../src/utils/jwt";
import { getTestServer, TestServer } from "../helpers/test-server";

async function codeLogin(server: TestServer, email: string) {
  const { oauthApp, env } = server;
  const start = await testClient(oauthApp, env).passwordless.start.$post(
    {
      json: {
        client_id: "clientId",
        connection: "email",
        email,
        send: "code",
        authParams: {},
      },
    },
    { headers: { "x-real-ip": "1.2.3.4" } },
  );
  expect(start.status).toBe(200);
  return oauthApp.request(
    "/oauth/token",
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "http://auth0.com/oauth/grant-type/passwordless/otp",
        client_id: "clientId",
        realm: "email",
        username: email,
        otp: server.getSentEmails().at(-1).data.code,
      }).toString(),
    },
    env,
  );
}

async function subject(response: Response) {
  const body: { access_token: string } = await response.json();
  return parseJWT(body.access_token)?.payload.sub;
}

/** A server with one user, `anna@example.com` unless given otherwise. */
async function serverWithUser(provider: string, email = "anna@example.com") {
  const server = await getTestServer({ mysqlLikeCollation: true });
  await server.env.data.users.create("tenantId", {
    user_id: `${provider}|anna`,
    email,
    email_verified: true,
    provider,
    connection: provider,
    is_social: false,
  });
  return server;
}

describe("email code login with a collation like MySQL's", () => {
  it("signs in the user with that address, also if stored in another case", async () => {
    const server = await serverWithUser("email", "Anna@Example.com");
    const response = await codeLogin(server, "anna@example.com");
    expect(response.status).toBe(200);
    expect(await subject(response)).toBe("email|anna");
  });

  it("gives another address its own user", async () => {
    const server = await serverWithUser("auth0");
    const response = await codeLogin(server, "anna@exämple.com");
    expect(response.status).toBe(200);
    const sub = await subject(response);
    expect(sub).toMatch(/^email\|/);
    const user = await server.env.data.users.get("tenantId", String(sub));
    expect(user).toMatchObject({ email: "anna@exämple.com" });
    expect(user?.identities).toHaveLength(1);
  });

  it("answers 409 when the unique index doesn't allow that user", async () => {
    const server = await serverWithUser("email");
    const response = await codeLogin(server, "anna@exämple.com");
    expect(response.status).toBe(409);
  });
});
