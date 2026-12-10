import { Kysely, sql } from "kysely";
import { Database } from "../../src/db";

/**
 * Group nesting (#1883 phase 2): `group_closure`, the transitive closure of
 * `groups.parent_id`, and an index on `groups (tenant_id, parent_id)` for
 * listing child groups.
 *
 * Group ids are mixed-case base58, so on MySQL `ancestor_id` and
 * `descendant_id` use the binary `utf8mb4_0900_bin` collation, like
 * `groups.id`, `groups.parent_id`, `user_groups.group_id` and
 * `group_roles.group_id` they are compared with: `grp_a…` and `grp_A…` stay
 * different groups, and joined columns share one collation (MySQL rejects a
 * comparison between two different explicit collations).
 *
 * Every group gets a self-row (depth 0). Groups created before this
 * migration are all top-level, so their self-row is their whole closure.
 */

// MySQL has no `CREATE INDEX IF NOT EXISTS`, so tolerate "duplicate key name"
// (errno 1061) / SQLite's "already exists" instead.
function isDuplicateIndexError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("errno" in error && error.errno === 1061) return true;
  if (!(error instanceof Error)) return false;
  const message = error.message.toLowerCase();
  return (
    message.includes("1061") ||
    message.includes("duplicate key name") ||
    message.includes("already exists")
  );
}

async function safeCreateIndex(
  db: Kysely<Database>,
  indexName: string,
  tableName: string,
  columns: string[],
): Promise<void> {
  try {
    await db.schema
      .createIndex(indexName)
      .on(tableName)
      .columns(columns)
      .execute();
  } catch (error: unknown) {
    if (isDuplicateIndexError(error)) return;
    throw error;
  }
}

// MySQL needs `DROP INDEX … ON table` and has no `IF EXISTS` for it; SQLite
// rejects the `ON`. Only an index that is already gone (MySQL errno 1091) is
// tolerated: any other failure stops the migration.
function isMissingIndexError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("errno" in error && error.errno === 1091) return true;
  return error instanceof Error && error.message.includes("1091");
}

async function safeDropIndex(
  db: Kysely<Database>,
  mysql: boolean,
  indexName: string,
  tableName: string,
): Promise<void> {
  if (!mysql) {
    await db.schema.dropIndex(indexName).ifExists().execute();
    return;
  }
  try {
    await db.schema.dropIndex(indexName).on(tableName).execute();
  } catch (error: unknown) {
    if (!isMissingIndexError(error)) throw error;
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
  const mysql = await isMysql(db);
  const groupId = mysql
    ? sql`varchar(26) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin`
    : sql`varchar(26)`;

  await db.schema
    .createTable("group_closure")
    .ifNotExists()
    .addColumn("tenant_id", sql`varchar(191)`, (col) => col.notNull())
    .addColumn("ancestor_id", groupId, (col) => col.notNull())
    .addColumn("descendant_id", groupId, (col) => col.notNull())
    .addColumn("depth", "integer", (col) => col.notNull())
    .addPrimaryKeyConstraint("group_closure_pk", [
      "tenant_id",
      "ancestor_id",
      "descendant_id",
    ])
    .execute();
  await safeCreateIndex(db, "group_closure_descendant_idx", "group_closure", [
    "tenant_id",
    "descendant_id",
  ]);
  // Ends with id so a page of child groups is read in id order straight from
  // the index.
  await safeCreateIndex(db, "groups_parent_idx", "groups", [
    "tenant_id",
    "parent_id",
    "id",
  ]);

  await db
    .insertInto("group_closure")
    .columns(["tenant_id", "ancestor_id", "descendant_id", "depth"])
    .expression(
      db
        .selectFrom("groups as g")
        .select([
          "g.tenant_id",
          "g.id as ancestor_id",
          "g.id as descendant_id",
          sql<number>`0`.as("depth"),
        ])
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom("group_closure as c")
                .select("c.depth")
                .whereRef("c.tenant_id", "=", "g.tenant_id")
                .whereRef("c.ancestor_id", "=", "g.id")
                .whereRef("c.descendant_id", "=", "g.id"),
            ),
          ),
        ),
    )
    .execute();
}

export async function down(db: Kysely<Database>): Promise<void> {
  await safeDropIndex(db, await isMysql(db), "groups_parent_idx", "groups");
  await db.schema.dropTable("group_closure").ifExists().execute();
}
