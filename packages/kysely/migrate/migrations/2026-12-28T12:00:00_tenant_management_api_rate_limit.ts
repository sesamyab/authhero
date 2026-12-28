import { Kysely, sql } from "kysely";
import { Database } from "../../src/db";

/**
 * `tenants.management_api_rate_limit`, the rate limit tier of the tenant's
 * management API calls. Nullable: existing tenants read back without it and
 * stay unlimited, as before.
 */
const COLUMNS = ["management_api_rate_limit"] as const;

function isDuplicateColumn(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.includes("1060") ||
      error.message.toLowerCase().includes("duplicate column"))
  );
}

function isMissingColumn(error: unknown): boolean {
  return (
    error instanceof Error &&
    (("errno" in error && error.errno === 1091) ||
      ("code" in error && error.code === "ER_CANT_DROP_FIELD_OR_KEY") ||
      error.message.includes("1091") ||
      error.message.toLowerCase().includes("no such column"))
  );
}

export async function up(db: Kysely<Database>): Promise<void> {
  for (const column of COLUMNS) {
    try {
      await db.schema
        .alterTable("tenants")
        .addColumn(column, sql`varchar(32)`)
        .execute();
    } catch (error: unknown) {
      // Tolerate "duplicate column" so a re-run is safe.
      if (!isDuplicateColumn(error)) throw error;
    }
  }
}

export async function down(db: Kysely<Database>): Promise<void> {
  for (const column of [...COLUMNS].reverse()) {
    try {
      await db.schema.alterTable("tenants").dropColumn(column).execute();
    } catch (error: unknown) {
      if (!isMissingColumn(error)) throw error;
    }
  }
}
