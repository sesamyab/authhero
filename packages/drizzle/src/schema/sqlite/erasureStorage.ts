import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// Storage for wrapped per-user data keys and permanent erasure. The tables live
// in the tenant's own database and stay empty unless the host uses
// createErasureStorage().
//
// - Generations and lifecycle status have their own tables instead of columns
//   on `tenants` and `users`, because those rows are read whole and returned by
//   the Management API and the tenant export.
// - Keys lead with tenant_id, as elsewhere, so the same migration is safe in a
//   database with several tenants.
// - There are no foreign keys: a tombstone outlives the user it names, and no
//   cascade may remove a key or a receipt outside the erasure protocol.

export const tenantGenerations = sqliteTable("tenant_generations", {
  tenant_id: text("tenant_id", { length: 191 }).primaryKey(),
  traffic_generation: integer("traffic_generation").notNull(),
  updated_at: text("updated_at", { length: 35 }).notNull(),
});

export const userSubjects = sqliteTable(
  "user_subjects",
  {
    tenant_id: text("tenant_id", { length: 191 }).notNull(),
    subject_id: text("subject_id", { length: 64 }).notNull(),
    // Null once erased. SQLite treats nulls as distinct in the unique index, so
    // the same user_id can then get a new subject.
    user_id: text("user_id", { length: 255 }),
    status: text("status", {
      length: 16,
      enum: ["active", "quarantined", "erased"],
    })
      .notNull()
      .default("active"),
    auth_generation: integer("auth_generation").notNull().default(1),
    link_revision: integer("link_revision").notNull().default(0),
    created_at: text("created_at", { length: 35 }).notNull(),
    updated_at: text("updated_at", { length: 35 }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.tenant_id, table.subject_id],
      name: "user_subjects_pk",
    }),
    uniqueIndex("user_subjects_user_uq").on(table.tenant_id, table.user_id),
  ],
);

export const userKeys = sqliteTable(
  "user_keys",
  {
    tenant_id: text("tenant_id", { length: 191 }).notNull(),
    subject_id: text("subject_id", { length: 64 }).notNull(),
    purpose: text("purpose", { length: 64 }).notNull(),
    // The highest version is the active one.
    key_version: integer("key_version").notNull(),
    // Encrypted under kek_id. Never a bare key.
    wrapped_dek: text("wrapped_dek").notNull(),
    kek_id: text("kek_id", { length: 128 }).notNull(),
    created_at: text("created_at", { length: 35 }).notNull(),
    // Always set. Only nullable because the column was added later (0038), and
    // SQLite can't add a required one without a default. A key without an id is
    // not usable: no sealed value can name it.
    key_id: text("key_id", { length: 64 }),
  },
  (table) => [
    primaryKey({
      columns: [
        table.tenant_id,
        table.subject_id,
        table.purpose,
        table.key_version,
      ],
      name: "user_keys_pk",
    }),
    uniqueIndex("user_keys_key_id_uq").on(table.tenant_id, table.key_id),
  ],
);

export const tombstones = sqliteTable(
  "tombstones",
  {
    tenant_id: text("tenant_id", { length: 191 }).notNull(),
    kind: text("kind", {
      length: 32,
      enum: ["user", "identity", "organization", "connection", "client"],
    }).notNull(),
    entity_id: text("entity_id", { length: 128 }).notNull(),
    operation_id: text("operation_id", { length: 128 }).notNull(),
    journal_seq: integer("journal_seq").notNull(),
    decided_at: text("decided_at", { length: 35 }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.tenant_id, table.kind, table.entity_id],
      name: "tombstones_pk",
    }),
    uniqueIndex("tombstones_operation_uq").on(
      table.tenant_id,
      table.operation_id,
    ),
    uniqueIndex("tombstones_journal_seq_uq").on(
      table.tenant_id,
      table.journal_seq,
    ),
  ],
);

export const erasureSteps = sqliteTable(
  "erasure_steps",
  {
    tenant_id: text("tenant_id", { length: 191 }).notNull(),
    operation_id: text("operation_id", { length: 128 }).notNull(),
    step: text("step", { length: 64 }).notNull(),
    done_at: text("done_at", { length: 35 }),
    attempts: integer("attempts").notNull().default(0),
    // Null once the step is done.
    next_attempt_at: text("next_attempt_at", { length: 35 }),
    last_error_code: text("last_error_code", { length: 64 }),
  },
  (table) => [
    primaryKey({
      columns: [table.tenant_id, table.operation_id, table.step],
      name: "erasure_steps_pk",
    }),
    index("erasure_steps_due_idx").on(table.tenant_id, table.next_attempt_at),
  ],
);
