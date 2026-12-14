import { Kysely, sql } from "kysely";
import { Database } from "../../src/db";

/**
 * Directory sync:
 *
 *   - directory_provisionings: one configuration per connection, with the
 *     lease and the checkpoint of its sync. They share the row so "start a
 *     sync" is one conditional UPDATE, which is atomic without a transaction.
 *   - directory_synchronized_groups: the groups picked for
 *     `synchronize_groups: "selected"`.
 *   - scim_external_ids.status: how the sync last saw the user, so it only
 *     unblocks users it blocked itself.
 *   - groups.name grows to 150 characters, the length Auth0 accepts for the
 *     name of a synced group.
 *
 * As in the SCIM tables, every key leads with tenant_id and there are no
 * foreign keys. JSON columns are TEXT without a default (MySQL allows none);
 * the adapter always writes a value.
 */

// Same check as in the groups migration: read from the compiler, so the SQL
// export emits plain SQLite DDL.
function isMysql(db: Kysely<Database>): boolean {
  return db.selectFrom("groups").select("id").compile().sql.includes("`");
}

export async function up(db: Kysely<Database>): Promise<void> {
  const mysql = isMysql(db);

  await db.schema
    .createTable("directory_provisionings")
    .ifNotExists()
    .addColumn("tenant_id", sql`varchar(191)`, (col) => col.notNull())
    .addColumn("connection_id", sql`varchar(191)`, (col) => col.notNull())
    .addColumn("strategy", sql`varchar(64)`, (col) => col.notNull())
    .addColumn("mapping", sql`text`, (col) => col.notNull())
    .addColumn("synchronize_automatically", sql`integer`, (col) =>
      col.notNull().defaultTo(0),
    )
    .addColumn("synchronize_groups", sql`varchar(16)`, (col) =>
      col.notNull().defaultTo("off"),
    )
    // JSON: options that Auth0 does not have.
    .addColumn("settings", sql`text`)
    .addColumn("created_at", sql`varchar(35)`, (col) => col.notNull())
    .addColumn("updated_at", sql`varchar(35)`, (col) => col.notNull())
    .addColumn("last_synchronization_at", sql`varchar(35)`)
    .addColumn("last_synchronization_status", sql`varchar(16)`)
    .addColumn("last_synchronization_error", sql`text`)
    // JSON: what the last sync did.
    .addColumn(
      "last_synchronization_result",
      mysql ? sql`mediumtext` : sql`text`,
    )
    .addColumn("next_synchronization_at", sql`varchar(35)`)
    .addColumn("synchronization_id", sql`varchar(64)`)
    // JSON checkpoint. It holds error lists, so 64 KB could be too small.
    .addColumn("sync_state", mysql ? sql`mediumtext` : sql`text`)
    .addColumn("lease_token", sql`varchar(64)`)
    .addColumn("lease_expires_at", sql`varchar(35)`)
    .addPrimaryKeyConstraint("directory_provisionings_pk", [
      "tenant_id",
      "connection_id",
    ])
    .execute();

  await db.schema
    .createTable("directory_synchronized_groups")
    .ifNotExists()
    .addColumn("tenant_id", sql`varchar(191)`, (col) => col.notNull())
    .addColumn("connection_id", sql`varchar(191)`, (col) => col.notNull())
    // Compared by bytes, as groups.external_id is.
    .addColumn(
      "group_id",
      mysql
        ? sql`varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin`
        : sql`varchar(128)`,
      (col) => col.notNull(),
    )
    .addColumn("name", sql`varchar(150)`)
    .addColumn("email", sql`varchar(254)`)
    .addColumn("direct_members_count", sql`integer`)
    .addPrimaryKeyConstraint("directory_synchronized_groups_pk", [
      "tenant_id",
      "connection_id",
      "group_id",
    ])
    .execute();

  await db.schema
    .alterTable("scim_external_ids")
    .addColumn("status", sql`varchar(16)`)
    .execute();

  // SQLite does not enforce the length. MODIFY restates the whole column, so
  // the collation has to match the groups migration.
  if (mysql) {
    await sql`ALTER TABLE \`groups\` MODIFY COLUMN \`name\` varchar(150) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL`.execute(
      db,
    );
  }
}

// groups.name keeps its new length: a name that uses it would not fit.
export async function down(db: Kysely<Database>): Promise<void> {
  await db.schema
    .alterTable("scim_external_ids")
    .dropColumn("status")
    .execute();
  await db.schema
    .dropTable("directory_synchronized_groups")
    .ifExists()
    .execute();
  await db.schema.dropTable("directory_provisionings").ifExists().execute();
}
