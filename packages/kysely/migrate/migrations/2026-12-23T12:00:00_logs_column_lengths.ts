import { Kysely, sql } from "kysely";
import { Database } from "../../src/db";

/**
 * Widen the `logs` columns whose values can't be shortened without losing
 * their meaning (#2001):
 *
 *  - `type`: many log types are longer than 8 characters. 63 is the longest
 *    length MySQL can change to without copying the table: with utf8mb4 it
 *    still takes one length byte.
 *  - `user_id`: as long as `users.user_id`.
 *  - `details`: has to be `text`. MySQL limits a row to 65,535 bytes without
 *    counting `text` columns, and `auth0_client` takes half of that.
 *
 * One statement, because `details` makes MySQL copy the table and this way it
 * is copied once. The adapter works before and after this migration, so it can
 * run whenever it suits, also after the new code is deployed.
 */
export async function up(db: Kysely<Database>): Promise<void> {
  // SQLite does not enforce lengths and can't change a column.
  if (!isMysql(db)) return;
  await sql`ALTER TABLE \`logs\` MODIFY COLUMN \`type\` varchar(63) NOT NULL, MODIFY COLUMN \`user_id\` varchar(255), MODIFY COLUMN \`details\` text`.execute(
    db,
  );
}

// The columns keep their length: stored values may no longer fit the old one,
// and earlier versions of the adapter work with the wider columns.
export async function down(_db: Kysely<Database>): Promise<void> {}

// Read from the compiler, because the SQL export answers every query.
function isMysql(db: Kysely<Database>): boolean {
  return db.selectFrom("logs").select("log_id").compile().sql.includes("`");
}
