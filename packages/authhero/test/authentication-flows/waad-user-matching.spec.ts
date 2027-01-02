import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { testClient } from "hono/testing";
import { AuthorizationResponseType } from "@authhero/adapter-interfaces";
import { getTestServer } from "../helpers/test-server";

/**
 * Microsoft Entra ID (`waad`) logins through the real strategy. Only the call
 * to Microsoft's token endpoint is replaced: the test passes the ID token's
 * claims in the authorization `code`.
 *
 * - A login only matches users of its own connection.
 * - The email/username match applies only when `options.realms` names one
 *   directory (a directory id or a domain) and the token comes from it.
 * - Otherwise the email from Entra is stored as unverified.
 */

type TestServer = Awaited<ReturnType<typeof getTestServer>>;

const DIRECTORY = "8eaef023-2b34-4da1-9baa-8bc8c9d6a490";
const OTHER_DIRECTORY = "72f988bf-86f1-41af-91ab-2d7cd011db47";
const TOKEN_ENDPOINT = "https://login.microsoftonline.com/";

type Claims = Record<string, unknown>;

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

/** The claims of an ID token Entra issues for `directory`. */
function claims(sub: string, email: string, extra: Claims = {}): Claims {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: `https://login.microsoftonline.com/${DIRECTORY}/v2.0`,
    tid: DIRECTORY,
    aud: "client-id",
    iat: now,
    exp: now + 3600,
    sub,
    oid: `oid-${sub}`,
    email,
    ...extra,
  };
}

function idToken(payload: Claims): string {
  return [
    base64url(JSON.stringify({ alg: "RS256", typ: "JWT" })),
    base64url(JSON.stringify(payload)),
    "signature",
  ].join(".");
}

const realFetch = globalThis.fetch;

beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (!request.url.startsWith(TOKEN_ENDPOINT)) {
      return realFetch(input, init);
    }
    const body = new URLSearchParams(await request.text());
    const payload: unknown = JSON.parse(
      Buffer.from(body.get("code") ?? "", "base64url").toString(),
    );
    if (typeof payload !== "object" || payload === null) {
      return new Response("bad code", { status: 400 });
    }
    return Response.json({
      access_token: "upstream-access-token",
      token_type: "Bearer",
      expires_in: 3600,
      id_token: idToken({ ...payload }),
    });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * When set, another request stores this user just before the next
 * transaction (the one that registers a new user), so that insert loses the
 * race on the unique id and email.
 */
let raceWinner:
  | { user_id: string; email: string; connection: string }
  | undefined;
let raced = false;

beforeEach(() => {
  raceWinner = undefined;
  raced = false;
});

async function setup(realms: { a?: string; b?: string } = {}) {
  const server = await getTestServer({
    wrapDataAdapter: (data) => ({
      ...data,
      transaction: async (fn) => {
        const winner = raceWinner;
        if (winner) {
          raceWinner = undefined;
          raced = true;
          await data.users.create("tenantId", {
            ...winner,
            provider: "waad",
            is_social: false,
          });
        }
        return data.transaction(fn);
      },
    }),
  });
  for (const [name, realm] of [
    ["entra-a", realms.a],
    ["entra-b", realms.b],
  ] as const) {
    await server.env.data.connections.create("tenantId", {
      id: name,
      name,
      strategy: "waad",
      options: {
        client_id: "client-id",
        client_secret: "client-secret",
        ...(realm !== undefined ? { realms: realm } : {}),
      },
    });
  }
  return server;
}

/**
 * Signs in through `connection` with an ID token carrying `tokenClaims`.
 * Follows the callback's redirect to `/authorize/resume` and returns that
 * response (or the callback's own response when it doesn't resume).
 */
async function login(
  server: TestServer,
  connection: string,
  tokenClaims: Claims,
) {
  const { oauthApp, env } = server;
  const client = testClient(oauthApp, env);
  const authorize = await client.authorize.$get(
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
  const upstream = new URL(authorize.headers.get("location") ?? "");
  const state = upstream.searchParams.get("state");
  if (!state) {
    throw new Error(`No upstream redirect: ${authorize.status}`);
  }
  const callback = await client.login.callback.$get({
    query: { state, code: base64url(JSON.stringify(tokenClaims)) },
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

function signedInAs(response: Response): string {
  const sub = accessTokenSub(response);
  if (!sub) {
    const location = response.headers.get("location") ?? "";
    throw new Error(
      `Not signed in: ${response.status} ${location.slice(0, 160)}`,
    );
  }
  return sub;
}

/** The login went back to the login page with `access_denied`. */
function expectRefused(response: Response) {
  expect(accessTokenSub(response)).toBeUndefined();
  expect(response.status).toBe(302);
  const location = new URL(
    response.headers.get("location") ?? "",
    "http://localhost",
  );
  expect(location.pathname).toBe("/u/login");
  expect(location.searchParams.get("error")).toBe("access_denied");
}

async function waadUserIds(server: TestServer): Promise<string[]> {
  const { users } = await server.env.data.users.list("tenantId", {
    q: "provider:waad",
  });
  return users.map((u) => u.user_id).sort();
}

async function createWaadUser(
  server: TestServer,
  userId: string,
  connection: string,
  email: string,
  extra: { email_verified?: boolean } = {},
) {
  await server.env.data.users.create("tenantId", {
    user_id: userId,
    email,
    provider: "waad",
    connection,
    is_social: false,
    ...extra,
  });
}

const UNPINNED_REALMS = [
  ["unset", undefined],
  ["empty", ""],
  ["common", "common"],
  ["organizations", " Organizations "],
  ["consumers", "CONSUMERS"],
  ["unrecognized", "not a directory"],
] as const;

describe("waad logins match users of their own connection", () => {
  it("creates waad|{sub} and finds it on the next login", async () => {
    const server = await setup();

    const first = await login(
      server,
      "entra-a",
      claims("sub-1", "one@example.com"),
    );
    expect(signedInAs(first)).toBe("waad|sub-1");
    expect(
      await server.env.data.users.get("tenantId", "waad|sub-1"),
    ).toMatchObject({
      provider: "waad",
      connection: "entra-a",
      email: "one@example.com",
    });

    const second = await login(
      server,
      "entra-a",
      claims("sub-1", "one@example.com"),
    );
    expect(signedInAs(second)).toBe("waad|sub-1");
  });

  it("does not sign in a user of another waad connection with the same subject", async () => {
    const server = await setup({ a: DIRECTORY, b: DIRECTORY });
    await createWaadUser(server, "waad|shared", "entra-a", "a@example.com");

    const response = await login(
      server,
      "entra-b",
      claims("shared", "a@example.com"),
    );

    expectRefused(response);
    const { logs } = await server.env.data.logs.list("tenantId", {
      q: "type:f",
    });
    expect(logs.map((log) => log.description)).toContainEqual(
      expect.stringContaining("entra-b"),
    );
    expect(
      await server.env.data.users.get("tenantId", "waad|shared"),
    ).toMatchObject({ connection: "entra-a", email: "a@example.com" });
  });

  it("does not sign in a user of another waad connection with the same email", async () => {
    const server = await setup({ a: DIRECTORY, b: DIRECTORY });
    await createWaadUser(server, "waad|sub-a", "entra-a", "same@example.com");

    const response = await login(
      server,
      "entra-b",
      claims("sub-b", "same@example.com"),
    );

    expectRefused(response);
    expect(await waadUserIds(server)).toEqual(["waad|sub-a"]);
  });

  it("refuses an empty subject", async () => {
    const server = await setup({ a: DIRECTORY });
    await createWaadUser(server, "waad|existing", "entra-a", "e@example.com");

    const response = await login(
      server,
      "entra-a",
      claims("", "e@example.com"),
    );

    expectRefused(response);
    expect(await waadUserIds(server)).toEqual(["waad|existing"]);
  });

  it("signs a linked identity in as its primary", async () => {
    const server = await setup();
    await server.env.data.users.create("tenantId", {
      user_id: "auth2|primary",
      email: "person@example.com",
      email_verified: false,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
    });
    await createWaadUser(server, "waad|linked", "entra-a", "x@example.com");
    await server.env.data.users.update("tenantId", "waad|linked", {
      linked_to: "auth2|primary",
    });

    const response = await login(
      server,
      "entra-a",
      claims("linked", "x@example.com", { email_verified: true }),
    );

    expect(signedInAs(response)).toBe("auth2|primary");
    // An email this connection does not vouch for does not verify the
    // primary's.
    expect(
      await server.env.data.users.get("tenantId", "auth2|primary"),
    ).toMatchObject({ email_verified: false });
  });
});

describe("waad logins that race", () => {
  it.each([
    ["names a directory", DIRECTORY],
    ["names no directory", undefined],
  ])(
    "signs in the concurrent winner of the same connection when realms %s",
    async (_label, realm) => {
      const server = await setup({ a: realm });
      raceWinner = {
        user_id: "waad|sub-1",
        email: "racer@contoso.com",
        connection: "entra-a",
      };

      const response = await login(
        server,
        "entra-a",
        claims("sub-1", "racer@contoso.com"),
      );

      expect(raced).toBe(true);
      expect(signedInAs(response)).toBe("waad|sub-1");
    },
  );

  it.each([
    ["names a directory", DIRECTORY],
    ["names no directory", undefined],
  ])(
    "does not sign in a winner of another connection when realms %s",
    async (_label, realm) => {
      const server = await setup({ a: realm });
      raceWinner = {
        user_id: "waad|sub-1",
        email: "racer@contoso.com",
        connection: "entra-b",
      };

      const response = await login(
        server,
        "entra-a",
        claims("sub-1", "racer@contoso.com"),
      );

      expect(raced).toBe(true);
      expectRefused(response);
      expect(
        await server.env.data.users.get("tenantId", "waad|sub-1"),
      ).toMatchObject({ connection: "entra-b" });
    },
  );
});

describe("waad email match when the connection names one directory", () => {
  it.each([
    ["a directory id", DIRECTORY],
    ["a directory id in upper case", ` ${DIRECTORY.toUpperCase()} `],
    ["a domain", "contoso.com"],
  ])(
    "finds a user of the same connection by email when realms is %s",
    async (_label, realm) => {
      const server = await setup({ a: realm });
      await createWaadUser(
        server,
        "waad|provisioned",
        "entra-a",
        "user@contoso.com",
        { email_verified: true },
      );

      const response = await login(
        server,
        "entra-a",
        claims("new-sub", "user@contoso.com"),
      );

      expect(signedInAs(response)).toBe("waad|provisioned");
      expect(await waadUserIds(server)).toEqual(["waad|provisioned"]);
    },
  );

  it("does not match by email when the token is from another directory", async () => {
    const server = await setup({ a: DIRECTORY });
    await createWaadUser(
      server,
      "waad|provisioned",
      "entra-a",
      "u@contoso.com",
    );

    const response = await login(
      server,
      "entra-a",
      claims("new-sub", "u@contoso.com", {
        tid: OTHER_DIRECTORY,
        iss: `https://login.microsoftonline.com/${OTHER_DIRECTORY}/v2.0`,
      }),
    );

    expectRefused(response);
    expect(await waadUserIds(server)).toEqual(["waad|provisioned"]);
  });

  it("does not match by email when the issuer is not the token's directory", async () => {
    const server = await setup({ a: "contoso.com" });
    await createWaadUser(
      server,
      "waad|provisioned",
      "entra-a",
      "u@contoso.com",
    );

    const response = await login(
      server,
      "entra-a",
      claims("new-sub", "u@contoso.com", {
        iss: `https://login.microsoftonline.com/${OTHER_DIRECTORY}/v2.0`,
      }),
    );

    expectRefused(response);
  });

  it("does not match by email when the token has no directory id", async () => {
    const server = await setup({ a: "contoso.com" });
    await createWaadUser(
      server,
      "waad|provisioned",
      "entra-a",
      "u@contoso.com",
    );

    const response = await login(
      server,
      "entra-a",
      claims("new-sub", "u@contoso.com", { tid: undefined }),
    );

    expectRefused(response);
  });

  it("keeps email_verified from the token", async () => {
    const server = await setup({ a: DIRECTORY });

    const response = await login(
      server,
      "entra-a",
      claims("sub-1", "v@contoso.com", { email_verified: true }),
    );

    expect(signedInAs(response)).toBe("waad|sub-1");
    expect(
      await server.env.data.users.get("tenantId", "waad|sub-1"),
    ).toMatchObject({ email_verified: true });
  });

  it("stores the email as unverified when xms_edov is false", async () => {
    const server = await setup({ a: DIRECTORY });

    const response = await login(
      server,
      "entra-a",
      claims("sub-1", "v@elsewhere.com", {
        email_verified: true,
        xms_edov: false,
      }),
    );

    expect(signedInAs(response)).toBe("waad|sub-1");
    expect(
      await server.env.data.users.get("tenantId", "waad|sub-1"),
    ).toMatchObject({ email_verified: false });
  });
});

describe.each(UNPINNED_REALMS)(
  "waad with realms %s matches the subject only",
  (_label, realm) => {
    it("does not sign in a user of the same connection by email", async () => {
      const server = await setup({ a: realm });
      await createWaadUser(
        server,
        "waad|provisioned",
        "entra-a",
        "user@contoso.com",
      );

      const response = await login(
        server,
        "entra-a",
        claims("new-sub", "user@contoso.com"),
      );

      expectRefused(response);
      const { logs } = await server.env.data.logs.list("tenantId", {
        q: "type:f",
      });
      expect(logs.map((log) => log.description)).toContainEqual(
        expect.stringContaining("entra-a"),
      );
      expect(await waadUserIds(server)).toEqual(["waad|provisioned"]);
    });

    it("signs in a returning user by subject", async () => {
      const server = await setup({ a: realm });
      await createWaadUser(server, "waad|sub-1", "entra-a", "u@contoso.com");

      const response = await login(
        server,
        "entra-a",
        claims("sub-1", "u@contoso.com"),
      );

      expect(signedInAs(response)).toBe("waad|sub-1");
    });

    it("stores the email as unverified", async () => {
      const server = await setup({ a: realm });

      const response = await login(
        server,
        "entra-a",
        claims("sub-1", "new@contoso.com", { email_verified: true }),
      );

      expect(signedInAs(response)).toBe("waad|sub-1");
      expect(
        await server.env.data.users.get("tenantId", "waad|sub-1"),
      ).toMatchObject({ email_verified: false });
    });

    it("clears email_verified of a returning user", async () => {
      const server = await setup({ a: realm });
      await createWaadUser(server, "waad|sub-1", "entra-a", "u@contoso.com", {
        email_verified: true,
      });

      const response = await login(
        server,
        "entra-a",
        claims("sub-1", "u@contoso.com", { email_verified: true }),
      );

      expect(signedInAs(response)).toBe("waad|sub-1");
      expect(
        await server.env.data.users.get("tenantId", "waad|sub-1"),
      ).toMatchObject({ email_verified: false });
    });

    it("does not link to a user of another provider with the same email", async () => {
      const server = await setup({ a: realm });
      await server.env.data.users.create("tenantId", {
        user_id: "auth2|owner",
        email: "owner@contoso.com",
        email_verified: true,
        provider: "auth2",
        connection: "Username-Password-Authentication",
        is_social: false,
      });

      const response = await login(
        server,
        "entra-a",
        claims("sub-1", "owner@contoso.com", { email_verified: true }),
      );

      expect(signedInAs(response)).toBe("waad|sub-1");
      const created = await server.env.data.users.get("tenantId", "waad|sub-1");
      expect(created?.linked_to).toBeUndefined();
    });
  },
);
