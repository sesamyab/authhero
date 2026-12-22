import { describe, it, expect, vi } from "vitest";
import {
  LogTypes,
  RateLimitAdapter,
  TokenExchangeProfileInsert,
} from "@authhero/adapter-interfaces";
import { signJWT, parseJWT } from "../../src/utils/jwt";
import { LocalCodeExecutor } from "../../src/hooks/code-executor/local";
import { getAdminToken } from "../helpers/token";
import { mockStrategy } from "../helpers/mock-strategy";
import { getTestServer } from "../helpers/test-server";

const TENANT_ID = "tenantId";
const ISSUER = "http://localhost:3000/";
const TOKEN_ENDPOINT = "http://localhost:3000/oauth/token";
const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
const SUBJECT_TOKEN_TYPE = "urn:acme:session-token";
const CUSTOMER_ISSUER = "https://app.acme.test";

const CLIENT_ID = "cte-client";
const CLIENT_SECRET = "cte-secret";

type Env = Awaited<ReturnType<typeof getTestServer>>["env"];
type OauthApp = Awaited<ReturnType<typeof getTestServer>>["oauthApp"];

interface TokenBody {
  access_token?: string;
  id_token?: string;
  refresh_token?: string;
  issued_token_type?: string;
  error?: string;
  error_description?: string;
}

async function generateKeypair(kid = "acme-key") {
  const keys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256",
      publicExponent: new Uint8Array([1, 0, 1]),
      modulusLength: 2048,
    },
    true,
    ["sign", "verify"],
  );
  const privateKey = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
  const publicJwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  return {
    privateKey,
    kid,
    jwk: {
      kty: "RSA" as const,
      n: publicJwk.n,
      e: publicJwk.e,
      kid,
      alg: "RS256" as const,
      use: "sig" as const,
    },
  };
}

type Keypair = Awaited<ReturnType<typeof generateKeypair>>;

async function signSubjectToken(
  keypair: Keypair,
  claims: Record<string, unknown> = {},
  options: { expiresInSeconds?: number } = {},
): Promise<string> {
  return signJWT(
    "RS256",
    keypair.privateKey,
    {
      iss: CUSTOMER_ISSUER,
      aud: ISSUER,
      sub: "email|userId",
      jti: crypto.randomUUID(),
      ...claims,
    },
    {
      includeIssuedTimestamp: true,
      expiresInSeconds: options.expiresInSeconds ?? 60,
      headers: { kid: keypair.kid },
    },
  );
}

async function seedClient(
  env: Env,
  overrides: {
    enabled?: boolean;
    is_first_party?: boolean;
    token_endpoint_auth_method?: "none" | "client_secret_post";
  } = {},
) {
  await env.data.clients.create(TENANT_ID, {
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    name: "Acme backend",
    callbacks: [],
    allowed_logout_urls: [],
    web_origins: [],
    is_first_party: overrides.is_first_party ?? true,
    token_endpoint_auth_method:
      overrides.token_endpoint_auth_method ?? "client_secret_post",
    token_exchange: {
      allow_any_profile_of_type:
        overrides.enabled === false ? [] : ["custom_authentication"],
    },
  });
}

async function seedJwtProfile(
  env: Env,
  keypair: Keypair,
  jwt: Partial<
    NonNullable<TokenExchangeProfileInsert["jwt_verification"]>
  > = {},
) {
  const profiles = env.data.tokenExchangeProfiles;
  if (!profiles) throw new Error("tokenExchangeProfiles adapter missing");
  return profiles.create(TENANT_ID, {
    name: "Acme sessions",
    subject_token_type: SUBJECT_TOKEN_TYPE,
    type: "custom_authentication",
    jwt_verification: {
      issuer: CUSTOMER_ISSUER,
      jwks: { keys: [keypair.jwk] },
      user_mapping: { type: "user_id" },
      ...jwt,
    },
  });
}

async function exchange(
  oauthApp: OauthApp,
  env: Env,
  form: Record<string, string>,
): Promise<{ status: number; body: TokenBody }> {
  const response = await oauthApp.request(
    "/oauth/token",
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "tenant-id": TENANT_ID,
      },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        subject_token_type: SUBJECT_TOKEN_TYPE,
        ...form,
      }).toString(),
    },
    env,
  );
  const body: TokenBody = await response.json();
  return { status: response.status, body };
}

async function logTypes(env: Env): Promise<string[]> {
  const { logs } = await env.data.logs.list(TENANT_ID, { per_page: 100 });
  return logs.map((log) => log.type);
}

async function successLog(env: Env) {
  const { logs } = await env.data.logs.list(TENANT_ID, { per_page: 100 });
  return logs.find(
    (log) => log.type === LogTypes.SUCCESS_EXCHANGE_CUSTOM_TOKEN,
  );
}

// A secondary identity in the exchange connection, linked to the fixture's
// primary user `email|userId` in the Email connection.
async function seedLinkedExchangeUser(env: Env, sub: string) {
  await env.data.users.create(TENANT_ID, {
    user_id: `auth0|${sub}`,
    email: `${sub}@acme.test`,
    provider: "auth0",
    connection: EXCHANGE_CONNECTION,
    is_social: false,
    linked_to: "email|userId",
  });
}

async function failureDescriptions(env: Env): Promise<string[]> {
  const { logs } = await env.data.logs.list(TENANT_ID, { per_page: 100 });
  return logs
    .filter((log) => log.type === LogTypes.FAILED_EXCHANGE_CUSTOM_TOKEN)
    .map((log) => log.description ?? "");
}

// A dedicated database connection for exchanged users. It shares the "auth0"
// provider with the tenant's password users, so `auth0|<sub>` can collide
// with a user that signed up through the login UI.
const EXCHANGE_CONNECTION = "acme-exchange";
const PASSWORD_CONNECTION = "Username-Password-Authentication";

async function seedExchangeConnection(env: Env) {
  await env.data.connections.create(TENANT_ID, {
    id: EXCHANGE_CONNECTION,
    name: EXCHANGE_CONNECTION,
    strategy: "auth0",
    options: {},
  });
}

async function seedPasswordUser(
  env: Env,
  overrides: { user_id?: string; email?: string; username?: string } = {},
) {
  return env.data.users.create(TENANT_ID, {
    user_id: overrides.user_id ?? "auth0|victim",
    email: overrides.email ?? "victim@acme.test",
    username: overrides.username,
    email_verified: true,
    name: "Victim",
    provider: "auth0",
    connection: PASSWORD_CONNECTION,
    is_social: false,
  });
}

describe("custom token exchange with a declarative JWT profile", () => {
  it("issues tokens for an existing user_id", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair),
      scope: "openid",
    });

    expect(status).toBe(200);
    const accessToken = parseJWT(body.access_token!);
    expect(accessToken?.payload).toMatchObject({
      sub: "email|userId",
      aud: "https://example.com",
      iss: ISSUER,
    });
    // Authentication, not delegation: no actor claim.
    expect(accessToken?.payload.act).toBeUndefined();
    expect(parseJWT(body.id_token!)?.payload).toMatchObject({
      sub: "email|userId",
      aud: CLIENT_ID,
    });
    expect(await logTypes(env)).toContain(
      LogTypes.SUCCESS_EXCHANGE_CUSTOM_TOKEN,
    );
  });

  it("accepts JWKS keys that omit the optional alg member", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    const { alg: _alg, ...jwkWithoutAlg } = keypair.jwk;
    await seedClient(env);
    await seedJwtProfile(env, keypair, { jwks: { keys: [jwkWithoutAlg] } });

    const { status } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair),
    });
    expect(status).toBe(200);
  });

  it("accepts the token endpoint as the subject token audience", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);

    const { status } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair, { aud: TOKEN_ENDPOINT }),
    });
    expect(status).toBe(200);
  });

  it.each([
    [
      "a foreign signing key",
      async (k: Keypair) =>
        signSubjectToken({ ...(await generateKeypair()), kid: k.kid }),
    ],
    [
      "a wrong issuer",
      (k: Keypair) => signSubjectToken(k, { iss: "https://evil.test" }),
    ],
    [
      "a wrong audience",
      (k: Keypair) => signSubjectToken(k, { aud: "https://other.test" }),
    ],
    [
      "an expired token",
      (k: Keypair) => signSubjectToken(k, {}, { expiresInSeconds: -120 }),
    ],
    [
      "a lifetime above the profile bound",
      (k: Keypair) => signSubjectToken(k, {}, { expiresInSeconds: 3600 }),
    ],
    ["no jti", (k: Keypair) => signSubjectToken(k, { jti: undefined })],
    [
      "an unknown user_id",
      (k: Keypair) => signSubjectToken(k, { sub: "email|nobody" }),
    ],
    ["a non-JWS subject token", async () => "not-a-jwt"],
  ])("rejects %s as invalid_request", async (_label, makeToken) => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: await makeToken(keypair),
    });

    expect(status).toBe(400);
    expect(body).toEqual({
      error: "invalid_request",
      error_description: "Invalid subject token",
    });
    expect(await logTypes(env)).toContain(
      LogTypes.FAILED_EXCHANGE_CUSTOM_TOKEN,
    );
  });

  it("rejects an HS256 token signed with a guessable secret", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);

    const secret = new TextEncoder().encode(CLIENT_SECRET).buffer;
    const hsToken = await signJWT("HS256", secret, {
      iss: CUSTOMER_ISSUER,
      aud: ISSUER,
      sub: "email|userId",
      jti: "hs",
      exp: Math.floor(Date.now() / 1000) + 60,
    });

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: hsToken,
    });
    expect(status).toBe(400);
    expect(body.error).toBe("invalid_request");
  });

  it("accepts each jti only once", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);
    const subjectToken = await signSubjectToken(keypair);

    const first = await exchange(oauthApp, env, {
      subject_token: subjectToken,
    });
    const replay = await exchange(oauthApp, env, {
      subject_token: subjectToken,
    });

    expect(first.status).toBe(200);
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe("invalid_request");
  });

  it("allows tokens without jti when the profile does not require it", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair, { require_jti: false });

    const { status } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair, { jti: undefined }),
    });
    expect(status).toBe(200);
  });

  it("rejects unknown subject token types", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair),
      subject_token_type: "urn:acme:other",
    });
    expect(status).toBe(400);
    expect(body).toEqual({
      error: "invalid_request",
      error_description: "Unsupported subject_token_type",
    });
  });

  it("rejects clients without the Custom Token Exchange flag", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env, { enabled: false });
    await seedJwtProfile(env, keypair);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair),
    });
    expect(status).toBe(400);
    expect(body.error).toBe("unauthorized_client");
  });

  it("rejects third-party clients", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env, { is_first_party: false });
    await seedJwtProfile(env, keypair);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair),
    });
    expect(status).toBe(400);
    expect(body.error).toBe("unauthorized_client");
  });

  it("requires confidential clients to authenticate", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair),
      client_secret: "wrong",
    });
    expect(status).toBe(401);
    expect(body.error).toBe("invalid_client");
  });

  it("lets public clients exchange without a secret", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env, { token_endpoint_auth_method: "none" });
    await seedJwtProfile(env, keypair);

    const response = await oauthApp.request(
      "/oauth/token",
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "tenant-id": TENANT_ID,
        },
        body: new URLSearchParams({
          grant_type: TOKEN_EXCHANGE_GRANT,
          client_id: CLIENT_ID,
          subject_token_type: SUBJECT_TOKEN_TYPE,
          subject_token: await signSubjectToken(keypair),
        }).toString(),
      },
      env,
    );
    expect(response.status).toBe(200);
  });

  it("answers 429 once invalid subject tokens exceed the rate limit", async () => {
    const consumed: string[] = [];
    const rateLimit: RateLimitAdapter = {
      async consume(scope, key) {
        consumed.push(`${scope}:${key}`);
        return { allowed: false, retryAfterSeconds: 30 };
      },
    };
    const { oauthApp, env } = await getTestServer({ rateLimit });
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);

    const { status } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair, { iss: "https://evil" }),
    });
    expect(status).toBe(429);
    expect(consumed).toHaveLength(1);
    expect(consumed[0]).toMatch(/^brute-force:custom-token-exchange:tenantId:/);
  });

  it("does not count successful exchanges against the rate limit", async () => {
    const consumed: string[] = [];
    const rateLimit: RateLimitAdapter = {
      async consume(scope, key) {
        consumed.push(`${scope}:${key}`);
        return { allowed: false };
      },
    };
    const { oauthApp, env } = await getTestServer({ rateLimit });
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);

    const { status } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair),
    });
    expect(status).toBe(200);
    expect(consumed.filter((c) => c.includes("custom-token-exchange"))).toEqual(
      [],
    );
  });

  describe("connection user mapping", () => {
    it("creates <strategy>|<sub> users without trusting email_verified", async () => {
      const { oauthApp, env } = await getTestServer();
      const keypair = await generateKeypair();
      await seedClient(env);
      await seedJwtProfile(env, keypair, {
        user_mapping: {
          type: "connection",
          connection: "Username-Password-Authentication",
          create_if_not_exists: true,
        },
      });

      const { status, body } = await exchange(oauthApp, env, {
        subject_token: await signSubjectToken(keypair, {
          sub: "acme-42",
          email: "new.person@acme.test",
          email_verified: true,
          name: "New Person",
        }),
      });

      expect(status).toBe(200);
      expect(parseJWT(body.access_token!)?.payload.sub).toBe("auth2|acme-42");
      const user = await env.data.users.get(TENANT_ID, "auth2|acme-42");
      expect(user).toMatchObject({
        email: "new.person@acme.test",
        email_verified: false,
        name: "New Person",
        connection: "Username-Password-Authentication",
        provider: "auth2",
      });
    });

    it("copies email_verified when the profile trusts it", async () => {
      const { oauthApp, env } = await getTestServer();
      const keypair = await generateKeypair();
      await seedClient(env);
      await seedJwtProfile(env, keypair, {
        user_mapping: {
          type: "connection",
          connection: "Username-Password-Authentication",
          create_if_not_exists: true,
          trust_email_verified: true,
        },
      });

      const { status } = await exchange(oauthApp, env, {
        subject_token: await signSubjectToken(keypair, {
          sub: "acme-43",
          email: "verified@acme.test",
          email_verified: true,
        }),
      });

      expect(status).toBe(200);
      const user = await env.data.users.get(TENANT_ID, "auth2|acme-43");
      expect(user?.email_verified).toBe(true);
    });

    it("reuses the existing user on the next exchange", async () => {
      const { oauthApp, env } = await getTestServer();
      const keypair = await generateKeypair();
      await seedClient(env);
      await seedJwtProfile(env, keypair, {
        user_mapping: {
          type: "connection",
          connection: "Username-Password-Authentication",
          create_if_not_exists: true,
        },
      });

      for (let i = 0; i < 2; i++) {
        const { status } = await exchange(oauthApp, env, {
          subject_token: await signSubjectToken(keypair, { sub: "acme-44" }),
        });
        expect(status).toBe(200);
      }
      const { users } = await env.data.users.list(TENANT_ID, {
        q: "user_id:auth2|acme-44",
      });
      expect(users).toHaveLength(1);
    });

    it("rejects unknown users when creation is off", async () => {
      const { oauthApp, env } = await getTestServer();
      const keypair = await generateKeypair();
      await seedClient(env);
      await seedJwtProfile(env, keypair, {
        user_mapping: {
          type: "connection",
          connection: "Username-Password-Authentication",
          create_if_not_exists: false,
        },
      });

      const { status, body } = await exchange(oauthApp, env, {
        subject_token: await signSubjectToken(keypair, { sub: "acme-45" }),
      });
      expect(status).toBe(400);
      expect(body.error).toBe("invalid_request");
      expect(await env.data.users.get(TENANT_ID, "auth2|acme-45")).toBeNull();
    });

    async function setupExchangeConnection() {
      const server = await getTestServer();
      const keypair = await generateKeypair();
      await seedClient(server.env);
      await seedExchangeConnection(server.env);
      await seedJwtProfile(server.env, keypair, {
        user_mapping: {
          type: "connection",
          connection: EXCHANGE_CONNECTION,
          create_if_not_exists: true,
        },
      });
      return { ...server, keypair };
    }

    it("resolves an existing user in the profile's connection", async () => {
      const { oauthApp, env, keypair } = await setupExchangeConnection();
      await env.data.users.create(TENANT_ID, {
        user_id: "auth0|acme-70",
        email: "acme70@acme.test",
        provider: "auth0",
        connection: EXCHANGE_CONNECTION,
        is_social: false,
      });

      const { status, body } = await exchange(oauthApp, env, {
        subject_token: await signSubjectToken(keypair, { sub: "acme-70" }),
      });

      expect(status).toBe(200);
      expect(parseJWT(body.access_token!)?.payload.sub).toBe("auth0|acme-70");
    });

    it("records the connection's strategy on the secte log", async () => {
      const { oauthApp, env, keypair } = await setupExchangeConnection();

      const { status } = await exchange(oauthApp, env, {
        subject_token: await signSubjectToken(keypair, { sub: "acme-71" }),
      });

      expect(status).toBe(200);
      const { logs } = await env.data.logs.list(TENANT_ID, { per_page: 100 });
      const success = logs.find(
        (log) => log.type === LogTypes.SUCCESS_EXCHANGE_CUSTOM_TOKEN,
      );
      expect(success).toMatchObject({
        connection: EXCHANGE_CONNECTION,
        strategy: "auth0",
        strategy_type: "database",
      });
    });

    it("rejects a user with the same id in another connection", async () => {
      const { oauthApp, env, keypair } = await setupExchangeConnection();
      await seedPasswordUser(env);
      const victim = await env.data.users.get(TENANT_ID, "auth0|victim");

      const { status, body } = await exchange(oauthApp, env, {
        subject_token: await signSubjectToken(keypair, {
          sub: "victim",
          name: "Attacker",
        }),
      });

      expect(status).toBe(400);
      expect(body).toEqual({
        error: "invalid_request",
        error_description: "Subject token user could not be resolved",
      });
      expect(body.access_token).toBeUndefined();
      expect(await failureDescriptions(env)).toContainEqual(
        expect.stringMatching(
          /auth0\|victim.*Username-Password-Authentication.*acme-exchange/,
        ),
      );
      expect(await logTypes(env)).not.toContain(
        LogTypes.SUCCESS_EXCHANGE_CUSTOM_TOKEN,
      );
      expect(await env.data.users.get(TENANT_ID, "auth0|victim")).toEqual(
        victim,
      );
    });

    it("rejects a user that has no connection", async () => {
      const { oauthApp, env, keypair } = await setupExchangeConnection();
      await seedPasswordUser(env, { user_id: "auth0|legacy" });
      // Legacy rows can have a NULL connection column, which the adapter
      // returns as a missing property.
      const realGet = env.data.users.get;
      vi.spyOn(env.data.users, "get").mockImplementation(
        async (tenantId, userId) => {
          const user = await realGet(tenantId, userId);
          if (user) Reflect.deleteProperty(user, "connection");
          return user;
        },
      );

      const { status, body } = await exchange(oauthApp, env, {
        subject_token: await signSubjectToken(keypair, { sub: "legacy" }),
      });

      expect(status).toBe(400);
      expect(body.error).toBe("invalid_request");
      expect(await logTypes(env)).toContain(
        LogTypes.FAILED_EXCHANGE_CUSTOM_TOKEN,
      );
    });

    it("rejects a new user whose email another user already has", async () => {
      const { oauthApp, env, keypair } = await setupExchangeConnection();
      await seedPasswordUser(env, { email: "taken@acme.test" });

      const { status, body } = await exchange(oauthApp, env, {
        subject_token: await signSubjectToken(keypair, {
          sub: "newcomer",
          email: "taken@acme.test",
        }),
      });

      expect(status).toBe(400);
      expect(body).toEqual({
        error: "invalid_request",
        error_description:
          "Another user already has the same email or username",
      });
      expect(await failureDescriptions(env)).toContainEqual(
        expect.stringMatching(/auth0\|newcomer.*acme-exchange/),
      );
      expect(await env.data.users.get(TENANT_ID, "auth0|newcomer")).toBeNull();
    });

    it("returns the concurrently created user after a create race", async () => {
      const { oauthApp, env, keypair } = await setupExchangeConnection();
      // The other request's user exists, but this request's lookup ran
      // before it was committed.
      await env.data.users.create(TENANT_ID, {
        user_id: "auth0|racer",
        email: "racer@acme.test",
        provider: "auth0",
        connection: EXCHANGE_CONNECTION,
        is_social: false,
      });
      const realGet = env.data.users.get;
      let hidden = false;
      vi.spyOn(env.data.users, "get").mockImplementation(
        async (tenantId, userId) => {
          if (userId === "auth0|racer" && !hidden) {
            hidden = true;
            return null;
          }
          return realGet(tenantId, userId);
        },
      );

      const { status, body } = await exchange(oauthApp, env, {
        subject_token: await signSubjectToken(keypair, {
          sub: "racer",
          email: "racer@acme.test",
        }),
      });

      expect(status).toBe(200);
      expect(parseJWT(body.access_token!)?.payload.sub).toBe("auth0|racer");
    });

    it("rejects a race winner from another connection", async () => {
      const { oauthApp, env, keypair } = await setupExchangeConnection();
      await seedPasswordUser(env);
      const realGet = env.data.users.get;
      let hidden = false;
      vi.spyOn(env.data.users, "get").mockImplementation(
        async (tenantId, userId) => {
          if (userId === "auth0|victim" && !hidden) {
            hidden = true;
            return null;
          }
          return realGet(tenantId, userId);
        },
      );

      // The email makes SQLite report the collision as a unique-index
      // conflict (409); a bare primary-key collision surfaces as a 500 from
      // the kysely adapter.
      const { status, body } = await exchange(oauthApp, env, {
        subject_token: await signSubjectToken(keypair, {
          sub: "victim",
          email: "victim@acme.test",
        }),
      });

      expect(status).toBe(400);
      expect(body.error_description).toBe(
        "Subject token user could not be resolved",
      );
    });
  });

  it("records the user's provider as the strategy for user_id mapping", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);

    const { status } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair),
    });

    expect(status).toBe(200);
    const { logs } = await env.data.logs.list(TENANT_ID, { per_page: 100 });
    const success = logs.find(
      (log) => log.type === LogTypes.SUCCESS_EXCHANGE_CUSTOM_TOKEN,
    );
    expect(success).toMatchObject({
      strategy: "email",
      strategy_type: "passwordless",
    });
  });

  it.each([
    ["sms|u1", "sms", "sms", "passwordless"],
    ["okta|u2", "okta", "okta", "enterprise"],
    ["google-oauth2|u3", "google-oauth2", "google-oauth2", "social"],
    ["auth2|u4", "auth2", PASSWORD_CONNECTION, "database"],
  ])(
    "classifies the provider of %s on the secte log",
    async (userId, provider, connection, strategyType) => {
      const { oauthApp, env } = await getTestServer();
      const keypair = await generateKeypair();
      await seedClient(env);
      await seedJwtProfile(env, keypair);
      await env.data.users.create(TENANT_ID, {
        user_id: userId,
        email: `${provider}@acme.test`,
        provider,
        connection,
        is_social: strategyType === "social",
      });

      const { status } = await exchange(oauthApp, env, {
        subject_token: await signSubjectToken(keypair, { sub: userId }),
      });

      expect(status).toBe(200);
      expect(await successLog(env)).toMatchObject({
        strategy: provider,
        strategy_type: strategyType,
      });
    },
  );

  it("logs the selected linked identity's strategy for user_id mapping", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);
    await seedLinkedExchangeUser(env, "linked-3");

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair, {
        sub: "auth0|linked-3",
      }),
    });

    expect(status).toBe(200);
    expect(parseJWT(body.access_token!)?.payload.sub).toBe("email|userId");
    expect(await successLog(env)).toMatchObject({
      user_id: "email|userId",
      connection: EXCHANGE_CONNECTION,
      strategy: "auth0",
      strategy_type: "database",
    });
  });

  it("resolves a linked identity in the profile's connection to its primary", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedExchangeConnection(env);
    await seedJwtProfile(env, keypair, {
      user_mapping: {
        type: "connection",
        connection: EXCHANGE_CONNECTION,
        create_if_not_exists: true,
      },
    });
    await seedLinkedExchangeUser(env, "linked-1");

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair, { sub: "linked-1" }),
    });

    expect(status).toBe(200);
    expect(parseJWT(body.access_token!)?.payload.sub).toBe("email|userId");
    expect(await successLog(env)).toMatchObject({
      user_id: "email|userId",
      connection: EXCHANGE_CONNECTION,
      strategy: "auth0",
      strategy_type: "database",
    });
  });
});

describe("custom token exchange with an action profile", () => {
  async function setup(code: string) {
    const server = await getTestServer({
      codeExecutor: new LocalCodeExecutor(),
    });
    const { env } = server;
    await seedClient(env);
    const action = await env.data.actions.create(TENANT_ID, {
      name: "acme-exchange",
      code,
      supported_triggers: [{ id: "custom-token-exchange", version: "v1" }],
    });
    const profiles = env.data.tokenExchangeProfiles;
    if (!profiles) throw new Error("tokenExchangeProfiles adapter missing");
    await profiles.create(TENANT_ID, {
      name: "Acme via action",
      subject_token_type: SUBJECT_TOKEN_TYPE,
      type: "custom_authentication",
      action_id: action.id,
    });
    return server;
  }

  it("issues tokens for the user set by setUserById", async () => {
    const { oauthApp, env } = await setup(`
      exports.onExecuteCustomTokenExchange = async (event, api) => {
        if (event.transaction.subject_token !== "opaque-123") {
          api.access.rejectInvalidSubjectToken("unknown token");
          return;
        }
        api.authentication.setUserById("email|userId");
      };
    `);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: "opaque-123",
    });
    expect(status).toBe(200);
    expect(parseJWT(body.access_token!)?.payload.sub).toBe("email|userId");

    const { logs } = await env.data.logs.list(TENANT_ID, { per_page: 100 });
    const success = logs.find(
      (log) => log.type === LogTypes.SUCCESS_EXCHANGE_CUSTOM_TOKEN,
    );
    const executionId = success?.details?.execution_id;
    expect(typeof executionId).toBe("string");
    const execution = await env.data.actionExecutions.get(
      TENANT_ID,
      String(executionId),
    );
    expect(execution).toMatchObject({
      trigger_id: "custom-token-exchange",
      status: "final",
    });
  });

  it("creates users through setUserByConnection", async () => {
    const { oauthApp, env } = await setup(`
      exports.onExecuteCustomTokenExchange = async (event, api) => {
        api.authentication.setUserByConnection(
          "Username-Password-Authentication",
          { user_id: "ext-7", email: "ext7@acme.test", email_verified: true },
          { creationBehavior: "create_if_not_exists", updateBehavior: "none" },
        );
      };
    `);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: "anything",
    });
    expect(status).toBe(200);
    expect(parseJWT(body.access_token!)?.payload.sub).toBe("auth2|ext-7");
    const user = await env.data.users.get(TENANT_ID, "auth2|ext-7");
    expect(user?.email_verified).toBe(true);
  });

  it("maps rejectInvalidSubjectToken to invalid_request", async () => {
    const { oauthApp, env } = await setup(`
      exports.onExecuteCustomTokenExchange = async (event, api) => {
        api.access.rejectInvalidSubjectToken("bad signature");
      };
    `);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: "forged",
    });
    expect(status).toBe(400);
    expect(body).toEqual({
      error: "invalid_request",
      error_description: "Invalid subject token",
    });
  });

  it("passes api.access.deny through", async () => {
    const { oauthApp, env } = await setup(`
      exports.onExecuteCustomTokenExchange = async (event, api) => {
        api.access.deny("invalid_request", "account suspended");
      };
    `);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: "whatever",
    });
    expect(status).toBe(400);
    expect(body).toMatchObject({
      error: "invalid_request",
      error_description: "account suspended",
    });
  });

  describe("setUserByConnection on an oidc connection", () => {
    async function oidcSetup(user_id: string) {
      const server = await setup(`
        exports.onExecuteCustomTokenExchange = async (event, api) => {
          api.authentication.setUserByConnection(
            "partner-oidc",
            { user_id: ${JSON.stringify(user_id)} },
            { creationBehavior: "create_if_not_exists", updateBehavior: "none" },
          );
        };
      `);
      for (const name of ["partner-oidc", "other-oidc"]) {
        await server.env.data.connections.create(TENANT_ID, {
          id: name,
          name,
          strategy: "oidc",
          options: {},
        });
      }
      return server;
    }

    it("gives a new user the id a login on the connection gives", async () => {
      const { oauthApp, env } = await oidcSetup("ext-1");

      const { status, body } = await exchange(oauthApp, env, {
        subject_token: "anything",
      });

      expect(status).toBe(200);
      expect(parseJWT(body.access_token!)?.payload.sub).toBe(
        "oidc|partner-oidc|ext-1",
      );
    });

    it("keeps the oidc|{id} id of an existing user of the connection", async () => {
      const { oauthApp, env } = await oidcSetup("ext-2");
      await env.data.users.create(TENANT_ID, {
        user_id: "oidc|ext-2",
        provider: "oidc",
        connection: "partner-oidc",
        is_social: false,
      });

      const { status, body } = await exchange(oauthApp, env, {
        subject_token: "anything",
      });

      expect(status).toBe(200);
      expect(parseJWT(body.access_token!)?.payload.sub).toBe("oidc|ext-2");
    });

    it("does not give a user_id that starts with the connection name another user", async () => {
      const { oauthApp, env } = await oidcSetup("partner-oidc|ext-4");
      await env.data.users.create(TENANT_ID, {
        user_id: "oidc|partner-oidc|ext-4",
        email: "ext4@acme.test",
        provider: "oidc",
        connection: "partner-oidc",
        is_social: false,
      });

      const { status, body } = await exchange(oauthApp, env, {
        subject_token: "anything",
      });

      expect(status).toBe(200);
      expect(parseJWT(body.access_token!)?.payload.sub).toBe(
        "oidc|partner-oidc|partner-oidc|ext-4",
      );
    });

    it("does not resolve an oidc|{id} user of another connection", async () => {
      const { oauthApp, env } = await oidcSetup("ext-3");
      await env.data.users.create(TENANT_ID, {
        user_id: "oidc|ext-3",
        provider: "oidc",
        connection: "other-oidc",
        is_social: false,
      });

      const { status, body } = await exchange(oauthApp, env, {
        subject_token: "anything",
      });

      expect(status).toBe(400);
      expect(body).toMatchObject({ error: "invalid_request" });
    });
  });

  function setUserByConnectionAction(
    attributes: Record<string, string>,
    updateBehavior = "none",
  ) {
    return setup(`
      exports.onExecuteCustomTokenExchange = async (event, api) => {
        api.authentication.setUserByConnection(
          ${JSON.stringify(EXCHANGE_CONNECTION)},
          ${JSON.stringify(attributes)},
          { creationBehavior: "create_if_not_exists", updateBehavior: ${JSON.stringify(updateBehavior)} },
        );
      };
    `);
  }

  it("resolves the same user on a second identical exchange", async () => {
    const { oauthApp, env } = await setUserByConnectionAction({
      user_id: "ext-8",
      email: "ext8@acme.test",
    });
    await seedExchangeConnection(env);

    for (let i = 0; i < 2; i++) {
      const { status, body } = await exchange(oauthApp, env, {
        subject_token: "anything",
      });
      expect(status).toBe(200);
      expect(parseJWT(body.access_token!)?.payload.sub).toBe("auth0|ext-8");
    }
  });

  it("logs the selected linked identity's strategy for setUserById", async () => {
    const { oauthApp, env } = await setup(`
      exports.onExecuteCustomTokenExchange = async (event, api) => {
        api.authentication.setUserById("auth0|linked-4");
      };
    `);
    await seedLinkedExchangeUser(env, "linked-4");

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: "anything",
    });

    expect(status).toBe(200);
    expect(parseJWT(body.access_token!)?.payload.sub).toBe("email|userId");
    expect(await successLog(env)).toMatchObject({
      user_id: "email|userId",
      connection: EXCHANGE_CONNECTION,
      strategy: "auth0",
      strategy_type: "database",
    });
  });

  it("resolves a linked identity to its primary and logs the action's connection", async () => {
    const { oauthApp, env } = await setUserByConnectionAction({
      user_id: "linked-2",
    });
    await seedExchangeConnection(env);
    await seedLinkedExchangeUser(env, "linked-2");

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: "anything",
    });

    expect(status).toBe(200);
    expect(parseJWT(body.access_token!)?.payload.sub).toBe("email|userId");
    expect(await successLog(env)).toMatchObject({
      connection: EXCHANGE_CONNECTION,
      strategy: "auth0",
      strategy_type: "database",
    });
  });

  it("rejects a user with the same id in another connection without updating it", async () => {
    const { oauthApp, env } = await setUserByConnectionAction(
      { user_id: "victim", name: "Attacker" },
      "replace",
    );
    await seedExchangeConnection(env);
    await seedPasswordUser(env);
    const victim = await env.data.users.get(TENANT_ID, "auth0|victim");

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: "anything",
    });

    expect(status).toBe(400);
    expect(body).toEqual({
      error: "invalid_request",
      error_description: "Subject token user could not be resolved",
    });
    expect(await failureDescriptions(env)).toContainEqual(
      expect.stringMatching(
        /auth0\|victim.*Username-Password-Authentication.*acme-exchange/,
      ),
    );
    expect(await env.data.users.get(TENANT_ID, "auth0|victim")).toEqual(victim);
  });

  it("rejects a new user whose username another user already has", async () => {
    const { oauthApp, env } = await setUserByConnectionAction({
      user_id: "newcomer",
      username: "taken",
    });
    await seedExchangeConnection(env);
    await seedPasswordUser(env, { username: "taken" });

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: "anything",
    });

    expect(status).toBe(400);
    expect(body).toEqual({
      error: "invalid_request",
      error_description: "Another user already has the same email or username",
    });
    expect(await failureDescriptions(env)).toContainEqual(
      expect.stringMatching(/auth0\|newcomer.*acme-exchange/),
    );
  });

  it("fails when the action sets no user", async () => {
    const { oauthApp, env } = await setup(`
      exports.onExecuteCustomTokenExchange = async () => {};
    `);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: "whatever",
    });
    expect(status).toBe(400);
    expect(body.error_description).toBe(
      "The token exchange action did not set a user",
    );
  });
});

describe("custom token exchange refresh tokens", () => {
  const RECEIVER = "receiver-client";
  const RECEIVER_CALLBACK = "https://receiver.example/callback";

  async function tokenRequest(
    oauthApp: OauthApp,
    env: Env,
    form: Record<string, string>,
  ): Promise<{ status: number; body: TokenBody }> {
    const response = await oauthApp.request(
      "/oauth/token",
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "tenant-id": TENANT_ID,
          "x-real-ip": "1.2.3.4",
        },
        body: new URLSearchParams(form).toString(),
      },
      env,
    );
    const body: TokenBody = await response.json();
    return { status: response.status, body };
  }

  async function refreshTokenRows(env: Env) {
    const { refresh_tokens } = await env.data.refreshTokens.list(TENANT_ID);
    return refresh_tokens.filter((row) => row.client_id === CLIENT_ID);
  }

  it("issues no refresh token unless offline_access is requested", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair),
      scope: "openid",
    });

    expect(status).toBe(200);
    expect(body.refresh_token).toBeUndefined();
    expect(await refreshTokenRows(env)).toEqual([]);
  });

  it("issues a refresh token for offline_access, tied to no session", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedExchangeConnection(env);
    await seedJwtProfile(env, keypair, {
      user_mapping: { type: "connection", connection: EXCHANGE_CONNECTION },
    });

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair, { sub: "4812" }),
      scope: "openid offline_access",
      audience: "https://example.com",
    });

    expect(status).toBe(200);
    expect(body.refresh_token).toBeTruthy();
    const rows = await refreshTokenRows(env);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: "auth0|4812",
      client_id: CLIENT_ID,
      auth_connection: EXCHANGE_CONNECTION,
      auth_strategy: { strategy: "auth0", strategy_type: "database" },
      resource_servers: [
        { audience: "https://example.com", scopes: "openid offline_access" },
      ],
    });
    // The exchange has no browser session and no login session behind it.
    expect(rows[0]?.session_id).toBeFalsy();
    expect(rows[0]?.login_id).toBe("");
    const sessions = await env.data.sessions.list(TENANT_ID);
    expect(sessions.sessions).toEqual([]);
  });

  it("refreshes the access token for the exchanged user", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);

    const exchanged = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair),
      scope: "openid offline_access",
    });
    expect(exchanged.status).toBe(200);

    const { status, body } = await tokenRequest(oauthApp, env, {
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      refresh_token: exchanged.body.refresh_token ?? "",
    });

    expect(status).toBe(200);
    expect(parseJWT(body.access_token ?? "")?.payload).toMatchObject({
      sub: "email|userId",
    });
    expect(parseJWT(body.id_token ?? "")?.payload).toMatchObject({
      sub: "email|userId",
      aud: CLIENT_ID,
    });
    // A refresh is logged as a refresh, not as a second exchange.
    const types = await logTypes(env);
    expect(types).toContain(
      LogTypes.SUCCESS_EXCHANGE_REFRESH_TOKEN_FOR_ACCESS_TOKEN,
    );
    expect(
      types.filter((type) => type === LogTypes.SUCCESS_EXCHANGE_CUSTOM_TOKEN),
    ).toHaveLength(1);
  });

  it("stops refreshing once the user is blocked", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);

    const exchanged = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair),
      scope: "openid offline_access",
    });
    expect(exchanged.body.refresh_token).toBeTruthy();
    await env.data.users.update(TENANT_ID, "email|userId", { blocked: true });

    const { status, body } = await tokenRequest(oauthApp, env, {
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      refresh_token: exchanged.body.refresh_token ?? "",
    });

    expect(status).toBe(403);
    expect(body.error).toBe("invalid_grant");
    expect(body.error_description).toBe("User is blocked");
  });

  it("gives the exchanged user a browser session through session transfer", async () => {
    const { oauthApp, env } = await getTestServer();
    const keypair = await generateKeypair();
    await seedClient(env);
    await seedJwtProfile(env, keypair);
    await env.data.clients.update(TENANT_ID, CLIENT_ID, {
      session_transfer: { can_create_session_transfer_token: true },
    });
    await env.data.clients.create(TENANT_ID, {
      client_id: RECEIVER,
      client_secret: "receiver-secret",
      name: "Receiver",
      callbacks: [RECEIVER_CALLBACK],
      allowed_logout_urls: [],
      web_origins: ["https://receiver.example"],
      session_transfer: {
        allowed_authentication_methods: ["query"],
        allow_refresh_token: true,
      },
    });

    const exchanged = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair),
      scope: "openid offline_access",
    });
    expect(exchanged.status).toBe(200);

    const transfer = await tokenRequest(oauthApp, env, {
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      refresh_token: exchanged.body.refresh_token ?? "",
      audience: "urn:localhost:session_transfer",
    });
    expect(transfer.status).toBe(200);
    expect(transfer.body.issued_token_type).toBe(
      "urn:auth0:params:oauth:token-type:session_transfer_token",
    );

    const authorizeResponse = await oauthApp.request(
      `/authorize?${new URLSearchParams({
        client_id: RECEIVER,
        redirect_uri: RECEIVER_CALLBACK,
        state: "state",
        scope: "openid offline_access",
        response_type: "code",
        session_transfer_token: transfer.body.access_token ?? "",
      }).toString()}`,
      { headers: { "x-real-ip": "1.2.3.4" } },
      env,
    );

    // Logged in without a login page, and the browser holds the session.
    const location = authorizeResponse.headers.get("location") ?? "";
    expect(authorizeResponse.status).toBe(302);
    expect(location.startsWith(`${RECEIVER_CALLBACK}?`), location).toBe(true);
    const sessionCookie = authorizeResponse.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith(`${TENANT_ID}-auth-token=`));
    const sessionId = sessionCookie?.split(";")[0]?.split("=")[1];
    expect(sessionId).toBeTruthy();
    const session = await env.data.sessions.get(TENANT_ID, sessionId ?? "");
    expect(session).toMatchObject({
      user_id: "email|userId",
      clients: [RECEIVER],
      session_transfer: { client_id: CLIENT_ID },
    });

    const code = new URL(location).searchParams.get("code") ?? "";
    const tokens = await tokenRequest(oauthApp, env, {
      grant_type: "authorization_code",
      code,
      redirect_uri: RECEIVER_CALLBACK,
      client_id: RECEIVER,
      client_secret: "receiver-secret",
    });
    expect(tokens.status).toBe(200);
    expect(parseJWT(tokens.body.id_token ?? "")?.payload).toMatchObject({
      sub: "email|userId",
      aud: RECEIVER,
      sid: sessionId,
    });
    expect(tokens.body.refresh_token).toBeTruthy();
  });
});

describe("standard token exchange routing", () => {
  it("still reports a missing organization for access_token subject tokens", async () => {
    const { oauthApp, env } = await getTestServer();
    await seedClient(env);

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: "x",
      subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
    });
    expect(status).toBe(400);
    expect(body.error).toBe("invalid_request");
    expect(body.error_description).toContain("organization");
  });
});

describe("custom token exchange into a connection without public signup", () => {
  async function setupConnection(
    options: Record<string, unknown>,
    clientConnections?: string[],
    serverOptions: Parameters<typeof getTestServer>[0] = {},
  ) {
    const server = await getTestServer(serverOptions);
    const keypair = await generateKeypair();
    await seedClient(server.env);
    await server.env.data.connections.create(TENANT_ID, {
      id: EXCHANGE_CONNECTION,
      name: EXCHANGE_CONNECTION,
      strategy: "auth0",
      options,
    });
    if (clientConnections) {
      await server.env.data.clientConnections.updateByClient(
        TENANT_ID,
        CLIENT_ID,
        clientConnections,
      );
    }
    await seedJwtProfile(server.env, keypair, {
      user_mapping: {
        type: "connection",
        connection: EXCHANGE_CONNECTION,
        create_if_not_exists: true,
      },
    });
    return { ...server, keypair };
  }

  const connectionLists: [string, string[] | undefined][] = [
    ["has no explicit connection list", undefined],
    ["enables the connection", [PASSWORD_CONNECTION, EXCHANGE_CONNECTION]],
    ["doesn't enable the connection", [PASSWORD_CONNECTION]],
  ];

  describe.each([
    ["disable_signup", { disable_signup: true }],
    ["non_interactive", { non_interactive: true }],
    [
      "disable_signup and non_interactive",
      { disable_signup: true, non_interactive: true },
    ],
  ])("with %s", (_label, options) => {
    it.each(connectionLists)(
      "creates the user when the exchange client %s",
      async (_list, clientConnections) => {
        const { oauthApp, env, keypair } = await setupConnection(
          options,
          clientConnections,
        );

        const { status, body } = await exchange(oauthApp, env, {
          subject_token: await signSubjectToken(keypair, {
            sub: "acme-90",
            email: "acme90@acme.test",
          }),
        });

        expect(status).toBe(200);
        expect(parseJWT(body.access_token!)?.payload.sub).toBe("auth0|acme-90");
        const user = await env.data.users.get(TENANT_ID, "auth0|acme-90");
        expect(user?.connection).toBe(EXCHANGE_CONNECTION);
      },
    );
  });

  it("creates the user through setUserByConnection in a non-interactive connection", async () => {
    const server = await getTestServer({
      codeExecutor: new LocalCodeExecutor(),
    });
    const { env, oauthApp } = server;
    await seedClient(env);
    await env.data.connections.create(TENANT_ID, {
      id: EXCHANGE_CONNECTION,
      name: EXCHANGE_CONNECTION,
      strategy: "auth0",
      options: { non_interactive: true, disable_signup: true },
    });
    await env.data.clientConnections.updateByClient(TENANT_ID, CLIENT_ID, [
      EXCHANGE_CONNECTION,
    ]);
    const action = await env.data.actions.create(TENANT_ID, {
      name: "acme-exchange",
      code: `
        exports.onExecuteCustomTokenExchange = async (event, api) => {
          api.authentication.setUserByConnection(
            ${JSON.stringify(EXCHANGE_CONNECTION)},
            { user_id: "ext-91", email: "ext91@acme.test" },
            { creationBehavior: "create_if_not_exists", updateBehavior: "none" },
          );
        };
      `,
      supported_triggers: [{ id: "custom-token-exchange", version: "v1" }],
    });
    await env.data.tokenExchangeProfiles!.create(TENANT_ID, {
      name: "Acme via action",
      subject_token_type: SUBJECT_TOKEN_TYPE,
      type: "custom_authentication",
      action_id: action.id,
    });

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: "anything",
    });
    expect(status).toBe(200);
    expect(parseJWT(body.access_token!)?.payload.sub).toBe("auth0|ext-91");
  });

  it("answers with an OAuth error body when a registration hook refuses the user", async () => {
    const { oauthApp, env, keypair } = await setupConnection(
      { non_interactive: true },
      undefined,
      {
        hooks: {
          onExecuteValidateRegistrationUsername: async (_event, api) => {
            api.deny("Domain not allowed");
          },
        },
      },
    );

    const { status, body } = await exchange(oauthApp, env, {
      subject_token: await signSubjectToken(keypair, {
        sub: "acme-92",
        email: "acme92@acme.test",
      }),
    });

    expect(status).toBe(400);
    expect(body).toEqual({
      error: "access_denied",
      error_description: "Domain not allowed",
    });
    expect(await env.data.users.get(TENANT_ID, "auth0|acme-92")).toBeNull();
  });
});

// A deployment can add its own strategies through `env.STRATEGIES`. Users may
// be created on such a connection before the handler exists, so the ids the
// exchange gives must be the ones a later login on the connection gives.
describe("custom token exchange on a custom connection type", () => {
  const CUSTOM_STRATEGY = "acme";
  const CUSTOM_CONNECTION = "acme-login";
  const SUB = "member-42";
  const USER_ID = `${CUSTOM_STRATEGY}|${SUB}`;

  async function seedCustomConnection(server: {
    env: Env;
    managementApp: Awaited<ReturnType<typeof getTestServer>>["managementApp"];
  }) {
    const response = await server.managementApp.request(
      "/connections",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${await getAdminToken()}`,
          "tenant-id": TENANT_ID,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: CUSTOM_CONNECTION,
          strategy: CUSTOM_STRATEGY,
          options: {},
        }),
      },
      server.env,
    );
    expect(response.status).toBe(201);
  }

  /** Signs in on the custom connection through /authorize and the callback. */
  async function login(oauthApp: OauthApp, env: Env, code: string) {
    const authorize = await oauthApp.request(
      `/authorize?${new URLSearchParams({
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        response_type: "token id_token",
        scope: "openid",
        state: "state",
        nonce: "nonce",
        connection: CUSTOM_CONNECTION,
      })}`,
      { headers: { "tenant-id": TENANT_ID } },
      env,
    );
    // The mock handler's identity provider, so the custom handler ran.
    expect(authorize.headers.get("location")).toBe(
      "https://example.com/authorize",
    );

    const callback = await oauthApp.request(
      `/login/callback?${new URLSearchParams({ state: "code", code })}`,
      { headers: { "tenant-id": TENANT_ID } },
      env,
    );
    const resume = callback.headers.get("location") ?? "";
    expect(resume).toMatch(/^\/authorize\/resume/);
    const response = await oauthApp.request(
      resume,
      { headers: { "tenant-id": TENANT_ID } },
      env,
    );
    const redirect = new URL(response.headers.get("location") ?? "");
    return new URLSearchParams(redirect.hash.slice(1)).get("access_token");
  }

  async function customUserIds(env: Env): Promise<string[]> {
    const { users } = await env.data.users.list(TENANT_ID, { per_page: 100 });
    return users
      .filter((user) => user.user_id !== "email|userId")
      .map((user) => user.user_id);
  }

  it.each([
    ["the same email", "member@acme.test"],
    ["another email", "changed@acme.test"],
    ["no email", ""],
  ])(
    "gives the user a login with the same sub and %s finds",
    async (_label, loginEmail) => {
      const server = await getTestServer();
      const { oauthApp, env } = server;
      const keypair = await generateKeypair();
      await seedClient(env);
      await seedCustomConnection(server);
      await seedJwtProfile(env, keypair, {
        user_mapping: {
          type: "connection",
          connection: CUSTOM_CONNECTION,
          create_if_not_exists: true,
          trust_email_verified: false,
        },
      });

      expect(env.STRATEGIES).not.toHaveProperty(CUSTOM_STRATEGY);
      const { status, body } = await exchange(oauthApp, env, {
        subject_token: await signSubjectToken(keypair, {
          sub: SUB,
          email: "member@acme.test",
        }),
      });
      expect(status).toBe(200);
      expect(parseJWT(body.access_token!)?.payload.sub).toBe(USER_ID);
      expect(await customUserIds(env)).toEqual([USER_ID]);

      env.STRATEGIES = { ...env.STRATEGIES, [CUSTOM_STRATEGY]: mockStrategy };
      const accessToken = await login(
        oauthApp,
        env,
        `unverified:${SUB}:${loginEmail}`,
      );

      expect(parseJWT(accessToken!)?.payload.sub).toBe(USER_ID);
      expect(await customUserIds(env)).toEqual([USER_ID]);
      expect(await env.data.users.get(TENANT_ID, USER_ID)).toMatchObject({
        provider: CUSTOM_STRATEGY,
        connection: CUSTOM_CONNECTION,
      });
    },
  );

  describe("together with api.users.ensure", () => {
    const EMAIL = "member@acme.test";

    /** A registration action that anchors every new user to member-42. */
    async function setup() {
      const server = await getTestServer({
        codeExecutor: new LocalCodeExecutor(),
      });
      const { env } = server;
      const keypair = await generateKeypair();
      await seedClient(env);
      await seedCustomConnection(server);
      await seedJwtProfile(env, keypair, {
        user_mapping: {
          type: "connection",
          connection: CUSTOM_CONNECTION,
          create_if_not_exists: true,
          trust_email_verified: false,
        },
      });
      const bindAction = async () => {
        const action = await env.data.actions.create(TENANT_ID, {
          name: "anchor",
          code: `
            exports.onExecutePreUserRegistration = async (event, api) => {
              api.users.ensure({
                connection: "${CUSTOM_CONNECTION}",
                id: "${SUB}",
                profile: { email: "changed@acme.test", email_verified: true },
                app_metadata: { anchored: true },
              });
              api.user.setLinkedTo("${USER_ID}");
            };
          `,
        });
        await env.data.hooks.create(TENANT_ID, {
          trigger_id: "pre-user-registration",
          enabled: true,
          code_id: action.id,
          synchronous: true,
        });
      };
      const exchangeSub = async () =>
        exchange(server.oauthApp, env, {
          subject_token: await signSubjectToken(keypair, {
            sub: SUB,
            email: EMAIL,
          }),
        });
      const register = async (email: string) => {
        const response = await server.managementApp.request(
          "/users",
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${await getAdminToken()}`,
              "tenant-id": TENANT_ID,
              "content-type": "application/json",
            },
            body: JSON.stringify({ email, connection: "email" }),
          },
          env,
        );
        expect(response.status).toBe(201);
      };
      return { env, bindAction, exchangeSub, register };
    }

    const linkedToAnchor = async (env: Env) => {
      const { users } = await env.data.users.list(TENANT_ID, {
        per_page: 100,
      });
      return users.filter(
        (u) => u.connection === CUSTOM_CONNECTION && u.user_id !== USER_ID,
      );
    };

    it("ensures the user an exchange created, and may change its email", async () => {
      const { env, bindAction, exchangeSub, register } = await setup();
      expect((await exchangeSub()).status).toBe(200);
      await bindAction();
      await register("other@acme.test");

      const user = await env.data.users.get(TENANT_ID, USER_ID);
      expect(user).toMatchObject({
        provider: CUSTOM_STRATEGY,
        connection: CUSTOM_CONNECTION,
        email: "changed@acme.test",
        email_verified: true,
        app_metadata: { anchored: true },
      });
      expect(user?.identities).toHaveLength(2);
      expect(await linkedToAnchor(env)).toEqual([]);
    });

    it("exchanges into the user an action ensured", async () => {
      const { env, bindAction, exchangeSub, register } = await setup();
      await bindAction();
      await register("other@acme.test");
      expect(await env.data.users.get(TENANT_ID, USER_ID)).toBeTruthy();

      const { status, body } = await exchangeSub();

      expect(status).toBe(200);
      expect(parseJWT(body.access_token!)?.payload.sub).toBe(USER_ID);
      expect(await linkedToAnchor(env)).toEqual([]);
    });

    it("succeeds when the registration action ensures the user being exchanged", async () => {
      const { env, bindAction, exchangeSub } = await setup();
      await bindAction();

      const { status, body } = await exchangeSub();

      expect(status).toBe(200);
      expect(parseJWT(body.access_token!)?.payload.sub).toBe(USER_ID);
      const user = await env.data.users.get(TENANT_ID, USER_ID);
      expect(user?.linked_to).toBeFalsy();
      expect(await customUserIds(env)).toEqual([USER_ID]);
    });
  });
});
