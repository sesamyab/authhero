import { Kysely, sql } from "kysely";
import { Database } from "../../src/db";

/**
 * Storage for wrapped per-user data keys and permanent erasure (#1979), as in
 * migrations 0035 and 0038 of the drizzle adapter. It only creates five empty tables and
 * locks no existing one. Nothing uses them unless a host calls
 * `createErasureStorage()`.
 *
 * - The database is shared by many tenants, so tenant_id leads every key.
 * - No foreign keys: a tombstone outlives the user it names, and no cascade may
 *   remove a key or a receipt outside the erasure protocol.
 * - Every string that identifies something compares by bytes on MySQL, as it
 *   does on SQLite. The default collation would take `sub_a` and `sub_A` for
 *   the same subject. utf8mb4_0900_bin is NO PAD, so trailing spaces count too;
 *   with utf8mb4_bin they would not.
 * - Counters are bigint: `integer` has only 32 bits on MySQL.
 */

// Read from the compiler, because the SQL export answers every query.
function isMysql(db: Kysely<Database>): boolean {
  return db
    .selectFrom("user_keys")
    .select("key_version")
    .compile()
    .sql.includes("`");
}

export async function up(db: Kysely<Database>): Promise<void> {
  const mysql = isMysql(db);
  const exact = (length: number) =>
    mysql
      ? sql`varchar(${sql.raw(String(length))}) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin`
      : sql`varchar(${sql.raw(String(length))})`;

  await db.schema
    .createTable("tenant_generations")
    .ifNotExists()
    .addColumn("tenant_id", exact(191), (col) => col.notNull())
    .addColumn("traffic_generation", "bigint", (col) => col.notNull())
    .addColumn("updated_at", "varchar(35)", (col) => col.notNull())
    .addPrimaryKeyConstraint("tenant_generations_pk", ["tenant_id"])
    .execute();

  await db.schema
    .createTable("user_subjects")
    .ifNotExists()
    .addColumn("tenant_id", exact(191), (col) => col.notNull())
    .addColumn("subject_id", exact(64), (col) => col.notNull())
    // Null once erased. Nulls are distinct in the unique key, so the same
    // user_id can then get a new subject.
    .addColumn("user_id", exact(255))
    .addColumn("status", "varchar(16)", (col) =>
      col.notNull().defaultTo("active"),
    )
    .addColumn("auth_generation", "bigint", (col) => col.notNull().defaultTo(1))
    .addColumn("link_revision", "bigint", (col) => col.notNull().defaultTo(0))
    .addColumn("created_at", "varchar(35)", (col) => col.notNull())
    .addColumn("updated_at", "varchar(35)", (col) => col.notNull())
    .addPrimaryKeyConstraint("user_subjects_pk", ["tenant_id", "subject_id"])
    .addUniqueConstraint("user_subjects_user_uq", ["tenant_id", "user_id"])
    .execute();

  await db.schema
    .createTable("user_keys")
    .ifNotExists()
    .addColumn("tenant_id", exact(191), (col) => col.notNull())
    .addColumn("subject_id", exact(64), (col) => col.notNull())
    .addColumn("purpose", exact(64), (col) => col.notNull())
    // The highest version is the active one.
    .addColumn("key_version", "integer", (col) => col.notNull())
    // Encrypted under kek_id. Never a bare key.
    .addColumn("wrapped_dek", "text", (col) => col.notNull())
    .addColumn("kek_id", exact(128), (col) => col.notNull())
    .addColumn("created_at", "varchar(35)", (col) => col.notNull())
    // Random. Sealed values name the key by it.
    .addColumn("key_id", exact(64), (col) => col.notNull())
    .addPrimaryKeyConstraint("user_keys_pk", [
      "tenant_id",
      "subject_id",
      "purpose",
      "key_version",
    ])
    .addUniqueConstraint("user_keys_key_id_uq", ["tenant_id", "key_id"])
    .execute();

  await db.schema
    .createTable("tombstones")
    .ifNotExists()
    .addColumn("tenant_id", exact(191), (col) => col.notNull())
    .addColumn("kind", exact(32), (col) => col.notNull())
    .addColumn("entity_id", exact(128), (col) => col.notNull())
    .addColumn("operation_id", exact(128), (col) => col.notNull())
    .addColumn("journal_seq", "bigint", (col) => col.notNull())
    .addColumn("decided_at", "varchar(35)", (col) => col.notNull())
    .addPrimaryKeyConstraint("tombstones_pk", [
      "tenant_id",
      "kind",
      "entity_id",
    ])
    .addUniqueConstraint("tombstones_operation_uq", [
      "tenant_id",
      "operation_id",
    ])
    .addUniqueConstraint("tombstones_journal_seq_uq", [
      "tenant_id",
      "journal_seq",
    ])
    .execute();

  // MySQL has no CREATE INDEX IF NOT EXISTS, and a migration that stopped
  // halfway is run again. There the index is part of the table instead.
  const steps = db.schema
    .createTable("erasure_steps")
    .ifNotExists()
    .addColumn("tenant_id", exact(191), (col) => col.notNull())
    .addColumn("operation_id", exact(128), (col) => col.notNull())
    .addColumn("step", exact(64), (col) => col.notNull())
    .addColumn("done_at", "varchar(35)")
    .addColumn("attempts", "integer", (col) => col.notNull().defaultTo(0))
    // Null once the step is done.
    .addColumn("next_attempt_at", "varchar(35)")
    .addColumn("last_error_code", "varchar(64)")
    .addPrimaryKeyConstraint("erasure_steps_pk", [
      "tenant_id",
      "operation_id",
      "step",
    ]);
  const due = ["tenant_id", "next_attempt_at"] as const;
  if (mysql) {
    await steps.addIndex("erasure_steps_due_idx", [...due]).execute();
  } else {
    await steps.execute();
    await db.schema
      .createIndex("erasure_steps_due_idx")
      .ifNotExists()
      .on("erasure_steps")
      .columns([...due])
      .execute();
  }
}

// Drops the keys as well, and with them everything that was sealed.
export async function down(db: Kysely<Database>): Promise<void> {
  for (const table of [
    "erasure_steps",
    "tombstones",
    "user_keys",
    "user_subjects",
    "tenant_generations",
  ]) {
    await db.schema.dropTable(table).ifExists().execute();
  }
}
