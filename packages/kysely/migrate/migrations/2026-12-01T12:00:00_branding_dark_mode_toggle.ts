import { Kysely } from "kysely";
import { Database } from "../../src/db";

/**
 * Tenant switch for the universal login dark-mode toggle (#1841). Nullable
 * integer (0/1): existing rows read back unset, which keeps the toggle on.
 * Auth0 has no equivalent, so this is AuthHero-only.
 */
const COLUMN = "dark_mode_toggle";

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
  try {
    await db.schema
      .alterTable("branding")
      .addColumn(COLUMN, "integer")
      .execute();
  } catch (error: unknown) {
    // Tolerate "duplicate column" so a re-run is safe.
    if (!isDuplicateColumn(error)) throw error;
  }
}

export async function down(db: Kysely<Database>): Promise<void> {
  try {
    await db.schema.alterTable("branding").dropColumn(COLUMN).execute();
  } catch (error: unknown) {
    if (!isMissingColumn(error)) throw error;
  }
}
