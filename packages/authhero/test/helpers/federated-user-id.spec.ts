import { describe, it, expect } from "vitest";
import { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { User } from "@authhero/adapter-interfaces";
import { getTestServer } from "./test-server";
import {
  buildFederatedSubject,
  buildFederatedUserId,
  legacyFederatedUserId,
  userIdIncludesConnection,
} from "../../src/helpers/federated-user-id";
import { getOrCreateUserByProvider } from "../../src/helpers/users";
import { getEnrichedClient } from "../../src/helpers/client";
import { Bindings, Variables } from "../../src/types";

type TestEnv = Awaited<ReturnType<typeof getTestServer>>["env"];
type HelperContext = Context<{ Bindings: Bindings; Variables: Variables }>;

/** getOrCreateUserByProvider reads only these context members. */
function createCtx(env: TestEnv): HelperContext {
  const ctx = {
    env,
    req: {
      method: "GET",
      url: "http://localhost/login/callback",
      path: "/login/callback",
      header: () => undefined,
      query: () => undefined,
      queries: () => ({}),
    },
    set: () => {},
    get executionCtx(): never {
      throw new Error("no execution context");
    },
    var: { ip: "127.0.0.1" },
  };
  return ctx as unknown as HelperContext;
}

describe("federated user ids", () => {
  it.each(["samlp", "oidc", "okta", "oauth2"])(
    "%s ids include the connection",
    (strategy) => {
      const connection = { name: "partner", strategy };
      expect(userIdIncludesConnection(strategy)).toBe(true);
      expect(buildFederatedSubject(connection, "sub|1")).toBe("partner|sub|1");
      expect(buildFederatedUserId(connection, "sub|1")).toBe(
        `${strategy}|partner|sub|1`,
      );
    },
  );

  it.each([
    "waad",
    "adfs",
    "google-oauth2",
    "github",
    "Username-Password-Authentication",
  ])("%s ids do not include the connection", (strategy) => {
    const connection = { name: "partner", strategy };
    expect(userIdIncludesConnection(strategy)).toBe(false);
    expect(buildFederatedUserId(connection, "abc")).toBe(`${strategy}|abc`);
  });
});

describe("legacyFederatedUserId", () => {
  it.each(["oidc", "okta", "oauth2"])(
    "gives %s the id without the connection",
    (strategy) => {
      expect(
        legacyFederatedUserId({ name: "partner", strategy }, "sub-1"),
      ).toBe(`${strategy}|sub-1`);
    },
  );

  it.each(["samlp", "waad", "google-oauth2"])(
    "has no older id for %s",
    (strategy) => {
      expect(
        legacyFederatedUserId({ name: "partner", strategy }, "sub-1"),
      ).toBeUndefined();
    },
  );

  it("has no older id for a value that starts with the connection name", () => {
    expect(
      legacyFederatedUserId(
        { name: "partner", strategy: "oidc" },
        "partner|sub-1",
      ),
    ).toBeUndefined();
  });
});

describe("getOrCreateUserByProvider with a deactivated identity", () => {
  const social = {
    username: "jane@example.com",
    provider: "google-oauth2",
    connection: "google-oauth2",
    userId: "1234",
    isSocial: true,
  };

  async function createPrimaryAndIdentity(env: TestEnv, blocked: boolean) {
    await env.data.users.create("tenantId", {
      user_id: "auth2|primary",
      email: "jane@example.com",
      email_verified: true,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
    });
    await env.data.users.create("tenantId", {
      user_id: "google-oauth2|1234",
      email: "jane@example.com",
      email_verified: true,
      provider: "google-oauth2",
      connection: "google-oauth2",
      is_social: true,
      linked_to: "auth2|primary",
      blocked,
    });
  }

  it("refuses a blocked identity that is linked to an active user", async () => {
    const { env } = await getTestServer();
    const client = await getEnrichedClient(env, "clientId", "tenantId");
    await createPrimaryAndIdentity(env, true);

    const error = await getOrCreateUserByProvider(createCtx(env), {
      client,
      ...social,
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(HTTPException);
    expect(error).toMatchObject({ status: 400 });
    expect(JSON.parse(error instanceof Error ? error.message : "")).toEqual({
      error: "access_denied",
      error_description: "User is blocked",
    });
  });

  it("signs an active linked identity in as the primary", async () => {
    const { env } = await getTestServer();
    const client = await getEnrichedClient(env, "clientId", "tenantId");
    await createPrimaryAndIdentity(env, false);

    const user = await getOrCreateUserByProvider(createCtx(env), {
      client,
      ...social,
    });

    expect(user.user_id).toBe("auth2|primary");
  });

  it("leaves a blocked user without links to the checks at token issuance", async () => {
    const { env } = await getTestServer();
    const client = await getEnrichedClient(env, "clientId", "tenantId");
    await env.data.users.create("tenantId", {
      user_id: "google-oauth2|1234",
      email: "jane@example.com",
      email_verified: true,
      provider: "google-oauth2",
      connection: "google-oauth2",
      is_social: true,
      blocked: true,
    });

    const user = await getOrCreateUserByProvider(createCtx(env), {
      client,
      ...social,
    });

    expect(user).toMatchObject({
      user_id: "google-oauth2|1234",
      blocked: true,
    });
  });
});

describe("getOrCreateUserByProvider for connection-scoped strategies", () => {
  const login = {
    username: "racer@example.com",
    provider: "oidc",
    connection: "partner-a",
    userId: "partner-a|sub-1",
    isSocial: false,
  };

  it("returns the concurrent winner when the first login races", async () => {
    const { env } = await getTestServer();
    const client = await getEnrichedClient(env, "clientId", "tenantId");
    const create = env.data.users.create;
    let winner: User | undefined;
    const ctx = createCtx({
      ...env,
      data: {
        ...env.data,
        users: {
          ...env.data.users,
          // Another request inserts the same user first; this insert loses.
          create: async (tenantId, user) => {
            winner = await create(tenantId, user);
            throw new HTTPException(409, { message: "User already exists" });
          },
        },
      },
    });

    const user = await getOrCreateUserByProvider(ctx, { client, ...login });

    expect(winner?.user_id).toBe("oidc|partner-a|sub-1");
    expect(user.user_id).toBe("oidc|partner-a|sub-1");
  });

  it("does not return another connection's user after a lost race", async () => {
    const { env } = await getTestServer();
    const client = await getEnrichedClient(env, "clientId", "tenantId");
    await env.data.users.create("tenantId", {
      user_id: "oidc|partner-b|other",
      email: "racer@example.com",
      provider: "oidc",
      connection: "partner-b",
      is_social: false,
    });

    await expect(
      getOrCreateUserByProvider(createCtx(env), { client, ...login }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("prefers the {strategy}|{connection}|{sub} id when both ids exist", async () => {
    const { env } = await getTestServer();
    const client = await getEnrichedClient(env, "clientId", "tenantId");
    for (const user_id of ["oidc|sub-1", "oidc|partner-a|sub-1"]) {
      await env.data.users.create("tenantId", {
        user_id,
        provider: "oidc",
        connection: "partner-a",
        is_social: false,
      });
    }

    const user = await getOrCreateUserByProvider(createCtx(env), {
      client,
      ...login,
      username: "partner-a.sub-1@localhost",
    });

    expect(user.user_id).toBe("oidc|partner-a|sub-1");
  });

  it("does not use a {strategy}|{connection}|{sub} row stored for another connection", async () => {
    const { env } = await getTestServer();
    const client = await getEnrichedClient(env, "clientId", "tenantId");
    await env.data.users.create("tenantId", {
      user_id: "oidc|partner-a|sub-1",
      provider: "oidc",
      connection: "partner-b",
      is_social: false,
    });

    await expect(
      getOrCreateUserByProvider(createCtx(env), {
        client,
        ...login,
        username: "partner-a.sub-1@localhost",
      }),
    ).rejects.toThrow();
    const stored = await env.data.users.get("tenantId", "oidc|partner-a|sub-1");
    expect(stored?.connection).toBe("partner-b");
  });
});
