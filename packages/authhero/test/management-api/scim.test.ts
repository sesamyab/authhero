import { describe, it, expect } from "vitest";
import { getAdminToken } from "../helpers/token";
import { getTestServer } from "../helpers/test-server";

const TENANT = "tenantId";

async function createConnection(
  env: Awaited<ReturnType<typeof getTestServer>>["env"],
  overrides: { name?: string; strategy?: string } = {},
) {
  return env.data.connections.create(TENANT, {
    name: overrides.name ?? "okta-scim",
    strategy: overrides.strategy ?? "okta",
    options: {},
  });
}

function auth(token: string) {
  return {
    authorization: `Bearer ${token}`,
    "tenant-id": TENANT,
    "content-type": "application/json",
  };
}

describe("management-api SCIM configuration", () => {
  it("runs the full configuration + token lifecycle", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();
    const connection = await createConnection(env);
    const base = `/connections/${connection.id}/scim-configuration`;

    // No configuration yet.
    const missing = await managementApp.request(
      base,
      { headers: auth(token) },
      env,
    );
    expect(missing.status).toBe(404);

    // Create.
    const created = await managementApp.request(
      base,
      {
        method: "POST",
        headers: auth(token),
        body: JSON.stringify({
          mapping: [{ scim: "userName", auth0: "email" }],
        }),
      },
      env,
    );
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody).toMatchObject({
      connection_id: connection.id,
      connection_name: "okta-scim",
      strategy: "okta",
      user_id_attribute: "externalId",
      mapping: [{ scim: "userName", auth0: "email" }],
    });

    // Duplicate create → 409.
    const dup = await managementApp.request(
      base,
      {
        method: "POST",
        headers: auth(token),
        body: JSON.stringify({}),
      },
      env,
    );
    expect(dup.status).toBe(409);

    // Get.
    const got = await managementApp.request(
      base,
      { headers: auth(token) },
      env,
    );
    expect(got.status).toBe(200);
    expect(await got.json()).toMatchObject({ connection_id: connection.id });

    // Default mapping.
    const defaults = await managementApp.request(
      `${base}/default-mapping`,
      { headers: auth(token) },
      env,
    );
    expect(defaults.status).toBe(200);
    const defaultsBody = await defaults.json();
    expect(defaultsBody.user_id_attribute).toBe("externalId");
    expect(Array.isArray(defaultsBody.mapping)).toBe(true);

    // Patch.
    const patched = await managementApp.request(
      base,
      {
        method: "PATCH",
        headers: auth(token),
        body: JSON.stringify({ user_id_attribute: "userName" }),
      },
      env,
    );
    expect(patched.status).toBe(200);
    expect((await patched.json()).user_id_attribute).toBe("userName");

    // Create a token — raw secret returned once.
    const mintRes = await managementApp.request(
      `${base}/tokens`,
      {
        method: "POST",
        headers: auth(token),
        body: JSON.stringify({ scopes: ["read:users", "write:users"] }),
      },
      env,
    );
    expect(mintRes.status).toBe(201);
    const minted = await mintRes.json();
    expect(minted.token).toBeTruthy();
    expect(minted.scopes).toEqual(["read:users", "write:users"]);
    const tokenId = minted.token_id;

    // List tokens — no raw secret.
    const listRes = await managementApp.request(
      `${base}/tokens`,
      { headers: auth(token) },
      env,
    );
    expect(listRes.status).toBe(200);
    const list = await listRes.json();
    expect(list).toHaveLength(1);
    expect(list[0].token_id).toBe(tokenId);
    expect(list[0].token).toBeUndefined();

    // Delete token.
    const delTok = await managementApp.request(
      `${base}/tokens/${tokenId}`,
      { method: "DELETE", headers: auth(token) },
      env,
    );
    expect(delTok.status).toBe(204);

    // Mint a second token, then delete the configuration: its tokens go with
    // it, since a token is meaningless without a configuration.
    const second = await managementApp.request(
      `${base}/tokens`,
      { method: "POST", headers: auth(token), body: JSON.stringify({}) },
      env,
    );
    expect(second.status).toBe(201);

    // Delete configuration.
    const delCfg = await managementApp.request(
      base,
      { method: "DELETE", headers: auth(token) },
      env,
    );
    expect(delCfg.status).toBe(204);

    expect(
      await env.data.scimTokens!.listByConnection(TENANT, connection.id),
    ).toEqual([]);

    const afterDelete = await managementApp.request(
      base,
      { headers: auth(token) },
      env,
    );
    expect(afterDelete.status).toBe(404);
  });

  it.each([
    ["samlp", "userName"],
    ["oidc", "externalId"],
    ["okta", "externalId"],
    ["waad", "externalId"],
  ])(
    "defaults user_id_attribute for %s to %s, and keeps an explicit value",
    async (strategy, expected) => {
      const { managementApp, env } = await getTestServer();
      const token = await getAdminToken();
      const connection = await createConnection(env, {
        name: "default-conn",
        strategy,
      });
      const base = `/connections/${connection.id}/scim-configuration`;
      const request = (method: string, path = "", body?: unknown) =>
        managementApp.request(
          `${base}${path}`,
          {
            method,
            headers: auth(token),
            ...(body ? { body: JSON.stringify(body) } : {}),
          },
          env,
        );

      const defaults = await request("GET", "/default-mapping");
      expect((await defaults.json()).user_id_attribute).toBe(expected);

      const created = await request("POST", "", {});
      expect(created.status).toBe(201);
      expect((await created.json()).user_id_attribute).toBe(expected);

      const other = expected === "userName" ? "externalId" : "userName";
      await request("DELETE");
      const explicit = await request("POST", "", { user_id_attribute: other });
      expect((await explicit.json()).user_id_attribute).toBe(other);
    },
  );

  it("accepts only user_id_attribute paths that can be read", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();
    const connection = await createConnection(env);
    const save = (method: string, user_id_attribute: string) =>
      managementApp.request(
        `/connections/${connection.id}/scim-configuration`,
        {
          method,
          headers: auth(token),
          body: JSON.stringify({ user_id_attribute }),
        },
        env,
      );
    const unreadable = ["", " ", "name..givenName", "emails[primary].value"];

    for (const path of unreadable) {
      expect((await save("POST", path)).status).toBe(400);
    }
    expect((await save("POST", "externalId")).status).toBe(201);
    for (const path of unreadable) {
      expect((await save("PATCH", path)).status).toBe(400);
    }
    for (const path of [
      "userName",
      "name.givenName",
      "emails[primary eq true].value",
      'emails[type eq "work"].value',
    ]) {
      const response = await save("PATCH", path);
      expect(response.status).toBe(200);
      expect((await response.json()).user_id_attribute).toBe(path);
    }
  });

  it("answers 409 to concurrent creates of the same configuration", async () => {
    // Every request passes the existence check before any of them writes.
    const { managementApp, env } = await getTestServer({
      wrapDataAdapter: (data) => ({
        ...data,
        scimConfigurations: {
          ...data.scimConfigurations!,
          get: async () => null,
        },
      }),
    });
    const token = await getAdminToken();
    const connection = await createConnection(env);
    const create = () =>
      managementApp.request(
        `/connections/${connection.id}/scim-configuration`,
        { method: "POST", headers: auth(token), body: JSON.stringify({}) },
        env,
      );
    const statuses = (await Promise.all([create(), create()])).map(
      (response) => response.status,
    );
    expect(statuses.sort()).toEqual([201, 409]);
  });

  it("404s the default mapping of an unknown connection", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();
    const res = await managementApp.request(
      "/connections/con_missing/scim-configuration/default-mapping",
      { headers: auth(token) },
      env,
    );
    expect(res.status).toBe(404);
  });

  it("only deletes a token through its own connection", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();
    const owner = await createConnection(env, { name: "token-owner" });
    const other = await createConnection(env, { name: "token-bystander" });

    for (const connection of [owner, other]) {
      const created = await managementApp.request(
        `/connections/${connection.id}/scim-configuration`,
        { method: "POST", headers: auth(token), body: JSON.stringify({}) },
        env,
      );
      expect(created.status).toBe(201);
    }

    const mintRes = await managementApp.request(
      `/connections/${owner.id}/scim-configuration/tokens`,
      { method: "POST", headers: auth(token), body: JSON.stringify({}) },
      env,
    );
    const { token_id } = await mintRes.json();

    // Addressed under the wrong connection → not found, and still alive.
    const crossDelete = await managementApp.request(
      `/connections/${other.id}/scim-configuration/tokens/${token_id}`,
      { method: "DELETE", headers: auth(token) },
      env,
    );
    expect(crossDelete.status).toBe(404);
    expect(await env.data.scimTokens!.get(TENANT, token_id)).not.toBeNull();

    const ownDelete = await managementApp.request(
      `/connections/${owner.id}/scim-configuration/tokens/${token_id}`,
      { method: "DELETE", headers: auth(token) },
      env,
    );
    expect(ownDelete.status).toBe(204);
    expect(await env.data.scimTokens!.get(TENANT, token_id)).toBeNull();
  });

  it("404s when the connection does not exist", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();

    const res = await managementApp.request(
      "/connections/con_missing/scim-configuration",
      {
        method: "POST",
        headers: auth(token),
        body: JSON.stringify({}),
      },
      env,
    );
    expect(res.status).toBe(404);
  });

  it("rejects unauthenticated requests", async () => {
    const { managementApp, env } = await getTestServer();
    const connection = await createConnection(env, { name: "unauth-conn" });

    const res = await managementApp.request(
      `/connections/${connection.id}/scim-configuration`,
      { headers: { "tenant-id": TENANT } },
      env,
    );
    expect(res.status).toBe(401);
  });

  it("requires a configuration before minting a token", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();
    const connection = await createConnection(env, { name: "no-config-conn" });

    const res = await managementApp.request(
      `/connections/${connection.id}/scim-configuration/tokens`,
      {
        method: "POST",
        headers: auth(token),
        body: JSON.stringify({}),
      },
      env,
    );
    expect(res.status).toBe(404);
  });
  it("refuses a mapping the SCIM endpoint could not apply safely", async () => {
    const { managementApp, env } = await getTestServer();
    const token = await getAdminToken();
    const connection = await createConnection(env);
    const base = `/connections/${connection.id}/scim-configuration`;
    const send = (method: string, body: unknown) =>
      managementApp.request(
        base,
        { method, headers: auth(token), body: JSON.stringify(body) },
        env,
      );

    const unsafe = await send("POST", {
      mapping: [
        { scim: "userName", auth0: "email" },
        { scim: "displayName", auth0: "linked_to" },
      ],
    });
    expect(unsafe.status).toBe(400);
    const body = await unsafe.json();
    expect(body).toMatchObject({
      statusCode: 400,
      error: "Bad Request",
      errorCode: "invalid_body",
    });
    expect(body.message).toMatch(
      /^Payload validation error: '.*linked_to.*' on property mapping\[1\]\.auth0\.$/,
    );

    const created = await send("POST", {
      mapping: [
        { scim: "userName", auth0: "email" },
        {
          scim: "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department",
          auth0: "app_metadata.department",
        },
      ],
    });
    expect(created.status).toBe(201);

    for (const mapping of [
      [{ scim: "title", auth0: "app_metadata.title" }],
      [
        { scim: "userName", auth0: "email" },
        { scim: "title", auth0: "app_metadata.__proto__" },
      ],
      [
        { scim: "userName", auth0: "email" },
        { scim: "password", auth0: "app_metadata.secret" },
      ],
    ]) {
      const response = await send("PATCH", { mapping });
      expect(response.status, JSON.stringify(mapping)).toBe(400);
    }

    // Nothing was stored by the refused updates.
    const current = await managementApp.request(
      base,
      { headers: auth(token) },
      env,
    );
    expect((await current.json()).mapping).toHaveLength(2);
  });
});
