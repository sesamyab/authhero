import { describe, expect, it, afterEach } from "vitest";
import { getTestServer, teardownTestServer } from "./helpers/test-server";

describe("users", () => {
  afterEach(async () => {
    await teardownTestServer();
  });

  it("should support crud operations", async () => {
    const { data } = await getTestServer();

    // Create tenant first
    await data.tenants.create({
      id: "tenantId",
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });

    // ----------------------------------------
    // Create
    // ----------------------------------------
    const createdUser = await data.users.create("tenantId", {
      user_id: "email|user1",
      email: "user1@example.com",
      name: "User One",
      email_verified: true,
      is_social: false,
      app_metadata: { foo: "bar" },
      user_metadata: { hello: "world" },
      connection: "Username-Password-Authentication",
      provider: "authhero",
    });

    expect(createdUser).toMatchObject({
      user_id: "email|user1",
      email: "user1@example.com",
      name: "User One",
      email_verified: true,
      is_social: false,
    });

    // ----------------------------------------
    // Update
    // ----------------------------------------
    const updateResult = await data.users.update("tenantId", "email|user1", {
      name: "User One Updated",
      email_verified: false,
    });
    expect(updateResult).toBe(true);

    // ----------------------------------------
    // Get
    // ----------------------------------------
    const getUser = await data.users.get("tenantId", "email|user1");
    expect(getUser).toMatchObject({
      user_id: "email|user1",
      name: "User One Updated",
      email_verified: false,
    });

    // ----------------------------------------
    // List
    // ----------------------------------------
    const list = await data.users.list("tenantId");
    expect(list.users.length).toBe(1);
    expect(list.users[0]?.email).toBe("user1@example.com");

    // ----------------------------------------
    // Delete
    // ----------------------------------------
    const deleteResult = await data.users.remove("tenantId", "email|user1");
    expect(deleteResult).toBe(true);

    // ----------------------------------------
    // Get with not found
    // ----------------------------------------
    const getUserNotFound = await data.users.get("tenantId", "email|user1");
    expect(getUserNotFound).toBe(null);
  });

  it("never changes what identifies the user on update", async () => {
    const { data } = await getTestServer();
    await data.tenants.create({
      id: "tenantId",
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });
    await data.users.create("tenantId", {
      user_id: "auth0|v",
      email: "v@example.com",
      email_verified: true,
      is_social: false,
      provider: "auth0",
      connection: "Username-Password-Authentication",
    });
    const before = await data.users.get("tenantId", "auth0|v");

    const changes = {
      user_id: "auth0|other",
      tenant_id: "other",
      created_at: "2030-01-01T00:00:00.000Z",
      name: "New Name",
    };
    expect(await data.users.update("tenantId", "auth0|v", changes)).toBe(true);

    expect(await data.users.get("tenantId", "auth0|other")).toBeNull();
    expect(await data.users.get("tenantId", "auth0|v")).toEqual({
      ...before,
      name: "New Name",
      updated_at: expect.any(String),
    });
  });

  it("lists the users linked to one user by their stored ids, in pages", async () => {
    const { data } = await getTestServer();
    await data.tenants.create({ id: "tenantId", friendly_name: "Test Tenant" });
    const create = (user_id: string, linked_to?: string) =>
      data.users.create("tenantId", {
        user_id,
        email: "user@example.com",
        email_verified: true,
        is_social: false,
        connection: "email",
        provider: "email",
        // Enough for more than one DynamoDB page of 1 MB.
        user_metadata: { text: "x".repeat(300_000) },
        linked_to,
      });
    const linked = ["older|a", "older|b", "older|c", "older|d", "older|e"];
    await create("email|primary");
    for (const id of linked) await create(id, "email|primary");
    await create("email|other", "email|single");

    const list = (page: number) =>
      data.users.list("tenantId", {
        page,
        per_page: 3,
        q: 'linked_to:"email|primary"',
      });
    const pages = [await list(0), await list(1)];
    expect(pages.map(({ users }) => users.length)).toEqual([3, 2]);
    expect(pages.flatMap(({ users }) => users)).toMatchObject(
      linked.map((user_id) => ({ user_id, linked_to: "email|primary" })),
    );
    for (const q of ["linked_to:email|primary", 'linked_to:"email|primary" ']) {
      expect((await data.users.list("tenantId", { q })).length).toBe(5);
    }
  });

  it("keeps an unlinked account, as a user of its own", async () => {
    const { data } = await getTestServer();
    await data.tenants.create({ id: "tenantId", friendly_name: "Test Tenant" });
    for (const [id, linked_to] of [["primary"], ["linked", "email|primary"]]) {
      await data.users.create("tenantId", {
        user_id: `email|${id}`,
        email: `${id}@example.com`,
        email_verified: true,
        is_social: false,
        connection: "email",
        provider: "email",
        linked_to,
      });
    }
    const unlink = (primary: string, id: string) =>
      data.users.unlink("tenantId", primary, "email", id);

    expect(await unlink("email|other", "linked")).toBe(false);
    expect(await unlink("email|primary", "missing")).toBe(false);
    expect(await data.users.get("tenantId", "email|missing")).toBeNull();
    expect((await data.users.get("tenantId", "email|linked"))?.linked_to).toBe(
      "email|primary",
    );

    expect(await unlink("email|primary", "linked")).toBe(true);
    const primary = await data.users.get("tenantId", "email|primary");
    expect(primary?.identities).toHaveLength(1);

    await data.users.remove("tenantId", "email|primary");
    const { users } = await data.users.list("tenantId");
    expect(users.map((user) => user.user_id)).toEqual(["email|linked"]);
    expect(users[0]?.linked_to).toBeUndefined();
  });

  it("removes linked users with their primary, and only those", async () => {
    const { data } = await getTestServer();
    await data.tenants.create({ id: "tenantId", friendly_name: "Test Tenant" });
    const create = (user_id: string, linked_to?: string) =>
      data.users.create("tenantId", {
        user_id,
        email: `${user_id.split("|")[1]}@example.com`,
        email_verified: true,
        is_social: false,
        connection: "email",
        provider: "email",
        linked_to,
      });
    await create("email|primary");
    await create("email|linked", "email|primary");
    await create("email|other");
    await create("email|otherLinked", "email|other");
    const ids = ["email|primary", "email|linked", "email|otherLinked"];
    for (const user_id of ids) {
      await data.passwords.create("tenantId", {
        user_id,
        password: "hash",
        algorithm: "bcrypt",
      });
    }

    expect(await data.users.remove("tenantId", "email|primary")).toBe(true);

    expect(await data.users.get("tenantId", "email|linked")).toBe(null);
    const passwords = await Promise.all(
      ids.map((id) => data.passwords.get("tenantId", id)),
    );
    expect(passwords.map((password) => password?.user_id)).toEqual([
      undefined,
      undefined,
      "email|otherLinked",
    ]);
    const other = await data.users.get("tenantId", "email|other");
    expect(other?.identities).toHaveLength(2);
  });
});
