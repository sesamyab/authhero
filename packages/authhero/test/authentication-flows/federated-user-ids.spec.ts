import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import { AuthorizationResponseType } from "@authhero/adapter-interfaces";
import { getTestServer } from "../helpers/test-server";
import { mockStrategy } from "../helpers/mock-strategy";

/**
 * As in Auth0, the user id of an `oidc`, `okta` or `oauth2` connection
 * includes the connection: `{strategy}|{connection}|{sub}`. A subject is only
 * unique within the identity provider that issued it, so a login matches users
 * of its own connection only. Users created before the connection was part of
 * the id keep their `{strategy}|{sub}` id.
 */

type TestServer = Awaited<ReturnType<typeof getTestServer>>;

const STRATEGIES = ["oidc", "okta", "oauth2"] as const;

async function setup(strategy: string) {
  const server = await getTestServer();
  const { env } = server;
  // The mock handler stands in for the real strategy, so the login flow runs
  // exactly as for a real `oidc` / `okta` / `oauth2` connection.
  env.STRATEGIES = { ...env.STRATEGIES, [strategy]: mockStrategy };
  for (const name of ["partner-a", "partner-b"]) {
    await env.data.connections.create("tenantId", {
      id: name,
      name,
      strategy,
      options: { client_id: "id", client_secret: "secret" },
    });
  }
  return server;
}

/**
 * Signs in through `connection`; the mock strategy decodes `code`. Follows the
 * callback's redirect to `/authorize/resume` and returns that response.
 */
async function login(server: TestServer, connection: string, code: string) {
  const { oauthApp, env } = server;
  const client = testClient(oauthApp, env);
  // The mock strategy always uses the state `code`; drop the previous
  // login's so this one starts its own.
  await env.data.codes.remove("tenantId", "code");
  await client.authorize.$get(
    {
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        connection,
        response_type: AuthorizationResponseType.TOKEN_ID_TOKEN,
      },
    },
    { headers: { origin: "https://example.com" } },
  );
  const callback = await client.login.callback.$get({
    query: { state: "code", code },
  });
  const location = callback.headers.get("location") ?? "";
  if (callback.status !== 302 || !location.startsWith("/authorize/resume")) {
    return callback;
  }
  return oauthApp.request(
    location,
    { headers: { "tenant-id": "tenantId" } },
    env,
  );
}

function accessTokenSub(response: Response): string | undefined {
  const location = response.headers.get("location");
  if (response.status !== 302 || !location) return undefined;
  const url = new URL(location, "http://localhost");
  const token = new URLSearchParams(url.hash.slice(1)).get("access_token");
  if (!token) return undefined;
  const payload: unknown = JSON.parse(
    Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
  );
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("sub" in payload) ||
    typeof payload.sub !== "string"
  ) {
    return undefined;
  }
  return payload.sub;
}

/** The `sub` of the access token a successful login redirected with. */
function signedInAs(response: Response): string {
  const sub = accessTokenSub(response);
  if (!sub) {
    const location = response.headers.get("location") ?? "";
    throw new Error(
      `Not signed in: ${response.status} ${location.slice(0, 120)}`,
    );
  }
  return sub;
}

function isSignedIn(response: Response): boolean {
  return accessTokenSub(response) !== undefined;
}

describe.each(STRATEGIES)("%s user ids include the connection", (strategy) => {
  it("creates {strategy}|{connection}|{sub} and finds it on the next login", async () => {
    const server = await setup(strategy);

    const first = await login(
      server,
      "partner-a",
      "unverified:sub-1:one@example.com",
    );
    expect(signedInAs(first)).toBe(`${strategy}|partner-a|sub-1`);

    const user = await server.env.data.users.get(
      "tenantId",
      `${strategy}|partner-a|sub-1`,
    );
    expect(user).toMatchObject({
      provider: strategy,
      connection: "partner-a",
      email: "one@example.com",
    });
    expect(user?.identities?.[0]).toMatchObject({
      provider: strategy,
      connection: "partner-a",
      user_id: "partner-a|sub-1",
    });

    const second = await login(
      server,
      "partner-a",
      "unverified:sub-1:one@example.com",
    );
    expect(signedInAs(second)).toBe(`${strategy}|partner-a|sub-1`);
  });

  it("does not reuse another connection's user with the same subject", async () => {
    const server = await setup(strategy);
    await server.env.data.users.create("tenantId", {
      user_id: `${strategy}|shared-sub`,
      email: "a-user@example.com",
      provider: strategy,
      connection: "partner-a",
      is_social: false,
    });

    const response = await login(
      server,
      "partner-b",
      "unverified:shared-sub:b-user@example.com",
    );

    expect(signedInAs(response)).toBe(`${strategy}|partner-b|shared-sub`);
    const stored = await server.env.data.users.get(
      "tenantId",
      `${strategy}|partner-b|shared-sub`,
    );
    expect(stored).toMatchObject({
      connection: "partner-b",
      email: "b-user@example.com",
    });
  });

  it("does not reuse another connection's user with the same email", async () => {
    const server = await setup(strategy);
    await server.env.data.users.create("tenantId", {
      user_id: `${strategy}|partner-a|sub-a`,
      email: "same@example.com",
      provider: strategy,
      connection: "partner-a",
      is_social: false,
    });

    const response = await login(
      server,
      "partner-b",
      "unverified:sub-b:same@example.com",
    );

    // Email is unique per provider in the users table, so the second
    // connection cannot store its own user with this email yet: the login is
    // refused rather than signed in as partner-a's user.
    expect(isSignedIn(response)).toBe(false);
    expect(response.status).toBe(302);
    const location = new URL(
      response.headers.get("location") ?? "",
      "http://localhost",
    );
    expect(location.pathname).toBe("/u/login");
    expect(location.searchParams.get("error")).toBe("access_denied");
    const { logs } = await server.env.data.logs.list("tenantId", {
      q: "type:f",
    });
    const { users } = await server.env.data.users.list("tenantId", {
      q: `provider:${strategy}`,
    });
    expect(users.map((u) => u.user_id)).toEqual([
      `${strategy}|partner-a|sub-a`,
    ]);
    expect(logs).toContainEqual(
      expect.objectContaining({
        connection: "partner-b",
        description: expect.stringContaining(
          `user ${strategy}|partner-a|sub-a of connection partner-a`,
        ),
      }),
    );
  });

  it("signs in through the second connection once its user is linked", async () => {
    const server = await setup(strategy);
    const { env } = server;
    await env.data.users.create("tenantId", {
      user_id: `${strategy}|partner-a|sub-a`,
      email: "same@example.com",
      provider: strategy,
      connection: "partner-a",
      is_social: false,
    });
    // What an administrator does after the refused sign-in: create the
    // partner-b user without the email and link it.
    await env.data.users.create("tenantId", {
      user_id: `${strategy}|partner-b|sub-b`,
      provider: strategy,
      connection: "partner-b",
      is_social: false,
      linked_to: `${strategy}|partner-a|sub-a`,
    });

    const response = await login(
      server,
      "partner-b",
      "unverified:sub-b:same@example.com",
    );

    expect(signedInAs(response)).toBe(`${strategy}|partner-a|sub-a`);
  });

  it("keeps the {strategy}|{sub} id of an existing user of the same connection", async () => {
    const server = await setup(strategy);
    await server.env.data.users.create("tenantId", {
      user_id: `${strategy}|legacy-sub`,
      email: "legacy@example.com",
      provider: strategy,
      connection: "partner-a",
      is_social: false,
    });

    const response = await login(
      server,
      "partner-a",
      "unverified:legacy-sub:legacy@example.com",
    );

    expect(signedInAs(response)).toBe(`${strategy}|legacy-sub`);
    expect(
      await server.env.data.users.get(
        "tenantId",
        `${strategy}|partner-a|legacy-sub`,
      ),
    ).toBeNull();
  });

  it("does not give a subject that starts with the connection name another subject's user", async () => {
    const server = await setup(strategy);
    await server.env.data.users.create("tenantId", {
      user_id: `${strategy}|partner-a|x`,
      email: "x@example.com",
      provider: strategy,
      connection: "partner-a",
      is_social: false,
    });

    const response = await login(
      server,
      "partner-a",
      "unverified:partner-a|x:prefixed@example.com",
    );

    expect(signedInAs(response)).toBe(`${strategy}|partner-a|partner-a|x`);
  });

  it("finds a user of the same connection by email when the id differs", async () => {
    const server = await setup(strategy);
    // e.g. provisioned ahead of the first login
    await server.env.data.users.create("tenantId", {
      user_id: `${strategy}|provisioned`,
      email: "provisioned@example.com",
      email_verified: true,
      provider: strategy,
      connection: "partner-a",
      is_social: false,
    });

    const response = await login(
      server,
      "partner-a",
      "unverified:new-sub:provisioned@example.com",
    );

    expect(signedInAs(response)).toBe(`${strategy}|provisioned`);
  });

  it("signs a linked identity in as its primary on another connection", async () => {
    const server = await setup(strategy);
    const { env } = server;
    await env.data.users.create("tenantId", {
      user_id: `${strategy}|partner-a|primary-sub`,
      email: "primary@example.com",
      provider: strategy,
      connection: "partner-a",
      is_social: false,
    });
    await env.data.users.create("tenantId", {
      user_id: `${strategy}|partner-b|secondary-sub`,
      email: "secondary@example.com",
      provider: strategy,
      connection: "partner-b",
      is_social: false,
      linked_to: `${strategy}|partner-a|primary-sub`,
    });
    await env.data.users.create("tenantId", {
      user_id: `${strategy}|legacy-secondary`,
      email: "legacy-secondary@example.com",
      provider: strategy,
      connection: "partner-b",
      is_social: false,
      linked_to: `${strategy}|partner-a|primary-sub`,
    });

    const viaNewId = await login(
      server,
      "partner-b",
      "unverified:secondary-sub:secondary@example.com",
    );
    expect(signedInAs(viaNewId)).toBe(`${strategy}|partner-a|primary-sub`);

    const viaLegacyId = await login(
      server,
      "partner-b",
      "unverified:legacy-secondary:legacy-secondary@example.com",
    );
    expect(signedInAs(viaLegacyId)).toBe(`${strategy}|partner-a|primary-sub`);
  });

  it("refuses the sign-in when a user without a connection has the email", async () => {
    const server = await setup(strategy);
    await server.env.data.users.create("tenantId", {
      user_id: `${strategy}|orphan-sub`,
      email: "orphan@example.com",
      provider: strategy,
      connection: "",
      is_social: false,
    });

    const response = await login(
      server,
      "partner-a",
      "unverified:orphan-sub:orphan@example.com",
    );

    expect(isSignedIn(response)).toBe(false);
    expect(response.headers.get("location")).toContain("error=access_denied");
  });

  it.each(["", "  "])(
    "requires a subject from the identity provider (%j)",
    async (sub) => {
      const server = await setup(strategy);

      const response = await login(
        server,
        "partner-a",
        `unverified:${sub}:nosub@example.com`,
      );

      expect(isSignedIn(response)).toBe(false);
      expect(response.headers.get("location")).toContain("error=access_denied");
      const { users } = await server.env.data.users.list("tenantId", {
        q: `provider:${strategy}`,
      });
      expect(users).toHaveLength(0);
    },
  );

  it.each([
    ["no connection", ""],
    ["a connection that no longer exists", "retired-partner"],
  ])(
    "does not match a {strategy}|{sub} user with %s",
    async (_label, storedConnection) => {
      const server = await setup(strategy);
      await server.env.data.users.create("tenantId", {
        user_id: `${strategy}|orphan-sub`,
        provider: strategy,
        connection: storedConnection,
        is_social: false,
      });

      const response = await login(
        server,
        "partner-a",
        "unverified:orphan-sub:",
      );

      expect(signedInAs(response)).toBe(`${strategy}|partner-a|orphan-sub`);
    },
  );
});
