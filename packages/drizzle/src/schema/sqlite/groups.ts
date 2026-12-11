import {
  sqliteTable,
  text,
  integer,
  primaryKey,
  index,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

/**
 * User groups (#1883). A group's members inherit the roles assigned to the
 * group. Groups belong to the tenant; the organization scope sits on the role
 * assignment (`group_roles.organization_id`), the same as `user_roles`.
 */
export const groups = sqliteTable(
  "groups",
  {
    tenant_id: text("tenant_id", { length: 191 }).notNull(),
    // 'grp_' + nanoid, like Auth0's ^grp_… ids
    id: text("id", { length: 26 }).notNull(),
    // 'connection' (SCIM) | 'tenant' (POST /groups); 'organization' reserved
    type: text("type", { length: 16 }).notNull(),
    // '' unless type = 'connection'
    connection_id: text("connection_id", { length: 191 }).notNull().default(""),
    external_id: text("external_id", { length: 256 }),
    // Synced groups have names of up to 150 characters. SQLite ignores the
    // length; changing it here would only make drizzle-kit rebuild the table.
    name: text("name", { length: 128 }).notNull(),
    description: text("description", { length: 255 }),
    metadata: text("metadata"),
    // Nesting (phase 2): the group this one is nested in, NULL at the top
    // level. Source of truth for group_closure.
    parent_id: text("parent_id", { length: 26 }),
    created_at: text("created_at", { length: 35 }).notNull(),
    updated_at: text("updated_at", { length: 35 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenant_id, table.id], name: "groups_pk" }),
    uniqueIndex("groups_connection_name_uq").on(
      table.tenant_id,
      table.connection_id,
      table.name,
    ),
    uniqueIndex("groups_external_id_uq").on(
      table.tenant_id,
      table.connection_id,
      table.external_id,
    ),
    // Ends with id so a page of child groups is read in id order straight
    // from the index.
    index("groups_parent_idx").on(table.tenant_id, table.parent_id, table.id),
  ],
);

/**
 * Transitive closure of `groups.parent_id` (#1883 phase 2), derived from it
 * and maintained by the groups adapter. One row per (ancestor, descendant)
 * pair, including a self-row (depth 0) for every group. Users never appear
 * here, so moving a group only rewrites rows for the groups below it.
 */
export const groupClosure = sqliteTable(
  "group_closure",
  {
    tenant_id: text("tenant_id", { length: 191 }).notNull(),
    ancestor_id: text("ancestor_id", { length: 26 }).notNull(),
    descendant_id: text("descendant_id", { length: 26 }).notNull(),
    depth: integer("depth").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.tenant_id, table.ancestor_id, table.descendant_id],
      name: "group_closure_pk",
    }),
    index("group_closure_descendant_idx").on(
      table.tenant_id,
      table.descendant_id,
    ),
  ],
);

export const userGroups = sqliteTable(
  "user_groups",
  {
    tenant_id: text("tenant_id", { length: 191 }).notNull(),
    user_id: text("user_id", { length: 255 }).notNull(),
    group_id: text("group_id", { length: 26 }).notNull(),
    created_at: text("created_at", { length: 35 }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.tenant_id, table.user_id, table.group_id],
      name: "user_groups_pk",
    }),
    index("user_groups_group_fk").on(table.tenant_id, table.group_id),
  ],
);

/**
 * Roles assigned to a group. Same shape as `user_roles`: organization_id ''
 * is a tenant-level assignment, '<org>' applies only in that organization.
 */
export const groupRoles = sqliteTable(
  "group_roles",
  {
    tenant_id: text("tenant_id", { length: 191 }).notNull(),
    group_id: text("group_id", { length: 26 }).notNull(),
    role_id: text("role_id", { length: 21 }).notNull(),
    organization_id: text("organization_id", { length: 191 })
      .notNull()
      .default(""),
    created_at: text("created_at", { length: 35 }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.tenant_id,
        table.group_id,
        table.role_id,
        table.organization_id,
      ],
      name: "group_roles_pk",
    }),
    index("group_roles_role_fk").on(table.tenant_id, table.role_id),
    index("group_roles_organization_fk").on(
      table.tenant_id,
      table.organization_id,
    ),
  ],
);
