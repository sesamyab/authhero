import { describe, expect, it } from "vitest";
import {
  type DatabaseConnection,
  type Driver,
  Kysely,
  SqliteDialect,
  sql,
} from "kysely";
import SQLite from "better-sqlite3";
import { getTestServer } from "./helpers/test-server";
import createAdapters, { migrateToLatest } from "../src";
import { Database } from "../src/db";

const TENANT = "tenantId";

async function setup() {
  const server = await getTestServer();
  const { data } = server;
  await data.tenants.create({
    id: TENANT,
    friendly_name: "Test Tenant",
    audience: "https://example.com",
    sender_email: "login@example.com",
    sender_name: "SenderName",
  });
  return server;
}

describe("kysely removal cascades", () => {
  it("keeps a tenant's group rows when the tenant delete fails", async () => {
    const { data, db } = await setup();
    const role = await data.roles.create(TENANT, { name: "Reader" });
    const group = await data.groups!.create(TENANT, { name: "Team" });
    await data.userGroups!.assign(TENANT, group.id, ["auth0|member"]);
    await data.groupRoles!.assign(TENANT, group.id, [role.id]);

    await sql`create trigger block_tenant_delete before delete on tenants
      begin select raise(abort, 'tenant delete blocked'); end`.execute(db);
    await expect(data.tenants.remove(TENANT)).rejects.toThrow(
      "tenant delete blocked",
    );
    await sql`drop trigger block_tenant_delete`.execute(db);

    expect(await data.tenants.get(TENANT)).not.toBeNull();
    expect(await data.groups!.get(TENANT, group.id)).not.toBeNull();
    const members = await data.userGroups!.listMembers(TENANT, group.id, {
      take: 10,
    });
    expect(members.members.map((m) => m.user_id)).toEqual(["auth0|member"]);
    const roles = await data.groupRoles!.listRoles(TENANT, group.id);
    expect(roles.roles.map((r) => r.id)).toEqual([role.id]);
  });

  it("keeps a user's memberships and linked identities when the user delete fails", async () => {
    const { data, db } = await setup();
    const newUser = (user_id: string, linked_to?: string) =>
      data.users.create(TENANT, {
        user_id,
        email: `${user_id.split("|")[1]}@example.com`,
        email_verified: true,
        provider: "auth0",
        connection: "Username-Password-Authentication",
        is_social: false,
        ...(linked_to ? { linked_to } : {}),
      });
    await newUser("auth0|primary");
    await newUser("auth0|linked", "auth0|primary");
    const group = await data.groups!.create(TENANT, { name: "Team" });
    await data.userGroups!.assign(TENANT, group.id, [
      "auth0|primary",
      "auth0|linked",
    ]);

    // Only the primary row's delete fails, after the cascade ran.
    await sql`create trigger block_user_delete before delete on users
      when old.user_id = 'auth0|primary'
      begin select raise(abort, 'user delete blocked'); end`.execute(db);
    await expect(data.users.remove(TENANT, "auth0|primary")).rejects.toThrow(
      "user delete blocked",
    );
    await sql`drop trigger block_user_delete`.execute(db);

    expect(await data.users.get(TENANT, "auth0|primary")).not.toBeNull();
    expect(await data.users.get(TENANT, "auth0|linked")).not.toBeNull();
    const members = await data.userGroups!.listMembers(TENANT, group.id, {
      take: 10,
    });
    expect(members.members.map((m) => m.user_id).sort()).toEqual([
      "auth0|linked",
      "auth0|primary",
    ]);
  });
});

const D1_BEGIN_ERROR = "Transactions are not supported yet.";

/**
 * SQLite whose driver fails to begin a transaction: by default with
 * kysely-d1's error, as on D1.
 */
class NoTransactionsDialect extends SqliteDialect {
  constructor(
    config: ConstructorParameters<typeof SqliteDialect>[0],
    private readonly beginError = D1_BEGIN_ERROR,
  ) {
    super(config);
  }

  createDriver(): Driver {
    const driver = super.createDriver();
    return {
      init: () => driver.init(),
      acquireConnection: () => driver.acquireConnection(),
      releaseConnection: (conn: DatabaseConnection) =>
        driver.releaseConnection(conn),
      destroy: () => driver.destroy(),
      beginTransaction: async () => {
        throw new Error(this.beginError);
      },
      commitTransaction: (conn: DatabaseConnection) =>
        driver.commitTransaction(conn),
      rollbackTransaction: (conn: DatabaseConnection) =>
        driver.rollbackTransaction(conn),
    };
  }
}

/**
 * Seeds through the regular adapters, then returns adapters over the same
 * database whose driver cannot begin a transaction.
 */
async function seeded(
  seed: (data: ReturnType<typeof createAdapters>) => Promise<string>,
  options?: { useTransactions: boolean },
  beginError?: string,
) {
  const sqlite = new SQLite(":memory:");
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({ database: sqlite }),
  });
  await migrateToLatest(db, false);
  const regular = createAdapters(db);
  await regular.tenants.create({
    id: TENANT,
    friendly_name: "Test Tenant",
    audience: "https://example.com",
    sender_email: "login@example.com",
    sender_name: "SenderName",
  });
  const groupId = await seed(regular);
  const noTrx = new Kysely<Database>({
    dialect: new NoTransactionsDialect({ database: sqlite }, beginError),
  });
  return { data: createAdapters(noTrx, options), regular, groupId, sqlite };
}

// kysely-d1 setups use `useTransactions: false` or, as the kysely llms.txt
// shows, the defaults.
describe.each([
  ["useTransactions: false", { useTransactions: false }],
  ["the default options", undefined],
])(
  "kysely removal cascades on a driver without transactions, with %s",
  (_, options) => {
    /**
     * Seeds through the regular adapters, then returns adapters over the same
     * database whose driver cannot begin a transaction.
     */
    it("removes a tenant and its group rows", async () => {
      const { data, groupId } = await seeded(async (d) => {
        const group = await d.groups!.create(TENANT, { name: "Team" });
        await d.userGroups!.assign(TENANT, group.id, ["auth0|member"]);
        return group.id;
      }, options);

      expect(await data.tenants.remove(TENANT)).toBe(true);

      expect(await data.tenants.get(TENANT)).toBeNull();
      const members = await data.userGroups!.listMembers(TENANT, groupId, {
        take: 10,
      });
      expect(members.members).toEqual([]);
    });

    it("removes a user and its memberships", async () => {
      const { data, groupId } = await seeded(async (d) => {
        await d.users.create(TENANT, {
          user_id: "auth0|primary",
          email: "primary@example.com",
          email_verified: true,
          provider: "auth0",
          connection: "Username-Password-Authentication",
          is_social: false,
        });
        const group = await d.groups!.create(TENANT, { name: "Team" });
        await d.userGroups!.assign(TENANT, group.id, ["auth0|primary"]);
        return group.id;
      }, options);

      expect(await data.users.remove(TENANT, "auth0|primary")).toBe(true);

      expect(await data.users.get(TENANT, "auth0|primary")).toBeNull();
      const members = await data.userGroups!.listMembers(TENANT, groupId, {
        take: 10,
      });
      expect(members.members).toEqual([]);
    });

    it("removes an account that is linked while the user is removed", async () => {
      const { data, sqlite } = await seeded(async (d) => {
        for (const id of ["primary", "late", "other"]) {
          await d.users.create(TENANT, {
            user_id: `auth0|${id}`,
            email: `${id}@example.com`,
            email_verified: true,
            provider: "auth0",
            connection: "Username-Password-Authentication",
            is_social: false,
          });
          await d.passwords.create(TENANT, {
            user_id: `auth0|${id}`,
            password: "hash",
            algorithm: "bcrypt",
          });
        }
        return "";
      }, options);
      // Another request links it after the linked accounts were read.
      sqlite.exec(`create trigger link_late after delete on passwords
        when old.user_id = 'auth0|primary'
        begin update users set linked_to = 'auth0|primary'
          where user_id = 'auth0|late'; end`);

      expect(await data.users.remove(TENANT, "auth0|primary")).toBe(true);

      const { users } = await data.users.list(TENANT);
      expect(users.map((user) => user.user_id)).toEqual(["auth0|other"]);
      expect(await data.passwords.get(TENANT, "auth0|late")).toBeNull();
      expect(await data.passwords.get(TENANT, "auth0|other")).not.toBeNull();
    });

    it("keeps an account that is unlinked while the user is removed", async () => {
      const { data, sqlite } = await seeded(async (d) => {
        for (const id of ["primary", "unlinked", "linked"]) {
          const user_id = `auth0|${id}`;
          await d.users.create(TENANT, {
            user_id,
            email: `${id}@example.com`,
            email_verified: true,
            provider: "auth0",
            connection: "Username-Password-Authentication",
            is_social: false,
            ...(id !== "primary" && { linked_to: "auth0|primary" }),
          });
          await d.passwords.create(TENANT, {
            user_id,
            password: "hash",
            algorithm: "bcrypt",
          });
        }
        const group = await d.groups!.create(TENANT, { name: "Team" });
        await d.userGroups!.assign(TENANT, group.id, ["auth0|primary"]);
        await d.grants!.create(TENANT, {
          user_id: "auth0|primary",
          clientID: "client",
          scope: ["openid"],
        });
        return group.id;
      }, options);
      // Another request unlinks it after the linked accounts were read, and
      // before its password is deleted.
      sqlite.exec(`create trigger unlink_early after delete on grants
        begin update users set linked_to = null
          where user_id = 'auth0|unlinked'; end`);

      expect(await data.users.remove(TENANT, "auth0|primary")).toBe(true);

      const { users } = await data.users.list(TENANT);
      expect(users.map((user) => user.user_id)).toEqual(["auth0|unlinked"]);
      expect(await data.passwords.get(TENANT, "auth0|unlinked")).not.toBeNull();
      expect(await data.passwords.get(TENANT, "auth0|linked")).toBeNull();
    });
  },
);

describe("kysely removal cascades when beginning a transaction fails otherwise", () => {
  it("rethrows and deletes nothing", async () => {
    const { data, regular, groupId } = await seeded(
      async (d) => {
        const group = await d.groups!.create(TENANT, { name: "Team" });
        await d.userGroups!.assign(TENANT, group.id, ["auth0|member"]);
        return group.id;
      },
      undefined,
      "connection reset",
    );

    await expect(data.tenants.remove(TENANT)).rejects.toThrow(
      "connection reset",
    );

    expect(await regular.tenants.get(TENANT)).not.toBeNull();
    expect(await regular.groups!.get(TENANT, groupId)).not.toBeNull();
    const members = await regular.userGroups!.listMembers(TENANT, groupId, {
      take: 10,
    });
    expect(members.members.map((m) => m.user_id)).toEqual(["auth0|member"]);
  });
});
