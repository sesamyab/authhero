import { Kysely, sql } from "kysely";
import { Database } from "../../src/db";

/**
 * Group nesting (#1883 phase 2): `group_closure`, the transitive closure of
 * `groups.parent_id`, and an index on `groups (tenant_id, parent_id)` for
 * listing child groups.
 *
 * `ancestor_id` and `descendant_id` use the default collation, the same as
 * `groups.id`, `user_groups.group_id` and `group_roles.group_id` they are
 * joined to. A binary collation here would make MySQL compare those joins in
 * binary and skip the default-collation indexes on the other side.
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

// MySQL needs `DROP INDEX … ON table`, SQLite rejects the `ON`. Tolerate an
// index that is already gone.
async function safeDropIndex(
  db: Kysely<Database>,
  indexName: string,
  tableName: string,
): Promise<void> {
  try {
    await db.schema.dropIndex(indexName).on(tableName).execute();
    return;
  } catch {
    // fall through to the SQLite form
  }
  try {
    await db.schema.dropIndex(indexName).ifExists().execute();
  } catch {
    // already gone
  }
}

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable("group_closure")
    .ifNotExists()
    .addColumn("tenant_id", sql`varchar(191)`, (col) => col.notNull())
    .addColumn("ancestor_id", sql`varchar(26)`, (col) => col.notNull())
    .addColumn("descendant_id", sql`varchar(26)`, (col) => col.notNull())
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
  await safeCreateIndex(db, "groups_parent_idx", "groups", [
    "tenant_id",
    "parent_id",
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
  await safeDropIndex(db, "groups_parent_idx", "groups");
  await db.schema.dropTable("group_closure").ifExists().execute();
}
