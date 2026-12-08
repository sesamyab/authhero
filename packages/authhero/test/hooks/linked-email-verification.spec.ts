import { describe, it, expect } from "vitest";
import { getTestServer } from "../helpers/test-server";
import { addDataHooks } from "../../src/hooks";

/**
 * Tokens, /userinfo and hooks read the cluster root, so verification that
 * lives on a linked identity must be written to the root. Only identities
 * AuthHero verified itself (passwordless `email`, username/password) vouch for
 * the root's address, and only when it is the same address.
 */
function createMockCtx(env: any): any {
  return {
    req: {
      method: "PATCH",
      url: "http://test",
      path: "/test",
      header: () => undefined,
      queries: () => ({}),
    },
    env,
    var: {
      ip: "127.0.0.1",
      useragent: "test-agent",
      auth0_client: undefined,
      body: undefined,
      client_id: "test-client",
    },
  };
}

const tenantId = "tenantId";
const rootId = "auth2|root";
const email = "linked-verify@example.com";

async function setup() {
  const { env } = await getTestServer();
  const data = addDataHooks(createMockCtx(env), env.data);
  await env.data.users.create(tenantId, {
    user_id: rootId,
    email,
    email_verified: false,
    provider: "auth2",
    connection: "Username-Password-Authentication",
    is_social: false,
  });
  return { env, data };
}

async function rootVerified(env: any) {
  const root = await env.data.users.get(tenantId, rootId);
  return root!.email_verified;
}

describe("email verification propagates to the cluster root", () => {
  it("linking a verified passwordless identity verifies the root", async () => {
    const { env, data } = await setup();
    await env.data.users.create(tenantId, {
      user_id: "email|secondary",
      email,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
    });

    await data.users.update(tenantId, "email|secondary", {
      linked_to: rootId,
    });

    expect(await rootVerified(env)).toBe(true);
  });

  it("verifying a linked password identity verifies the root", async () => {
    const { env, data } = await setup();
    await env.data.users.create(tenantId, {
      user_id: "auth2|secondary",
      email: email.toUpperCase(),
      email_verified: false,
      provider: "auth2",
      connection: "other-db",
      is_social: false,
      linked_to: rootId,
    });

    await data.users.update(tenantId, "auth2|secondary", {
      email_verified: true,
    });

    expect(await rootVerified(env)).toBe(true);
  });

  it("does not verify the root from a different address", async () => {
    const { env, data } = await setup();
    await env.data.users.create(tenantId, {
      user_id: "email|secondary",
      email: "other@example.com",
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
    });

    await data.users.update(tenantId, "email|secondary", {
      linked_to: rootId,
    });

    expect(await rootVerified(env)).toBe(false);
  });

  it("does not verify the root from a social identity", async () => {
    const { env, data } = await setup();
    await env.data.users.create(tenantId, {
      user_id: "google-oauth2|secondary",
      email,
      email_verified: true,
      provider: "google-oauth2",
      connection: "google-oauth2",
      is_social: true,
    });

    await data.users.update(tenantId, "google-oauth2|secondary", {
      linked_to: rootId,
    });

    expect(await rootVerified(env)).toBe(false);
  });

  it("respects an explicit email_verified: false on the root", async () => {
    const { env, data } = await setup();
    await env.data.users.create(tenantId, {
      user_id: "email|secondary",
      email,
      email_verified: true,
      provider: "email",
      connection: "email",
      is_social: false,
      linked_to: rootId,
    });

    await data.users.update(tenantId, rootId, {
      email,
      email_verified: false,
    });

    expect(await rootVerified(env)).toBe(false);
  });
});
