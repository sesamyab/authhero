import { Kysely, sql } from "kysely";
import { Database } from "../../src/db";

/**
 * User groups (#1883): `groups`, `user_groups` (membership) and `group_roles`
 * (roles assigned to a group). `group_roles.organization_id` follows
 * `user_roles`: '' is a tenant-level assignment, '<org>' applies only in that
 * organization. `groups.parent_id` is reserved for nesting and stays NULL.
 *
 * `groups` is a reserved word in MySQL 8; Kysely quotes identifiers.
 */

// MySQL has no `CREATE INDEX IF NOT EXISTS`, so tolerate an index that is
// already there: MySQL's ER_DUP_KEYNAME (errno 1061, "Duplicate key name") or
// SQLite's "index ... already exists". Anything else, such as duplicate data
// blocking a unique index, fails the migration.
function isDuplicateIndexError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("errno" in error && error.errno === 1061) return true;
  if ("code" in error && error.code === "ER_DUP_KEYNAME") return true;
  if (!(error instanceof Error)) return false;
  const message = error.message.toLowerCase();
  return (
    message.includes("duplicate key name") ||
    /\bindex \S+ already exists\b/.test(message)
  );
}

async function safeCreateIndex(
  db: Kysely<Database>,
  indexName: string,
  tableName: string,
  columns: string[],
  unique: boolean,
): Promise<void> {
  try {
    let builder = db.schema
      .createIndex(indexName)
      .on(tableName)
      .columns(columns);
    if (unique) builder = builder.unique();
    await builder.execute();
  } catch (error: unknown) {
    if (isDuplicateIndexError(error)) return;
    throw error;
  }
}

// `VERSION()` exists on MySQL and not on SQLite. Only SQLite's "no such
// function" answer means SQLite; any other failure of the probe is rethrown,
// so a transient error cannot pick the SQLite column types on MySQL.
async function isMysql(db: Kysely<Database>): Promise<boolean> {
  try {
    await sql`SELECT VERSION()`.execute(db);
    return true;
  } catch (error: unknown) {
    if (error instanceof Error && /no such function/i.test(error.message)) {
      return false;
    }
    throw error;
  }
}

export async function up(db: Kysely<Database>): Promise<void> {
  // Group names and external ids are compared exactly (case- and
  // accent-sensitive), as SQLite does. MySQL would otherwise inherit the
  // table's case- and accent-insensitive collation: two external ids or two
  // names differing only by case would collide on the unique indexes, and an
  // exact lookup could return the other spelling. Exact names also mean an
  // IdP that pushes "Eng" and "eng" as separate SCIM groups is not rejected.
  // `search` lowercases both sides, so it stays case-insensitive.
  // utf8mb4_0900_bin (MySQL 8.0.17+) is NO PAD, so trailing spaces count too;
  // utf8mb4_bin would treat "Eng" and "Eng " as equal.
  //
  // Group ids are mixed-case base58 (`grp_a…` and `grp_A…` are different
  // ids), so `groups.id` and the `group_id` columns that join to it are
  // binary too: otherwise MySQL would treat such ids as duplicates and order
  // them differently from the byte order checkpoints and merges rely on. The
  // joined columns must share the collation, or MySQL rejects the comparison.
  const mysql = await isMysql(db);
  const exactVarchar = (length: number) =>
    mysql
      ? sql`varchar(${sql.raw(String(length))}) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin`
      : sql`varchar(${sql.raw(String(length))})`;

  await db.schema
    .createTable("groups")
    .ifNotExists()
    .addColumn("tenant_id", sql`varchar(191)`, (col) => col.notNull())
    .addColumn("id", exactVarchar(26), (col) => col.notNull())
    .addColumn("type", sql`varchar(16)`, (col) => col.notNull())
    // Part of both unique keys and the connection filter, so it compares
    // exactly too: connection ids that differ only by case are different
    // connections, and their groups must not collide.
    .addColumn("connection_id", exactVarchar(191), (col) =>
      col.notNull().defaultTo(""),
    )
    .addColumn("external_id", exactVarchar(256))
    .addColumn("name", exactVarchar(128), (col) => col.notNull())
    .addColumn("description", sql`varchar(255)`)
    .addColumn("metadata", sql`text`)
    // A group id, so it compares by bytes like `id`: a parent never matches
    // a group whose id differs only by case.
    .addColumn("parent_id", exactVarchar(26))
    .addColumn("created_at", sql`varchar(35)`, (col) => col.notNull())
    .addColumn("updated_at", sql`varchar(35)`, (col) => col.notNull())
    .addPrimaryKeyConstraint("groups_pk", ["tenant_id", "id"])
    .execute();
  await safeCreateIndex(
    db,
    "groups_connection_name_uq",
    "groups",
    ["tenant_id", "connection_id", "name"],
    true,
  );
  await safeCreateIndex(
    db,
    "groups_external_id_uq",
    "groups",
    ["tenant_id", "connection_id", "external_id"],
    true,
  );

  await db.schema
    .createTable("user_groups")
    .ifNotExists()
    .addColumn("tenant_id", sql`varchar(191)`, (col) => col.notNull())
    // As wide as users.user_id, so every stored user can be a member.
    .addColumn("user_id", sql`varchar(255)`, (col) => col.notNull())
    .addColumn("group_id", exactVarchar(26), (col) => col.notNull())
    .addColumn("created_at", sql`varchar(35)`, (col) => col.notNull())
    .addPrimaryKeyConstraint("user_groups_pk", [
      "tenant_id",
      "user_id",
      "group_id",
    ])
    .execute();
  await safeCreateIndex(
    db,
    "user_groups_group_fk",
    "user_groups",
    ["tenant_id", "group_id"],
    false,
  );

  await db.schema
    .createTable("group_roles")
    .ifNotExists()
    .addColumn("tenant_id", sql`varchar(191)`, (col) => col.notNull())
    .addColumn("group_id", exactVarchar(26), (col) => col.notNull())
    .addColumn("role_id", sql`varchar(21)`, (col) => col.notNull())
    .addColumn("organization_id", sql`varchar(191)`, (col) =>
      col.notNull().defaultTo(""),
    )
    .addColumn("created_at", sql`varchar(35)`, (col) => col.notNull())
    .addPrimaryKeyConstraint("group_roles_pk", [
      "tenant_id",
      "group_id",
      "role_id",
      "organization_id",
    ])
    .execute();
  await safeCreateIndex(
    db,
    "group_roles_role_fk",
    "group_roles",
    ["tenant_id", "role_id"],
    false,
  );
  await safeCreateIndex(
    db,
    "group_roles_organization_fk",
    "group_roles",
    ["tenant_id", "organization_id"],
    false,
  );
}

export async function down(db: Kysely<Database>): Promise<void> {
  await db.schema.dropTable("group_roles").ifExists().execute();
  await db.schema.dropTable("user_groups").ifExists().execute();
  await db.schema.dropTable("groups").ifExists().execute();
}
