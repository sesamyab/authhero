import { Kysely } from "kysely";
import { Database } from "../../src/db";

// A missing placement keeps the existing widget logo behavior.
const COLUMN = "page_background_logo_placement";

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
      .alterTable("themes")
      .addColumn(COLUMN, "varchar(24)")
      .execute();
  } catch (error: unknown) {
    // Tolerate "duplicate column" so a re-run is safe.
    if (!isDuplicateColumn(error)) throw error;
  }
}

export async function down(db: Kysely<Database>): Promise<void> {
  try {
    await db.schema.alterTable("themes").dropColumn(COLUMN).execute();
  } catch (error: unknown) {
    if (!isMissingColumn(error)) throw error;
  }
}
