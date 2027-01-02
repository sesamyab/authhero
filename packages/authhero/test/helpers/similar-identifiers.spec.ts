import { describe, expect, it } from "vitest";
import bcryptjs from "bcryptjs";
import { Strategy } from "@authhero/adapter-interfaces";
import { resolveLinkCandidates } from "../../src/helpers/link-candidates";
import { mintScimToken } from "../../src/helpers/scim/mint-token";
import { resumeUsersImports } from "../../src/helpers/users-import/process";
import { withLooseUserLookups } from "./loose-user-lookups";
import { getTestServer } from "./test-server";
import { getAdminToken } from "./token";

const TENANT = "tenantId";
const PLAIN = "jose@example.com";
const ACCENT = "josé@example.com";

/** A server whose user lookups ignore accents. */
async function setup() {
  const server = await getTestServer({ wrapDataAdapter: withLooseUserLookups });
  const { data } = server.env;
  const token = await getAdminToken();
  const createUser = (user_id: string, fields: Record<string, unknown>) =>
    data.users.create(TENANT, {
      user_id,
      email_verified: true,
      provider: user_id.split("|")[0] ?? "",
      connection: user_id.startsWith("auth0|")
        ? Strategy.USERNAME_PASSWORD
        : user_id.split("|")[0],
      is_social: false,
      ...fields,
    });
  const manage = (method: string, path: string, body: object) =>
    server.managementApp.request(
      path,
      {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": TENANT,
          ...(body instanceof FormData
            ? {}
            : { "content-type": "application/json" }),
        },
        body: body instanceof FormData ? body : JSON.stringify(body),
      },
      server.env,
    );
  return { ...server, data, createUser, manage };
}

describe("users-import with upsert", () => {
  async function importUser(
    { data, manage }: Awaited<ReturnType<typeof setup>>,
    entry: object,
  ) {
    const form = new FormData();
    form.set("connection_id", Strategy.USERNAME_PASSWORD);
    form.set("upsert", "true");
    form.set(
      "users",
      new File([JSON.stringify([entry])], "users.json", {
        type: "application/json",
      }),
    );
    const accepted = await manage("POST", "/jobs/users-imports", form);
    expect(accepted.status).toBe(202);
    for (let i = 0; i < 5; i++) {
      await resumeUsersImports(withLooseUserLookups(data), {
        maxOperations: 5,
      });
    }
  }
  const password_hash = bcryptjs.hashSync("Password1!", 10);

  it.each([
    ["email", { email: PLAIN }, { email: ACCENT }],
    [
      "username",
      { email: "new@example.com", username: "jose" },
      { email: "owner@example.com", username: "josé" },
    ],
    [
      "phone number",
      { email: "new@example.com", phone_number: "+46707123456" },
      { email: "owner@example.com", phone_number: "+4670712345\uff16" },
    ],
  ])("leaves a user with a similar %s alone", async (_, entry, owner) => {
    const server = await setup();
    const { data, createUser } = server;
    await createUser("email|owner", { ...owner, given_name: "Owner" });
    await importUser(server, {
      ...entry,
      given_name: "Imported",
      password_hash,
    });

    expect(await data.users.get(TENANT, "email|owner")).toMatchObject({
      ...owner,
      given_name: "Owner",
    });
    expect(await data.passwords.get(TENANT, "email|owner")).toBeFalsy();
    const { users } = await data.users.list(TENANT, { per_page: 50 });
    const imported = users.filter((u) => u.given_name === "Imported");
    expect(imported).toEqual([expect.objectContaining(entry)]);
  });

  it("updates the user with the same email when a similar one comes first", async () => {
    const server = await setup();
    const { data, createUser } = server;
    await createUser("email|a-other", { email: ACCENT, given_name: "Other" });
    await createUser("google-oauth2|b-own", { email: PLAIN });
    await importUser(server, { email: PLAIN, given_name: "Imported" });

    const name = async (id: string) =>
      (await data.users.get(TENANT, id))?.given_name;
    expect(await name("email|a-other")).toBe("Other");
    expect(await name("google-oauth2|b-own")).toBe("Imported");
  });
});

describe("SCIM filter by userName", () => {
  it.each([
    ["email", PLAIN, ACCENT],
    ["username", "jose", "josé"],
  ])("returns only the user with that %s", async (field, own, similar) => {
    const { app, env, data, createUser } = await setup();
    const connection = await data.connections.create(TENANT, {
      name: "enterprise",
      strategy: "oidc",
      options: {},
    });
    const minted = await mintScimToken();
    await data.scimConfigurations?.create(TENANT, {
      connection_id: connection.id,
      user_id_attribute: "externalId",
      mapping: [],
    });
    await data.scimTokens?.create(TENANT, {
      token_id: minted.token_id,
      connection_id: connection.id,
      token_hash: minted.token_hash,
      scopes: [],
    });
    await createUser("oidc|enterprise|own", {
      [field]: own,
      connection: "enterprise",
    });
    const find = async (userName: string) => {
      const filter = encodeURIComponent(`userName eq "${userName}"`);
      const response = await app.request(
        `/scim/v2/connections/${connection.id}/Users?filter=${filter}`,
        {
          headers: {
            authorization: `Bearer ${minted.token}`,
            "tenant-id": TENANT,
          },
        },
        env,
      );
      expect(response.status).toBe(200);
      const body: { Resources: { userName: string }[] } = await response.json();
      return body.Resources.map((user) => user.userName);
    };

    expect(await find(similar)).toEqual([]);
    expect(await find(own)).toEqual([own]);
    expect(await find(own.toUpperCase())).toEqual([own]);
  });
});

describe("account linking", () => {
  it("offers only accounts with the same email", async () => {
    const { data, createUser } = await setup();
    await createUser("auth0|owner", { email: PLAIN });
    const user = await createUser("google-oauth2|v", { email: ACCENT });
    const candidates = async (email: string) =>
      (
        await resolveLinkCandidates({
          userAdapter: withLooseUserLookups(data).users,
          tenantId: TENANT,
          user: { ...user, email },
        })
      ).map(({ user_id }) => user_id);

    expect(await candidates(ACCENT)).toEqual([]);
    expect(await candidates("JOSE@example.com")).toEqual(["auth0|owner"]);
  });

  it("links an updated user only to the account with the same email", async () => {
    const { data, createUser, manage } = await setup();
    await createUser("auth0|owner", { email: PLAIN });
    const verify = async (user_id: string, email: string) => {
      await createUser(user_id, { email, email_verified: false });
      const response = await manage(
        "PATCH",
        `/users/${encodeURIComponent(user_id)}`,
        { email_verified: true },
      );
      expect(response.status).toBe(200);
      return (await data.users.get(TENANT, user_id))?.linked_to;
    };

    expect(await verify("google-oauth2|v", ACCENT)).toBeFalsy();
    expect(await verify("apple|w", PLAIN)).toBe("auth0|owner");
  });
});

describe("password-change ticket by email", () => {
  it("is only issued for the account with that email", async () => {
    const { createUser, manage } = await setup();
    await createUser("auth0|owner", { email: ACCENT });
    await createUser("auth0|anna", { email: "Anna@Example.com" });
    const ticket = (email: string) =>
      manage("POST", "/tickets/password-change", {
        email,
        connection_id: Strategy.USERNAME_PASSWORD,
      });

    expect((await ticket(PLAIN)).status).toBe(404);
    expect((await ticket("ANNA@example.com")).status).toBe(201);
  });
});
