import {
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

/**
 * Directory sync: one configuration per connection. The lease and the
 * checkpoint of the connection's sync are in the same row, so "start a sync"
 * is one conditional UPDATE. As in the SCIM tables, the key leads with
 * tenant_id and there is no foreign key.
 */
export const directoryProvisionings = sqliteTable(
  "directory_provisionings",
  {
    tenant_id: text("tenant_id", { length: 191 }).notNull(),
    connection_id: text("connection_id", { length: 191 }).notNull(),
    strategy: text("strategy", { length: 64 }).notNull(),
    // JSON-encoded DirectoryMappingEntry[]
    mapping: text("mapping").notNull(),
    synchronize_automatically: integer("synchronize_automatically", {
      mode: "boolean",
    })
      .notNull()
      .default(false),
    synchronize_groups: text("synchronize_groups", { length: 16 })
      .notNull()
      .default("off"),
    // JSON: options that Auth0 does not have.
    settings: text("settings"),
    created_at: text("created_at", { length: 35 }).notNull(),
    updated_at: text("updated_at", { length: 35 }).notNull(),
    last_synchronization_at: text("last_synchronization_at", { length: 35 }),
    last_synchronization_status: text("last_synchronization_status", {
      length: 16,
    }),
    last_synchronization_error: text("last_synchronization_error"),
    // JSON: what the last sync did.
    last_synchronization_result: text("last_synchronization_result"),
    next_synchronization_at: text("next_synchronization_at", { length: 35 }),
    // The sync that is queued, paused or running.
    synchronization_id: text("synchronization_id", { length: 64 }),
    // JSON-encoded DirectorySyncState
    sync_state: text("sync_state"),
    lease_token: text("lease_token", { length: 64 }),
    lease_expires_at: text("lease_expires_at", { length: 35 }),
  },
  (table) => [
    primaryKey({
      columns: [table.tenant_id, table.connection_id],
      name: "directory_provisionings_pk",
    }),
  ],
);

/** The groups picked for `synchronize_groups: "selected"`. */
export const directorySynchronizedGroups = sqliteTable(
  "directory_synchronized_groups",
  {
    tenant_id: text("tenant_id", { length: 191 }).notNull(),
    connection_id: text("connection_id", { length: 191 }).notNull(),
    group_id: text("group_id", { length: 128 }).notNull(),
    name: text("name", { length: 150 }),
    email: text("email", { length: 254 }),
    direct_members_count: integer("direct_members_count"),
  },
  (table) => [
    primaryKey({
      columns: [table.tenant_id, table.connection_id, table.group_id],
      name: "directory_synchronized_groups_pk",
    }),
  ],
);
