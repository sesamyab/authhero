import { describe, it, expect, vi, afterEach } from "vitest";
import { Context } from "hono";
import { testClient } from "hono/testing";
import { AuthorizationResponseType } from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { completeLogin } from "../../../src/authentication-flows/common";
import { getEnrichedClient } from "../../../src/helpers/client";
import { getPrimaryUserByEmail } from "../../../src/helpers/users";
import { ulid } from "../../../src/utils/ulid";
import {
  formatRefreshToken,
  generateRefreshTokenParts,
  hashRefreshTokenSecret,
} from "../../../src/utils/refresh-token-format";
import { Bindings, Variables } from "../../../src/types";

const TENANT = "tenantId";
const AUDIENCE = "https://resolution-error-api.example.com";
const USER_ID = "email|userId";

type TestEnv = Awaited<ReturnType<typeof getTestServer>>["env"];

async function createRbacResourceServer(env: TestEnv) {
  await env.data.resourceServers.create(TENANT, {
    name: "Resolution error API",
    identifier: AUDIENCE,
    scopes: [
      { value: "read:data", description: "Read data" },
      { value: "update:users", description: "Update users" },
    ],
    options: { enforce_policies: true, token_dialect: "access_token" },
  });
}

// Make the user's effective-permission read (direct + role + group
// permissions) reject, as a failed storage read would.
function failPermissionResolution(env: TestEnv) {
  const userGroups = env.data.userGroups;
  if (!userGroups?.listEffectivePermissions) {
    throw new Error("test adapter has no userGroups.listEffectivePermissions");
  }
  return vi
    .spyOn(userGroups, "listEffectivePermissions")
    .mockRejectedValue(new Error("read failed"));
}

async function seedRefreshToken(
  env: TestEnv,
  opts: { rotating: boolean; idle_expires_at?: string; session_id?: string },
) {
  const { lookup, secret } = generateRefreshTokenParts();
  const id = ulid();
  const inOneHour = new Date(Date.now() + 3600 * 1000).toISOString();
  await env.data.refreshTokens.create(TENANT, {
    id,
    login_id: "resolution-error-login",
    user_id: USER_ID,
    client_id: "clientId",
    device: {
      last_ip: "",
      initial_ip: "",
      last_user_agent: "",
      initial_user_agent: "",
      initial_asn: "",
      last_asn: "",
    },
    resource_servers: [
      { audience: AUDIENCE, scopes: "openid offline_access update:users" },
    ],
    rotating: opts.rotating,
    token_lookup: lookup,
    token_hash: await hashRefreshTokenSecret(secret),
    family_id: id,
    expires_at: inOneHour,
    idle_expires_at: opts.idle_expires_at ?? inOneHour,
    ...(opts.session_id ? { session_id: opts.session_id } : {}),
  });
  return { id, wire: formatRefreshToken(lookup, secret) };
}

function exchangeRefreshToken(
  oauthApp: Awaited<ReturnType<typeof getTestServer>>["oauthApp"],
  env: TestEnv,
  refreshToken: string,
) {
  return testClient(oauthApp, env).oauth.token.$post(
    // @ts-expect-error - testClient type requires both form and json
    {
      form: {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: "clientId",
        client_secret: "clientSecret",
      },
    },
    { headers: { "tenant-id": TENANT } },
  );
}

async function expectServerError(response: Response) {
  expect(response.status).toBe(500);
  const body: unknown = await response.json();
  expect(body).toMatchObject({ error: "server_error" });
  expect(body).not.toHaveProperty("access_token");
  expect(body).not.toHaveProperty("refresh_token");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("token issuance when scope and permission resolution fails", () => {
  it("client_credentials returns server_error and issues no token", async () => {
    const { oauthApp, env } = await getTestServer();
    await createRbacResourceServer(env);
    await env.data.clientGrants.create(TENANT, {
      client_id: "clientId",
      audience: AUDIENCE,
      scope: ["read:data"],
    });
    const spy = vi
      .spyOn(env.data.clientGrants, "list")
      .mockRejectedValue(new Error("read failed"));

    const response = await testClient(oauthApp, env).oauth.token.$post(
      // @ts-expect-error - testClient type requires both form and json
      {
        form: {
          grant_type: "client_credentials",
          client_id: "clientId",
          client_secret: "clientSecret",
          audience: AUDIENCE,
          scope: "read:data",
        },
      },
    );

    expect(spy).toHaveBeenCalled();
    await expectServerError(response);
  });

  it("authorization_code returns server_error and issues no tokens", async () => {
    const { oauthApp, env } = await getTestServer();
    await createRbacResourceServer(env);

    const loginSession = await env.data.loginSessions.create(TENANT, {
      authParams: {
        client_id: "clientId",
        audience: AUDIENCE,
        scope: "openid update:users",
        redirect_uri: "https://example.com/callback",
        response_type: AuthorizationResponseType.CODE,
      },
      expires_at: new Date(Date.now() + 600000).toISOString(),
      csrf_token: "csrf-resolution-error",
    });
    await env.data.codes.create(TENANT, {
      code_id: "resolution-error-code",
      user_id: USER_ID,
      code_type: "authorization_code",
      login_id: loginSession.id,
      expires_at: new Date(Date.now() + 600000).toISOString(),
      redirect_uri: "https://example.com/callback",
    });
    const spy = failPermissionResolution(env);

    const response = await testClient(oauthApp, env).oauth.token.$post(
      // @ts-expect-error - testClient type requires both form and json
      {
        form: {
          grant_type: "authorization_code",
          client_id: "clientId",
          client_secret: "clientSecret",
          code: "resolution-error-code",
          redirect_uri: "https://example.com/callback",
        },
      },
    );

    expect(spy).toHaveBeenCalled();
    await expectServerError(response);
  });

  it("refresh_token returns server_error and issues no tokens", async () => {
    const { oauthApp, env } = await getTestServer();
    await createRbacResourceServer(env);
    const seeded = await seedRefreshToken(env, { rotating: false });
    const spy = failPermissionResolution(env);

    const response = await exchangeRefreshToken(oauthApp, env, seeded.wire);

    expect(spy).toHaveBeenCalled();
    await expectServerError(response);
  });

  it("refresh_token leaves a rotating token unrotated, so it still works once resolution recovers", async () => {
    const { oauthApp, env } = await getTestServer();
    await createRbacResourceServer(env);
    const seeded = await seedRefreshToken(env, { rotating: true });
    const spy = failPermissionResolution(env);

    await expectServerError(
      await exchangeRefreshToken(oauthApp, env, seeded.wire),
    );
    expect(spy).toHaveBeenCalled();

    const afterFailure = await env.data.refreshTokens.get(TENANT, seeded.id);
    expect(afterFailure?.rotated_at).toBeUndefined();
    expect(afterFailure?.rotated_to).toBeUndefined();
    const family = await env.data.refreshTokens.list(TENANT, {
      q: `user_id:${USER_ID}`,
    });
    expect(
      family.refresh_tokens.filter((token) => token.family_id === seeded.id),
    ).toHaveLength(1);

    spy.mockRestore();
    const retry = await exchangeRefreshToken(oauthApp, env, seeded.wire);
    expect(retry.status).toBe(200);
    const body: unknown = await retry.json();
    expect(body).toHaveProperty("access_token");
    expect(body).toHaveProperty("refresh_token");

    const afterRetry = await env.data.refreshTokens.get(TENANT, seeded.id);
    expect(afterRetry?.rotated_at).toBeDefined();
  });

  it("refresh_token leaves a non-rotating token's idle window and session untouched", async () => {
    const { oauthApp, env } = await getTestServer();
    await createRbacResourceServer(env);
    await env.data.clients.update(TENANT, "clientId", {
      refresh_token: {
        rotation_type: "non-rotating",
        idle_token_lifetime: 30 * 60,
      },
    });
    const idleExpiresAt = new Date(Date.now() + 60 * 1000).toISOString();
    const seeded = await seedRefreshToken(env, {
      rotating: false,
      idle_expires_at: idleExpiresAt,
    });
    const spy = failPermissionResolution(env);

    await expectServerError(
      await exchangeRefreshToken(oauthApp, env, seeded.wire),
    );
    expect(spy).toHaveBeenCalled();

    const afterFailure = await env.data.refreshTokens.get(TENANT, seeded.id);
    expect(afterFailure?.idle_expires_at).toBe(idleExpiresAt);
    expect(afterFailure?.last_exchanged_at).toBeUndefined();

    spy.mockRestore();
    const retry = await exchangeRefreshToken(oauthApp, env, seeded.wire);
    expect(retry.status).toBe(200);

    const afterRetry = await env.data.refreshTokens.get(TENANT, seeded.id);
    expect(afterRetry?.last_exchanged_at).toBeDefined();
    expect(
      new Date(afterRetry?.idle_expires_at ?? 0).getTime(),
    ).toBeGreaterThan(new Date(idleExpiresAt).getTime());
  });

  it("refresh_token revokes the rotated child when the session is revoked during resolution", async () => {
    const { oauthApp, env } = await getTestServer();
    await createRbacResourceServer(env);
    const sessionId = "session-revoked-mid-exchange";
    const seeded = await seedRefreshToken(env, {
      rotating: true,
      session_id: sessionId,
    });
    const userGroups = env.data.userGroups;
    if (!userGroups?.listEffectivePermissions) {
      throw new Error("test adapter has no listEffectivePermissions");
    }
    const original = userGroups.listEffectivePermissions.bind(userGroups);
    // An admin revokes the session after the parent was validated but before
    // the rotation is written.
    vi.spyOn(userGroups, "listEffectivePermissions").mockImplementation(
      async (...args: Parameters<typeof original>) => {
        await env.data.refreshTokens.revokeBySession(
          TENANT,
          sessionId,
          new Date().toISOString(),
        );
        return original(...args);
      },
    );

    const response = await exchangeRefreshToken(oauthApp, env, seeded.wire);

    expect(response.status).toBe(403);
    const body: unknown = await response.json();
    expect(body).toMatchObject({ error: "invalid_grant" });
    expect(body).not.toHaveProperty("access_token");
    const { refresh_tokens } = await env.data.refreshTokens.list(TENANT, {
      q: `user_id:${USER_ID}`,
    });
    const family = refresh_tokens.filter(
      (token) => token.family_id === seeded.id,
    );
    // The parent and the child the exchange wrote, both revoked.
    expect(family).toHaveLength(2);
    expect(family.every((token) => !!token.revoked_at)).toBe(true);
  });

  it("completeLogin (implicit) rejects with server_error and issues no tokens", async () => {
    const { env } = await getTestServer();
    await createRbacResourceServer(env);
    const ctx = {
      env,
      var: { tenant_id: TENANT },
    } as Context<{ Bindings: Bindings; Variables: Variables }>;

    const client = await getEnrichedClient(env, "clientId");
    const user = await getPrimaryUserByEmail({
      userAdapter: env.data.users,
      tenant_id: TENANT,
      email: "foo@example.com",
    });
    if (!client || !user) throw new Error("fixture missing");
    const spy = failPermissionResolution(env);

    const result = completeLogin(ctx, {
      authParams: {
        client_id: "clientId",
        audience: AUDIENCE,
        scope: "openid update:users",
      },
      client,
      user,
      session_id: "session_id",
      responseType: AuthorizationResponseType.TOKEN,
    });

    await expect(result).rejects.toMatchObject({ status: 500 });
    await expect(result).rejects.toThrow("server_error");
    expect(spy).toHaveBeenCalled();
  });
});
