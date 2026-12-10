import { describe, it, expect, vi, beforeEach } from "vitest";
import { Context } from "hono";
import { testClient } from "hono/testing";
import { HTTPException } from "hono/http-exception";
import { AuthorizationResponseType } from "@authhero/adapter-interfaces";
import * as effectiveAuthorization from "../../src/helpers/effective-authorization";
import { completeLogin } from "../../src/authentication-flows/common";
import { JSONHTTPException } from "../../src/errors/json-http-exception";
import { getEnrichedClient } from "../../src/helpers/client";
import { getPrimaryUserByEmail } from "../../src/helpers/users";
import { Bindings, Variables } from "../../src/types";
import { getTestServer } from "../helpers/test-server";

// When the user's permissions can't be resolved, no tokens are issued: the
// token endpoint and completeLogin answer server_error instead of minting
// tokens with the requested scopes.

vi.mock("../../src/helpers/effective-authorization", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("../../src/helpers/effective-authorization")
    >();
  return {
    ...original,
    resolveUserPermissionNames: vi.fn(original.resolveUserPermissionNames),
  };
});

const TENANT_ID = "tenantId";
const AUDIENCE = "https://permission-resolution.example.com";
const REQUESTED_SCOPE = "read:items write:items";

type TestServer = Awaited<ReturnType<typeof getTestServer>>;
type Env = TestServer["env"];

const resolver = vi.mocked(effectiveAuthorization.resolveUserPermissionNames);

beforeEach(() => {
  resolver.mockClear();
});

async function createResourceServer(env: Env) {
  await env.data.resourceServers.create(TENANT_ID, {
    name: "Permission resolution API",
    identifier: AUDIENCE,
    scopes: [{ value: "read:items" }, { value: "write:items" }],
    options: { enforce_policies: true, token_dialect: "access_token" },
  });
}

async function exchangeCode(
  env: Env,
  oauthApp: TestServer["oauthApp"],
  codeId: string,
) {
  const user = await getPrimaryUserByEmail({
    userAdapter: env.data.users,
    tenant_id: TENANT_ID,
    email: "foo@example.com",
  });
  if (!user) throw new Error("Test user not found");

  const loginSession = await env.data.loginSessions.create(TENANT_ID, {
    authParams: {
      client_id: "clientId",
      audience: AUDIENCE,
      scope: REQUESTED_SCOPE,
      redirect_uri: "https://example.com/callback",
      response_type: AuthorizationResponseType.CODE,
    },
    expires_at: new Date(Date.now() + 600000).toISOString(),
    csrf_token: `csrf-${codeId}`,
  });
  await env.data.codes.create(TENANT_ID, {
    code_id: codeId,
    user_id: user.user_id,
    code_type: "authorization_code",
    login_id: loginSession.id,
    expires_at: new Date(Date.now() + 600000).toISOString(),
    redirect_uri: "https://example.com/callback",
  });

  const client = testClient(oauthApp, env);
  // @ts-expect-error - testClient type requires both form and json
  return client.oauth.token.$post({
    form: {
      grant_type: "authorization_code",
      client_id: "clientId",
      client_secret: "clientSecret",
      code: codeId,
      redirect_uri: "https://example.com/callback",
    },
  });
}

describe("permission resolution errors", () => {
  it("token endpoint answers server_error and issues no tokens", async () => {
    const { oauthApp, env } = await getTestServer();
    await createResourceServer(env);
    resolver.mockRejectedValueOnce(new Error("read failed"));

    const response = await exchangeCode(env, oauthApp, "resolution-fails");

    expect(resolver).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toMatchObject({ error: "server_error" });
    expect(body).not.toHaveProperty("access_token");
  });

  it("token endpoint passes an HTTP error from resolution through unchanged", async () => {
    const { oauthApp, env } = await getTestServer();
    await createResourceServer(env);
    resolver.mockRejectedValueOnce(
      new JSONHTTPException(403, {
        error: "access_denied",
        error_description: "denied",
      }),
    );

    const response = await exchangeCode(env, oauthApp, "resolution-denied");

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "access_denied" });
  });

  it("token endpoint narrows the scopes when resolution succeeds", async () => {
    const { oauthApp, env } = await getTestServer();
    await createResourceServer(env);

    const response = await exchangeCode(env, oauthApp, "resolution-works");

    expect(resolver).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { scope?: string };
    expect(body.scope ?? "").not.toContain("write:items");
  });

  it("completeLogin throws server_error and issues no tokens", async () => {
    const { env } = await getTestServer();
    await createResourceServer(env);
    const ctx = { env, var: { tenant_id: TENANT_ID } } as Context<{
      Bindings: Bindings;
      Variables: Variables;
    }>;
    const client = await getEnrichedClient(env, "clientId");
    const user = await getPrimaryUserByEmail({
      userAdapter: env.data.users,
      tenant_id: TENANT_ID,
      email: "foo@example.com",
    });
    if (!client || !user) throw new Error("Client or user not found");
    resolver.mockRejectedValueOnce(new Error("read failed"));

    const result = completeLogin(ctx, {
      authParams: {
        client_id: "clientId",
        audience: AUDIENCE,
        scope: REQUESTED_SCOPE,
      },
      client,
      user,
      session_id: "session_id",
    });

    const error = await result.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HTTPException);
    if (!(error instanceof HTTPException)) return;
    expect(error.status).toBe(500);
    expect(JSON.parse(error.message)).toMatchObject({ error: "server_error" });
  });
});
