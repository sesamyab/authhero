import { describe, expect, it } from "vitest";
import SQLite from "better-sqlite3";
import {
  DummyDriver,
  Kysely,
  MysqlAdapter,
  MysqlIntrospector,
  MysqlQueryCompiler,
  SqliteAdapter,
  SqliteDialect,
  SqliteIntrospector,
  SqliteQueryCompiler,
} from "kysely";
import createAdapters, { migrateToLatest, Database } from "../src";
import { up } from "../migrate/migrations/2026-12-13T12:00:00_scim_saml_user_id_attribute";

type Dialect = "sqlite" | "mysql";

/**
 * A migrated SQLite database. `migrationDb` is what the migration runs on: for
 * "mysql" it compiles for MySQL, which selects the MySQL statement. SQLite
 * accepts that one too, so the rule itself is tested with both.
 */
async function setup(dialect: Dialect = "sqlite") {
  const database = new SQLite(":memory:");
  const sqlite = new SqliteDialect({ database });
  const db = new Kysely<Database>({ dialect: sqlite });
  await migrateToLatest(db, false);
  const migrationDb =
    dialect === "sqlite"
      ? db
      : new Kysely<Database>({
          dialect: {
            createAdapter: () => sqlite.createAdapter(),
            createDriver: () => sqlite.createDriver(),
            createIntrospector: (k) => sqlite.createIntrospector(k),
            createQueryCompiler: () => new MysqlQueryCompiler(),
          },
        });
  const server = { db, migrationDb, data: createAdapters(db) };
  for (const id of ["t1", "t2"]) {
    await server.data.tenants.create({
      id,
      friendly_name: id,
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "Sender",
    });
  }
  return server;
}

type Server = Awaited<ReturnType<typeof setup>>;

async function connection(
  { data }: Server,
  id: string,
  options: {
    strategy?: string;
    attribute?: string;
  } = {},
) {
  await data.connections.create("t1", {
    id,
    name: id,
    strategy: options.strategy ?? "samlp",
    options: {},
  });
  await data.scimConfigurations!.create("t1", {
    connection_id: id,
    user_id_attribute: options.attribute ?? "externalId",
    mapping: [],
  });
}

async function user(
  { data }: Server,
  user_id: string,
  name: string,
  tenant = "t1",
) {
  await data.users.create(tenant, {
    user_id,
    provider: user_id.split("|")[0]!,
    connection: name,
    email_verified: true,
    is_social: false,
  });
}

async function attributes({ db }: Server): Promise<Record<string, string>> {
  const rows = await db
    .selectFrom("scim_configurations")
    .select(["connection_id", "user_id_attribute"])
    .execute();
  return Object.fromEntries(
    rows.map((row) => [row.connection_id, row.user_id_attribute]),
  );
}

/** The statements the migration runs when every query answers no rows. */
async function capture(dialect: Dialect): Promise<string[]> {
  const mysql = dialect === "mysql";
  const queries: string[] = [];
  const db = new Kysely<Database>({
    dialect: {
      createAdapter: () => (mysql ? new MysqlAdapter() : new SqliteAdapter()),
      createDriver: () => new DummyDriver(),
      createIntrospector: (k) =>
        mysql ? new MysqlIntrospector(k) : new SqliteIntrospector(k),
      createQueryCompiler: () =>
        mysql ? new MysqlQueryCompiler() : new SqliteQueryCompiler(),
    },
    log: (event) => queries.push(event.query.sql),
  });
  await up(db);
  return queries;
}

describe.each(["sqlite", "mysql"] as const)(
  "scim_saml_user_id_attribute migration (%s path)",
  (dialect) => {
    it("moves SAML configurations to userName in a tenant without SAML users", async () => {
      const server = await setup(dialect);
      await connection(server, "empty");
      await connection(server, "oidc-empty", { strategy: "oidc" });
      await connection(server, "explicit", { attribute: "name.givenName" });
      // The only provisioned user was deleted outside SCIM.
      await connection(server, "user-deleted");
      await server.data.scimExternalIds!.create("t1", {
        connection_id: "user-deleted",
        external_id: "ext",
        user_id: "samlp|5f7c8ec7c33c6c004bbafe84",
      });
      // Same connection name in another tenant, and another strategy's user.
      await connection(server, "neighbour");
      await user(server, "samlp|neighbour|bob", "neighbour", "t2");
      await user(server, "oidc|1", "oidc-empty");

      const expected = {
        empty: "userName",
        "user-deleted": "userName",
        neighbour: "userName",
        "oidc-empty": "externalId",
        explicit: "name.givenName",
      };
      await up(server.migrationDb);
      expect(await attributes(server)).toEqual(expected);
      for (const { updated_at } of await server.db
        .selectFrom("scim_configurations")
        .select("updated_at")
        .execute()) {
        expect(new Date(updated_at).toISOString()).toBe(updated_at);
      }

      // Safe to run again.
      await up(server.migrationDb);
      expect(await attributes(server)).toEqual(expected);
    });

    it.each([
      // Provisioned without an externalId, so scim_external_ids has no row.
      ["provisioned", "samlp|5f7c8ec7c33c6c004bbafe82", "corp"],
      ["created by a login", "samlp|corp|alice@example.com", "corp"],
      // The connection could have been renamed since.
      ["of a connection that no longer exists", "samlp|5f7c", "old-name"],
      [
        "of another connection, which may use the old name now",
        "samlp|1",
        "two",
      ],
    ])("leaves a tenant with a SAML user alone: %s", async (_, id, name) => {
      const server = await setup(dialect);
      await connection(server, "corp");
      await connection(server, "two");
      await user(server, id, name);
      await up(server.migrationDb);
      expect(await attributes(server)).toEqual({
        corp: "externalId",
        two: "externalId",
      });
    });

    it("is one statement without parameters, so the SQL export contains it", async () => {
      const queries = await capture(dialect);
      expect(queries).toHaveLength(1);
      expect(queries[0]).toMatch(/^\s*UPDATE scim_configurations/);
      expect(queries[0]).not.toContain("?");
      // SQLite can't answer a LIKE from the index, and MySQL's collation
      // doesn't sort `|` and `}` next to each other.
      expect(queries[0]).toContain(
        dialect === "mysql" ? "LIKE 'samlp|%'" : "< 'samlp}'",
      );
    });
  },
);

describe("users.create conflicts", () => {
  it("answers 409 for an existing user_id", async () => {
    const server = await setup();
    await user(server, "samlp|corp|alice", "corp");
    // No email or username, so only the primary key can conflict.
    await expect(
      user(server, "samlp|corp|alice", "other"),
    ).rejects.toMatchObject({ status: 409 });
    // Ids are unique per tenant.
    await user(server, "samlp|corp|alice", "corp", "t2");
  });
});
