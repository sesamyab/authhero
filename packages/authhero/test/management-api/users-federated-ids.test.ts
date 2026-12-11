import { describe, it, expect } from "vitest";
import { getAdminToken } from "../helpers/token";
import { getTestServer } from "../helpers/test-server";

// User ids of oidc, okta, oauth2 and samlp connections include the
// connection's name (`oidc|{connection}|{sub}`), as in Auth0. The management
// API builds, parses and addresses them the same way a login does.

const CONNECTION = "partner";
const CONNECTION_ID = "con_partner";

async function setup(strategy = "oidc") {
  const { managementApp, env } = await getTestServer();
  const token = await getAdminToken();
  await env.data.connections.create("tenantId", {
    id: CONNECTION_ID,
    name: CONNECTION,
    strategy,
    options: {},
  });

  const request = (method: string, path: string, body?: unknown) =>
    managementApp.request(
      path,
      {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": "tenantId",
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    );

  return { env, request };
}

describe("POST /api/v2/users on connections whose ids include the connection", () => {
  it.each(["oidc", "okta", "oauth2", "samlp"])(
    "creates %s|{connection}|{id}",
    async (strategy) => {
      const { request } = await setup(strategy);

      const response = await request("POST", "/users", {
        connection: CONNECTION,
        user_id: "sub-1",
        email: "one@example.com",
      });

      expect(response.status).toBe(201);
      const created = await response.json();
      expect(created).toMatchObject({
        user_id: `${strategy}|${CONNECTION}|sub-1`,
        connection: CONNECTION,
      });
      expect(created.identities[0]).toMatchObject({
        provider: strategy,
        connection: CONNECTION,
        user_id: `${CONNECTION}|sub-1`,
      });
    },
  );

  it("stores the connection's name and prefixes an id given with its provider", async () => {
    const { request } = await setup();

    const response = await request("POST", "/users", {
      connection: CONNECTION_ID,
      user_id: "oidc|sub-2",
      email: "two@example.com",
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      user_id: `oidc|${CONNECTION}|sub-2`,
      connection: CONNECTION,
    });
  });

  it("does not prefix an id that already includes the connection", async () => {
    const { request } = await setup();

    const response = await request("POST", "/users", {
      connection: CONNECTION,
      user_id: `oidc|${CONNECTION}|sub-3`,
      email: "three@example.com",
    });

    expect(response.status).toBe(201);
    expect((await response.json()).user_id).toBe(`oidc|${CONNECTION}|sub-3`);
  });
});

describe("addressing users whose ids include the connection", () => {
  it("gets, links and unlinks them", async () => {
    const { request, env } = await setup();
    await env.data.users.create("tenantId", {
      user_id: "oidc|partner|primary",
      email: "primary@example.com",
      provider: "oidc",
      connection: CONNECTION,
      is_social: false,
    });
    await env.data.users.create("tenantId", {
      user_id: "oidc|partner|secondary",
      email: "secondary@example.com",
      provider: "oidc",
      connection: CONNECTION,
      is_social: false,
    });

    const get = await request(
      "GET",
      `/users/${encodeURIComponent("oidc|partner|primary")}`,
    );
    expect(get.status).toBe(200);
    expect((await get.json()).user_id).toBe("oidc|partner|primary");

    const link = await request(
      "POST",
      `/users/${encodeURIComponent("oidc|partner|primary")}/identities`,
      { provider: "oidc", user_id: "partner|secondary" },
    );
    expect(link.status).toBe(201);
    const identities = await link.json();
    expect(identities).toContainEqual(
      expect.objectContaining({
        provider: "oidc",
        user_id: "partner|secondary",
        connection: CONNECTION,
      }),
    );

    const unlink = await request(
      "DELETE",
      `/users/${encodeURIComponent("oidc|partner|primary")}/identities/oidc/${encodeURIComponent("partner|secondary")}`,
    );
    expect(unlink.status).toBe(200);
    const secondary = await env.data.users.get(
      "tenantId",
      "oidc|partner|secondary",
    );
    expect(secondary?.linked_to).toBeFalsy();
  });
});

describe("a person who signs in through two connections", () => {
  it("can get the second connection's user created without an email and linked", async () => {
    const { request, env } = await setup();
    await env.data.connections.create("tenantId", {
      id: "con_other",
      name: "other",
      strategy: "oidc",
      options: {},
    });
    await env.data.users.create("tenantId", {
      user_id: "oidc|partner|sub-a",
      email: "same@example.com",
      provider: "oidc",
      connection: CONNECTION,
      is_social: false,
    });

    const created = await request("POST", "/users", {
      connection: "other",
      user_id: "sub-b",
    });
    expect(created.status).toBe(201);
    expect((await created.json()).user_id).toBe("oidc|other|sub-b");

    const link = await request(
      "POST",
      `/users/${encodeURIComponent("oidc|partner|sub-a")}/identities`,
      { provider: "oidc", user_id: "other|sub-b" },
    );
    expect(link.status).toBe(201);
  });
});

describe("PATCH /api/v2/connections/:id", () => {
  it.each(["oidc", "okta", "oauth2", "samlp"])(
    "does not rename a %s connection",
    async (strategy) => {
      const { request, env } = await setup(strategy);

      const response = await request("PATCH", `/connections/${CONNECTION_ID}`, {
        name: "renamed",
      });

      expect(response.status).toBe(400);
      expect(
        (await env.data.connections.get("tenantId", CONNECTION_ID))?.name,
      ).toBe(CONNECTION);
    },
  );

  it("accepts the unchanged name of an oidc connection", async () => {
    const { request } = await setup();

    const response = await request("PATCH", `/connections/${CONNECTION_ID}`, {
      name: CONNECTION,
      display_name: "Partner",
    });

    expect(response.status).toBe(200);
  });
});
