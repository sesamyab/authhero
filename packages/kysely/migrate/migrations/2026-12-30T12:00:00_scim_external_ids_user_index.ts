import { Kysely } from "kysely";
import { Database } from "../../src/db";

/**
 * An index to find the SCIM and directory sync ids of a user. The primary key
 * has the connection between the tenant and the user, so deleting a user reads
 * every row of the tenant without it, and on MySQL also locks them until the
 * deletion commits.
 *
 * MySQL builds the index online: the table stays readable and writable. The
 * adapter works before and after this migration. Run it before the version
 * that deletes these rows together with the user.
 */
const INDEX = "scim_external_ids_tenant_user_idx";

// MySQL has no `CREATE INDEX IF NOT EXISTS`, so tolerate its "duplicate key
// name" (errno 1061) and SQLite's "already exists": a re-run is safe.
function isDuplicateIndex(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    ("errno" in error && error.errno === 1061) ||
    /1061|duplicate key name|already exists/i.test(error.message)
  );
}

export async function up(db: Kysely<Database>): Promise<void> {
  try {
    await db.schema
      .createIndex(INDEX)
      .on("scim_external_ids")
      .columns(["tenant_id", "user_id"])
      .execute();
  } catch (error: unknown) {
    if (!isDuplicateIndex(error)) throw error;
  }
}

export async function down(db: Kysely<Database>): Promise<void> {
  // MySQL needs the table name, and SQLite refuses it.
  const mysql = db
    .selectFrom("scim_external_ids")
    .select("user_id")
    .compile()
    .sql.includes("`");
  const drop = db.schema.dropIndex(INDEX);
  await (mysql ? drop.on("scim_external_ids") : drop).execute();
}
