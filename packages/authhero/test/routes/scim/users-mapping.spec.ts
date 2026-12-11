import { describe, it, expect } from "vitest";
import { ScimMappingEntry } from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { mintScimToken } from "../../../src/helpers/scim/mint-token";
import { DEFAULT_SCIM_MAPPING } from "../../../src/helpers/scim/default-mapping";

const TENANT = "tenantId";
const ENT = "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";

const CUSTOM_MAPPING: ScimMappingEntry[] = [
  { scim: "userName", auth0: "username" },
  { scim: 'emails[type eq "work"].value', auth0: "email" },
  { scim: "name.givenName", auth0: "given_name" },
  { scim: "name.familyName", auth0: "family_name" },
  { scim: "title", auth0: "app_metadata.title" },
  { scim: `${ENT}:department`, auth0: "app_metadata.department" },
  { scim: `${ENT}:employeeNumber`, auth0: "app_metadata.employee_number" },
  { scim: "active", auth0: "blocked" },
];

async function setup(mapping: ScimMappingEntry[]) {
  const server = await getTestServer();
  const { env } = server;
  const connection = await env.data.connections.create(TENANT, {
    name: "okta-ent",
    strategy: "oidc",
    options: {},
  });
  await env.data.scimConfigurations!.create(TENANT, {
    connection_id: connection.id,
    user_id_attribute: "externalId",
    mapping,
  });
  const minted = await mintScimToken();
  await env.data.scimTokens!.create(TENANT, {
    token_id: minted.token_id,
    connection_id: connection.id,
    token_hash: minted.token_hash,
    scopes: [],
  });
  const base = `/scim/v2/connections/${connection.id}`;
  const headers = {
    authorization: `Bearer ${minted.token}`,
    "tenant-id": TENANT,
    "content-type": "application/scim+json",
  };
  const call = (method: string, path: string, body?: unknown) =>
    server.app.request(
      `${base}${path}`,
      {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      },
      env,
    );
  const filter = (expression: string) =>
    call("GET", `/Users?filter=${encodeURIComponent(expression)}`);
  return { ...server, connection, call, filter };
}

const ALICE = {
  schemas: ["urn:ietf:params:scim:schemas:core:2.0:User", ENT],
  userName: "alice",
  externalId: "ext-alice",
  name: { givenName: "Alice", familyName: "Smith" },
  emails: [{ value: "alice@work.example", type: "work", primary: true }],
  title: "Engineer",
  nickName: "not mapped",
  [ENT]: { department: "R&D", employeeNumber: "1001" },
  active: true,
};

describe("SCIM /Users with a custom attribute mapping", () => {
  it("writes through the mapping and reads back the same values", async () => {
    const { call, env } = await setup(CUSTOM_MAPPING);

    const create = await call("POST", "/Users", ALICE);
    expect(create.status).toBe(201);
    const created = await create.json();

    const stored = await env.data.users.get(TENANT, created.id);
    expect(stored).toMatchObject({
      username: "alice",
      email: "alice@work.example",
      given_name: "Alice",
      family_name: "Smith",
      blocked: false,
      app_metadata: {
        title: "Engineer",
        department: "R&D",
        employee_number: "1001",
      },
    });
    expect(stored!.nickname).toBeUndefined();

    const read = await call("GET", `/Users/${encodeURIComponent(created.id)}`);
    const resource = await read.json();
    expect(resource).toEqual({
      ...created,
      meta: resource.meta,
    });
    expect(resource).toMatchObject({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User", ENT],
      userName: "alice",
      externalId: "ext-alice",
      name: { givenName: "Alice", familyName: "Smith" },
      emails: [{ type: "work", value: "alice@work.example" }],
      title: "Engineer",
      [ENT]: { department: "R&D", employeeNumber: "1001" },
      active: true,
    });
    expect(resource.nickName).toBeUndefined();
  });

  it("patches extension attributes, removes mapped ones and keeps the rest", async () => {
    const { call, env } = await setup(CUSTOM_MAPPING);
    const { id } = await (await call("POST", "/Users", ALICE)).json();
    await env.data.users.update(TENANT, id, {
      app_metadata: {
        title: "Engineer",
        department: "R&D",
        employee_number: "1001",
        plan: "kept",
      },
    });

    const patch = await call("PATCH", `/Users/${encodeURIComponent(id)}`, {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [
        { op: "replace", path: `${ENT}:department`, value: "Sales" },
        { op: "remove", path: "title" },
        { op: "replace", path: "active", value: "False" },
      ],
    });
    expect(patch.status).toBe(200);
    const patched = await patch.json();
    expect(patched[ENT]).toEqual({
      department: "Sales",
      employeeNumber: "1001",
    });
    expect(patched.title).toBeUndefined();
    expect(patched.active).toBe(false);

    const stored = await env.data.users.get(TENANT, id);
    expect(stored!.blocked).toBe(true);
    expect(stored!.app_metadata).toEqual({
      department: "Sales",
      employee_number: "1001",
      plan: "kept",
    });
  });

  it("replaces with PUT, leaving attributes the body leaves out unchanged", async () => {
    const { call, env } = await setup(CUSTOM_MAPPING);
    const { id } = await (await call("POST", "/Users", ALICE)).json();

    const put = await call("PUT", `/Users/${encodeURIComponent(id)}`, {
      userName: "alice",
      name: { givenName: "Ally" },
      [ENT]: { department: "Ops" },
    });
    expect(put.status).toBe(200);
    const stored = await env.data.users.get(TENANT, id);
    expect(stored).toMatchObject({
      given_name: "Ally",
      family_name: "Smith",
      email: "alice@work.example",
      app_metadata: {
        title: "Engineer",
        department: "Ops",
        employee_number: "1001",
      },
    });
  });

  it("filters userName on the field it is mapped to", async () => {
    const { call, filter } = await setup(CUSTOM_MAPPING);
    await call("POST", "/Users", ALICE);
    const bob = await call("POST", "/Users", {
      userName: "bob",
      externalId: "ext-bob",
      emails: [{ value: "alice-alias@work.example", type: "work" }],
    });
    expect(bob.status).toBe(201);

    const byUserName = await (await filter('userName eq "alice"')).json();
    expect(byUserName.totalResults).toBe(1);
    expect(byUserName.Resources[0].userName).toBe("alice");

    // userName is the username here, so an email address never matches it,
    // not even one a user of the connection has as email.
    const byAddress = await (
      await filter('userName eq "alice@work.example"')
    ).json();
    expect(byAddress.totalResults).toBe(0);

    const byDepartment = await (
      await filter(`${ENT}:department eq "R&D"`)
    ).json();
    expect(byDepartment.totalResults).toBe(1);
    expect(byDepartment.Resources[0].userName).toBe("alice");

    const byEmail = await (
      await filter('emails.value eq "alice-alias@work.example"')
    ).json();
    expect(byEmail.totalResults).toBe(1);
    expect(byEmail.Resources[0].userName).toBe("bob");
  });

  it("answers invalidFilter for attributes the mapping does not expose", async () => {
    const { call, filter } = await setup(CUSTOM_MAPPING);
    await call("POST", "/Users", ALICE);
    const response = await filter('nickName eq "not mapped"');
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      scimType: "invalidFilter",
    });
  });

  it("keeps userName unique when it is stored in metadata", async () => {
    const { call, filter } = await setup([
      { scim: "userName", auth0: "app_metadata.login" },
      { scim: "emails[primary eq true].value", auth0: "email" },
    ]);
    const first = await call("POST", "/Users", {
      userName: "A.Login",
      externalId: "ext-a",
      emails: [{ value: "a@example.com", primary: true }],
    });
    expect(first.status).toBe(201);

    const duplicate = await call("POST", "/Users", {
      userName: "a.login",
      externalId: "ext-a2",
      emails: [{ value: "other@example.com", primary: true }],
    });
    expect(duplicate.status).toBe(409);

    const found = await (await filter('userName eq "a.login"')).json();
    expect(found.totalResults).toBe(1);
    expect(found.Resources[0].userName).toBe("A.Login");
  });

  it("checks userName uniqueness against the value that is stored", async () => {
    const { call } = await setup([
      { scim: "userName", auth0: "app_metadata.login" },
      { scim: "displayName", auth0: "app_metadata.login" },
      { scim: "emails[primary eq true].value", auth0: "email" },
    ]);
    const first = await call("POST", "/Users", {
      userName: "taken",
      externalId: "ext-taken",
      emails: [{ value: "a@example.com", primary: true }],
    });
    expect(first.status).toBe(201);

    // A later entry writes the same metadata path, so "taken" is stored.
    const duplicate = await call("POST", "/Users", {
      userName: "fresh",
      externalId: "ext-fresh",
      displayName: "taken",
      emails: [{ value: "b@example.com", primary: true }],
    });
    expect(duplicate.status).toBe(409);

    const empty = await call("POST", "/Users", {
      userName: "other",
      externalId: "ext-other",
      displayName: "",
      emails: [{ value: "c@example.com", primary: true }],
    });
    expect(empty.status).toBe(400);
  });

  it("refuses a PUT with another user's externalId before saving anything", async () => {
    const { call, env } = await setup(CUSTOM_MAPPING);
    await call("POST", "/Users", ALICE);
    const bob = await (
      await call("POST", "/Users", {
        userName: "bob",
        externalId: "ext-bob",
        title: "Designer",
      })
    ).json();

    const put = await call("PUT", `/Users/${bob.id}`, {
      userName: "bob",
      externalId: "ext-alice",
      title: "Manager",
    });
    expect(put.status).toBe(409);
    const stored = await env.data.users.get(TENANT, bob.id);
    expect(stored!.app_metadata).toEqual({ title: "Designer" });
  });

  it("refuses to rename a userName to another user's", async () => {
    const { call } = await setup([
      { scim: "userName", auth0: "app_metadata.login" },
      { scim: "emails[primary eq true].value", auth0: "email" },
    ]);
    await call("POST", "/Users", {
      userName: "alice",
      externalId: "ext-alice",
      emails: [{ value: "a@example.com", primary: true }],
    });
    const bob = await (
      await call("POST", "/Users", {
        userName: "bob",
        externalId: "ext-bob",
        emails: [{ value: "b@example.com", primary: true }],
      })
    ).json();

    const patch = await call("PATCH", `/Users/${bob.id}`, {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [{ op: "replace", path: "userName", value: "ALICE" }],
    });
    expect(patch.status).toBe(409);
    const put = await call("PUT", `/Users/${bob.id}`, {
      userName: "alice",
      emails: [{ value: "b@example.com", primary: true }],
    });
    expect(put.status).toBe(409);
    // Keeping one's own userName is not a conflict.
    const own = await call("PUT", `/Users/${bob.id}`, {
      userName: "Bob",
      emails: [{ value: "b@example.com", primary: true }],
    });
    expect(own.status).toBe(200);
  });

  it("only matches userName on the value the user exposes", async () => {
    const { filter, env } = await setup([
      { scim: "userName", auth0: "email" },
      { scim: "title", auth0: "app_metadata.title" },
    ]);
    await env.data.users.create(TENANT, {
      user_id: "oidc|both",
      email: "bob@example.com",
      username: "alice",
      email_verified: true,
      is_social: false,
      provider: "oidc",
      connection: "okta-ent",
    });
    await env.data.users.create(TENANT, {
      user_id: "oidc|nameonly",
      username: "carol",
      is_social: false,
      email_verified: false,
      provider: "oidc",
      connection: "okta-ent",
    });

    const byUsername = await (await filter('userName eq "alice"')).json();
    expect(byUsername.totalResults).toBe(0);
    const byEmail = await (
      await filter('userName eq "bob@example.com"')
    ).json();
    expect(byEmail.totalResults).toBe(1);
    // A user without an email shows their username, and is found by it.
    const byFallback = await (await filter('userName eq "carol"')).json();
    expect(byFallback.totalResults).toBe(1);
  });

  it("refuses to remove the user's email", async () => {
    const { call } = await setup(CUSTOM_MAPPING);
    const { id } = await (await call("POST", "/Users", ALICE)).json();
    const response = await call("PATCH", `/Users/${encodeURIComponent(id)}`, {
      Operations: [{ op: "remove", path: 'emails[type eq "work"]' }],
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ scimType: "mutability" });
  });

  it.each([
    ["the default mapping", DEFAULT_SCIM_MAPPING, "carol@example.com"],
    ["a custom mapping", CUSTOM_MAPPING, "carol"],
  ])(
    "links an email change to an existing account the same way with %s",
    async (_label, mapping, userName) => {
      const { call, env } = await setup(mapping);
      const existing = await env.data.users.create(TENANT, {
        user_id: "auth2|older",
        email: "shared@example.com",
        email_verified: true,
        provider: "auth2",
        connection: "Username-Password-Authentication",
        is_social: false,
      });

      const { id } = await (
        await call("POST", "/Users", {
          userName,
          externalId: "ext-carol",
          emails: [{ value: "carol@example.com", type: "work", primary: true }],
        })
      ).json();

      const patch = await call("PATCH", `/Users/${encodeURIComponent(id)}`, {
        Operations: [
          {
            op: "replace",
            path: 'emails[type eq "work"].value',
            value: "shared@example.com",
          },
        ],
      });
      expect(patch.status).toBe(200);

      const stored = await env.data.users.get(TENANT, id);
      expect(stored!.email).toBe("shared@example.com");
      expect(stored!.email_verified).toBe(true);
      expect(stored!.linked_to).toBe(existing.user_id);
    },
  );

  it("uses the default behaviour when the stored mapping is the default", async () => {
    const { call } = await setup(DEFAULT_SCIM_MAPPING);
    const created = await (
      await call("POST", "/Users", {
        userName: "dave",
        externalId: "ext-dave",
        emails: [{ value: "dave@example.com", type: "work" }],
        title: "ignored by the default mapping",
      })
    ).json();
    expect(created).toMatchObject({
      userName: "dave@example.com",
      emails: [{ value: "dave@example.com", primary: true, type: "work" }],
    });
    expect(created.title).toBeUndefined();
  });
});
