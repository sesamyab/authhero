import {
  and,
  asc,
  count,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  or,
  sql,
  SQL,
} from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import {
  generateGroupId,
  groupFromRow,
  groupScopeError,
  groupMetadataToRow,
  isUniqueViolation,
  type Group,
  type GroupInsert,
  type GroupMemberChanges,
  type GroupWriteCondition,
  type GroupWriteLease,
  type GroupRolesAdapter,
  type GroupsAdapter,
  type GroupUpdate,
  type ListGroupsParams,
  type ListParams,
  type EffectivePermission,
  type EffectiveRole,
  type Role,
  type UserGroupsAdapter,
  type GroupMembership,
} from "@authhero/adapter-interfaces";
import { unionAll } from "drizzle-orm/sqlite-core";
import {
  directoryProvisionings,
  groupClosure,
  groupRoles,
  groups,
  rolePermissions,
  roles,
  userGroups,
  userPermissions,
  userRoles,
} from "../schema/sqlite";
import {
  isKeysetRequest,
  keysetCondition,
  keysetOrderBy,
  keysetTake,
  sliceWithNext,
} from "../helpers/paginate";
import { runAtomic, runAtomicWrites, type AtomicStatementList } from "./atomic";
import { insertSelfRow, removeGroup, setGroupParent } from "./group-tree";
import type { DrizzleDb } from "./types";

// D1 allows at most 100 bound parameters per statement. A user_groups or
// group_roles row binds 4–5 values, so insert 20 rows per statement and match
// on at most 90 ids per delete. All chunks go into one atomic batch.
const INSERT_CHUNK = 20;
const DELETE_CHUNK = 90;
// Guarded statements bind up to seven values besides the member ids (D1
// allows 100 bound parameters per statement).
const GUARDED_CHUNK = 80;
// listMembersOfGroups binds the group ids plus five more values.
const MEMBERSHIP_GROUP_CHUNK = 90;
const MEMBERSHIP_PAGE = 5000;

function chunk<T>(values: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    out.push(values.slice(i, i + size));
  }
  return out;
}

function toStatementList<T extends AtomicStatementList[number]>(
  statements: T[],
): AtomicStatementList | undefined {
  const [first, ...rest] = statements;
  return first ? [first, ...rest] : undefined;
}

type RoleRow = typeof roles.$inferSelect;

/**
 * The groups whose role assignments reach a user, as rows of
 * (`member_group_id`, `member_depth`; names that clash with no joined
 * column): the user's own groups at depth 0, read from `user_groups` so a
 * group missing its closure self-row (e.g. one written by a worker that
 * predates the closure) still counts, and every group they are nested in,
 * from the closure rows with depth > 0 (#1883).
 */
function memberGroups(db: DrizzleDb, tenantId: string, userId: string) {
  const own = db
    .select({
      member_group_id: sql<string>`${userGroups.group_id}`.as(
        "member_group_id",
      ),
      member_depth: sql<number>`0`.as("member_depth"),
    })
    .from(userGroups)
    .where(
      and(eq(userGroups.tenant_id, tenantId), eq(userGroups.user_id, userId)),
    );
  const ancestors = db
    .select({
      member_group_id: sql<string>`${groupClosure.ancestor_id}`.as(
        "member_group_id",
      ),
      member_depth: sql<number>`${groupClosure.depth}`.as("member_depth"),
    })
    .from(userGroups)
    .innerJoin(
      groupClosure,
      and(
        eq(groupClosure.tenant_id, userGroups.tenant_id),
        eq(groupClosure.descendant_id, userGroups.group_id),
        gt(groupClosure.depth, 0),
      ),
    )
    .where(
      and(eq(userGroups.tenant_id, tenantId), eq(userGroups.user_id, userId)),
    );
  return unionAll(own, ancestors).as("member_groups");
}

function roleFromRow(row: RoleRow): Role {
  const role: Role = { id: row.id, name: row.name };
  if (row.description !== null) role.description = row.description;
  if (row.is_system) role.is_system = true;
  if (row.metadata) {
    try {
      const parsed: unknown = JSON.parse(row.metadata);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        role.metadata = Object.fromEntries(Object.entries(parsed));
      }
    } catch {
      // ignore unparseable metadata
    }
  }
  role.created_at = row.created_at;
  role.updated_at = row.updated_at;
  return role;
}

function conflict(): HTTPException {
  return new HTTPException(409, {
    message: "A group with this name or external_id already exists",
  });
}

/** Scope filter for group_roles.organization_id (undefined = every scope). */
function scopeCondition(organizationId: string | undefined): SQL | undefined {
  return organizationId === undefined
    ? undefined
    : eq(groupRoles.organization_id, organizationId);
}

/**
 * Organization scopes a token reads: tenant-level (`""`) always, plus the
 * token's organization when it has one.
 */
function tokenScopes(organizationId: string | undefined): string[] {
  return organizationId ? ["", organizationId] : [""];
}

const groupKeyset = {
  sortColumn: groups.id,
  idColumn: groups.id,
  sortOrder: "asc" as const,
};

/** The row of a new group; throws a 400 when type and connection disagree. */
function newGroupRow(
  tenantId: string,
  params: GroupInsert,
): typeof groups.$inferSelect {
  const scopeError = groupScopeError(params);
  if (scopeError) throw new HTTPException(400, { message: scopeError });
  const now = new Date().toISOString();
  return {
    tenant_id: tenantId,
    id: params.id || generateGroupId(),
    type: params.type || "tenant",
    connection_id: params.connection_id || "",
    external_id: params.external_id ?? null,
    name: params.name,
    description: params.description ?? null,
    metadata: groupMetadataToRow(params.metadata),
    parent_id: null,
    created_at: now,
    updated_at: now,
  };
}

function groupUpdateValues(
  updates: GroupUpdate,
): Partial<typeof groups.$inferInsert> {
  const values: Partial<typeof groups.$inferInsert> = {
    updated_at: new Date().toISOString(),
  };
  if (updates.name !== undefined) values.name = updates.name;
  if (updates.description !== undefined) {
    values.description = updates.description;
  }
  if (updates.external_id !== undefined) {
    values.external_id = updates.external_id;
  }
  if (updates.metadata !== undefined) {
    values.metadata = groupMetadataToRow(updates.metadata);
  }
  return values;
}

/** Run a group write, turning a uniqueness violation into the 409. */
async function withConflict<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict();
    throw error;
  }
}

function memberInserts(
  db: DrizzleDb,
  tenantId: string,
  groupId: string,
  userIds: string[],
) {
  const now = new Date().toISOString();
  return chunk([...new Set(userIds)], INSERT_CHUNK).map((ids) =>
    db
      .insert(userGroups)
      .values(
        ids.map((user_id) => ({
          tenant_id: tenantId,
          user_id,
          group_id: groupId,
          created_at: now,
        })),
      )
      .onConflictDoNothing(),
  );
}

/**
 * The group row, and only while it matches `condition` and the sync holds
 * `lease`, when given.
 */
function groupFilter(
  db: DrizzleDb,
  tenantId: string,
  groupId: string,
  condition?: GroupWriteCondition,
  lease?: GroupWriteLease,
): SQL | undefined {
  return and(
    eq(groups.tenant_id, tenantId),
    eq(groups.id, groupId),
    lease
      ? exists(
          db
            .select({ id: directoryProvisionings.connection_id })
            .from(directoryProvisionings)
            .where(
              and(
                eq(directoryProvisionings.tenant_id, tenantId),
                eq(directoryProvisionings.connection_id, lease.connection_id),
                eq(directoryProvisionings.lease_token, lease.token),
              ),
            ),
        )
      : undefined,
    ...(condition
      ? [
          eq(groups.name, condition.name),
          condition.external_id === undefined
            ? isNull(groups.external_id)
            : eq(groups.external_id, condition.external_id),
        ]
      : []),
  );
}

/**
 * Member writes for one batch that do nothing unless the group row matches
 * `filter`: a group deleted (or, with a condition, renamed) just before the
 * batch gets no stray membership changes.
 */
function guardedMemberWrites(
  db: DrizzleDb,
  tenantId: string,
  groupId: string,
  filter: SQL | undefined,
  members: GroupMemberChanges,
) {
  const groupMatches = exists(
    db.select({ id: groups.id }).from(groups).where(filter),
  );
  const now = new Date().toISOString();
  const deletes = chunk([...new Set(members.remove ?? [])], GUARDED_CHUNK).map(
    (ids) =>
      db
        .delete(userGroups)
        .where(
          and(
            eq(userGroups.tenant_id, tenantId),
            eq(userGroups.group_id, groupId),
            inArray(userGroups.user_id, ids),
            groupMatches,
          ),
        ),
  );
  const inserts = chunk([...new Set(members.add ?? [])], GUARDED_CHUNK).map(
    (ids) => {
      const memberList = sql.join(
        ids.map((id) => sql`(${id})`),
        sql`, `,
      );
      return db
        .insert(userGroups)
        .select(
          db
            .select({
              tenant_id: sql<string>`${tenantId}`.as("tenant_id"),
              user_id: sql<string>`member.column1`.as("user_id"),
              group_id: sql<string>`${groupId}`.as("group_id"),
              created_at: sql<string>`${now}`.as("created_at"),
            })
            .from(sql`(values ${memberList}) as member`)
            .where(groupMatches),
        )
        .onConflictDoNothing();
    },
  );
  return [...deletes, ...inserts];
}

function memberDeletes(
  db: DrizzleDb,
  tenantId: string,
  groupId: string,
  userIds: string[],
) {
  return chunk([...new Set(userIds)], DELETE_CHUNK).map((ids) =>
    db
      .delete(userGroups)
      .where(
        and(
          eq(userGroups.tenant_id, tenantId),
          eq(userGroups.group_id, groupId),
          inArray(userGroups.user_id, ids),
        ),
      ),
  );
}

export function createGroupsAdapter(db: DrizzleDb): GroupsAdapter {
  return {
    async create(tenantId: string, params: GroupInsert): Promise<Group> {
      const row = newGroupRow(tenantId, params);
      // The group and its closure self-row (#1883 phase 2) in one atomic
      // write: one batch on D1. On a driver without batch() it waits for (or,
      // bound to a transaction, joins) the transaction open on the shared
      // connection, and its own transaction runs synchronously, so no direct
      // write from another request can land inside it and be rolled back
      // when the name is taken.
      await withConflict(() =>
        runAtomicWrites(db, [
          db.insert(groups).values(row),
          insertSelfRow(db, tenantId, row.id),
        ]),
      );
      return groupFromRow(row);
    },

    // One atomic write, so a conflict on the group also undoes the members.
    // Through runAtomicWrites for the same reason as create: it is never
    // fewer than two statements.
    async createWithMembers(
      tenantId: string,
      params: GroupInsert,
      userIds: string[],
    ): Promise<Group> {
      const row = newGroupRow(tenantId, params);
      await withConflict(() =>
        runAtomicWrites(db, [
          db.insert(groups).values(row),
          // The closure self-row (#1883 phase 2) belongs to the same write.
          insertSelfRow(db, tenantId, row.id),
          ...memberInserts(db, tenantId, row.id, userIds),
        ]),
      );
      return groupFromRow(row);
    },

    // One atomic batch: member removals and additions guarded by the group
    // row (and `condition`), then the update with the same filter. D1 cannot
    // branch inside a batch; the guards and the update see the same row, so
    // all of it applies or none, and the update's result is the answer.
    async updateWithMembers(
      tenantId: string,
      groupId: string,
      updates: GroupUpdate,
      members: GroupMemberChanges,
      condition?: GroupWriteCondition,
      lease?: GroupWriteLease,
    ): Promise<boolean> {
      const filter = groupFilter(db, tenantId, groupId, condition, lease);
      const statements = toStatementList<AtomicStatementList[number]>([
        ...guardedMemberWrites(db, tenantId, groupId, filter, members),
        db
          .update(groups)
          .set(groupUpdateValues(updates))
          .where(filter)
          .returning({ id: groups.id }),
      ]);
      // Never null: the update is always in the list.
      if (!statements) return false;
      const results = await withConflict(() => runAtomic(db, statements));
      const updated = results[results.length - 1];
      return Array.isArray(updated) && updated.length > 0;
    },

    async get(tenantId: string, groupId: string): Promise<Group | null> {
      const row = await db
        .select()
        .from(groups)
        .where(and(eq(groups.tenant_id, tenantId), eq(groups.id, groupId)))
        .get();
      return row ? groupFromRow(row) : null;
    },

    async list(tenantId: string, params: ListGroupsParams = {}) {
      const conditions: (SQL | undefined)[] = [eq(groups.tenant_id, tenantId)];
      if (params.connection_id !== undefined) {
        conditions.push(eq(groups.connection_id, params.connection_id));
      }
      if (params.name !== undefined) {
        conditions.push(eq(groups.name, params.name));
      }
      if (params.external_id !== undefined) {
        conditions.push(eq(groups.external_id, params.external_id));
      }
      if (params.type !== undefined) {
        conditions.push(eq(groups.type, params.type));
      }
      if (params.search) {
        // A literal substring match. instr(), not LIKE: D1 rejects LIKE
        // patterns longer than 50 bytes, and instr() has no wildcards to
        // escape. Both sides go through SQLite's lower().
        const search = params.search;
        conditions.push(
          or(
            sql`instr(lower(${groups.name}), lower(${search})) > 0`,
            sql`instr(lower(${groups.external_id}), lower(${search})) > 0`,
          ),
        );
      }

      if (isKeysetRequest(params)) {
        const take = keysetTake(params);
        const rows = await db
          .select()
          .from(groups)
          .where(and(...conditions, keysetCondition(params, groupKeyset)))
          .orderBy(...keysetOrderBy(groupKeyset))
          .limit(take + 1)
          .all();
        const page = sliceWithNext(rows, take, "id", "id");
        return {
          groups: page.rows.map(groupFromRow),
          start: 0,
          limit: take,
          length: page.rows.length,
          next: page.next,
        };
      }

      const perPage = params.per_page || 50;
      const pageIndex = params.page || 0;
      const rows = await db
        .select()
        .from(groups)
        .where(and(...conditions))
        .orderBy(asc(groups.name), asc(groups.id))
        .limit(perPage)
        .offset(pageIndex * perPage)
        .all();
      const result = {
        groups: rows.map(groupFromRow),
        start: pageIndex * perPage,
        limit: perPage,
        length: rows.length,
      };
      if (!params.include_totals) return result;
      const total = await db
        .select({ count: count() })
        .from(groups)
        .where(and(...conditions))
        .get();
      return { ...result, total: Number(total?.count ?? 0) };
    },

    async update(
      tenantId: string,
      groupId: string,
      updates: GroupUpdate,
      condition?: GroupWriteCondition,
    ): Promise<boolean> {
      // Through runAtomic for the same reason as create.
      const [result] = await withConflict(() =>
        runAtomic(db, [
          db
            .update(groups)
            .set(groupUpdateValues(updates))
            .where(groupFilter(db, tenantId, groupId, condition))
            .returning({ id: groups.id }),
        ]),
      );
      return Array.isArray(result) && result.length > 0;
    },

    remove(tenantId: string, groupId: string, options = {}) {
      return removeGroup(db, tenantId, groupId, options.recursive === true);
    },

    setParent(tenantId, groupId, parentId, options) {
      // A name or external id conflict fails the move's batch; the diagnosis
      // finds no tree rule broken and rethrows it, which becomes the 409.
      return withConflict(() =>
        setGroupParent(
          db,
          tenantId,
          groupId,
          parentId,
          options,
          options?.updates ? groupUpdateValues(options.updates) : {},
        ),
      );
    },

    async listChildren(tenantId, groupId, params = {}) {
      const take = keysetTake(params);
      const rows = await db
        .select()
        .from(groups)
        .where(
          and(
            eq(groups.tenant_id, tenantId),
            eq(groups.parent_id, groupId),
            keysetCondition(params, groupKeyset),
          ),
        )
        .orderBy(...keysetOrderBy(groupKeyset))
        .limit(take + 1)
        .all();
      const page = sliceWithNext(rows, take, "id", "id");
      return { groups: page.rows.map(groupFromRow), next: page.next };
    },
  };
}

export function createUserGroupsAdapter(db: DrizzleDb): UserGroupsAdapter {
  return {
    async assign(tenantId: string, groupId: string, userIds: string[]) {
      const statements = toStatementList(
        memberInserts(db, tenantId, groupId, userIds),
      );
      if (statements) await runAtomic(db, statements);
      return true;
    },

    async remove(tenantId: string, groupId: string, userIds: string[]) {
      const statements = toStatementList(
        memberDeletes(db, tenantId, groupId, userIds),
      );
      if (statements) await runAtomic(db, statements);
      return true;
    },

    async listMembers(tenantId: string, groupId: string, params = {}) {
      const filter = and(
        eq(userGroups.tenant_id, tenantId),
        eq(userGroups.group_id, groupId),
      );
      const cols = {
        sortColumn: userGroups.user_id,
        idColumn: userGroups.user_id,
        sortOrder: "asc" as const,
      };

      if (isKeysetRequest(params)) {
        const take = keysetTake(params);
        const rows = await db
          .select()
          .from(userGroups)
          .where(and(filter, keysetCondition(params, cols)))
          .orderBy(...keysetOrderBy(cols))
          .limit(take + 1)
          .all();
        const page = sliceWithNext(rows, take, "user_id", "user_id");
        return {
          members: page.rows,
          start: 0,
          limit: take,
          length: page.rows.length,
          next: page.next,
        };
      }

      const perPage = params.per_page || 50;
      const pageIndex = params.page || 0;
      const rows = await db
        .select()
        .from(userGroups)
        .where(filter)
        .orderBy(asc(userGroups.user_id))
        .limit(perPage)
        .offset(pageIndex * perPage)
        .all();
      const total = await db
        .select({ count: count() })
        .from(userGroups)
        .where(filter)
        .get();
      return {
        members: rows,
        start: pageIndex * perPage,
        limit: perPage,
        length: rows.length,
        total: Number(total?.count ?? 0),
      };
    },

    async listMembersOfGroups(tenantId: string, groupIds: string[]) {
      const memberships: GroupMembership[] = [];
      for (const ids of chunk([...new Set(groupIds)], MEMBERSHIP_GROUP_CHUNK)) {
        let last: GroupMembership | undefined;
        for (;;) {
          const rows: GroupMembership[] = await db
            .select({
              group_id: userGroups.group_id,
              user_id: userGroups.user_id,
            })
            .from(userGroups)
            .where(
              and(
                eq(userGroups.tenant_id, tenantId),
                inArray(userGroups.group_id, ids),
                last &&
                  or(
                    gt(userGroups.group_id, last.group_id),
                    and(
                      eq(userGroups.group_id, last.group_id),
                      gt(userGroups.user_id, last.user_id),
                    ),
                  ),
              ),
            )
            .orderBy(asc(userGroups.group_id), asc(userGroups.user_id))
            .limit(MEMBERSHIP_PAGE)
            .all();
          for (const row of rows) memberships.push(row);
          if (rows.length < MEMBERSHIP_PAGE) break;
          last = rows[rows.length - 1];
        }
      }
      return memberships;
    },

    async listGroups(tenantId: string, userId: string, params = {}) {
      const filter = and(
        eq(userGroups.tenant_id, tenantId),
        eq(userGroups.user_id, userId),
      );
      const join = and(
        eq(groups.tenant_id, userGroups.tenant_id),
        eq(groups.id, userGroups.group_id),
      );
      const toGroup = (row: {
        group: typeof groups.$inferSelect;
        membership_created_at: string;
      }) => ({
        ...groupFromRow(row.group),
        membership_created_at: row.membership_created_at,
      });

      if (isKeysetRequest(params)) {
        const take = keysetTake(params);
        const rows = await db
          .select({
            group: groups,
            membership_created_at: userGroups.created_at,
          })
          .from(userGroups)
          .innerJoin(groups, join)
          .where(and(filter, keysetCondition(params, groupKeyset)))
          .orderBy(...keysetOrderBy(groupKeyset))
          .limit(take + 1)
          .all();
        const mapped = rows.map(toGroup);
        const page = sliceWithNext(mapped, take, "id", "id");
        return {
          groups: page.rows,
          start: 0,
          limit: take,
          length: page.rows.length,
          next: page.next,
        };
      }

      const perPage = params.per_page || 50;
      const pageIndex = params.page || 0;
      const rows = await db
        .select({ group: groups, membership_created_at: userGroups.created_at })
        .from(userGroups)
        .innerJoin(groups, join)
        .where(filter)
        .orderBy(asc(groups.id))
        .limit(perPage)
        .offset(pageIndex * perPage)
        .all();
      const total = await db
        .select({ count: count() })
        .from(userGroups)
        .innerJoin(groups, join)
        .where(filter)
        .get();
      return {
        groups: rows.map(toGroup),
        start: pageIndex * perPage,
        limit: perPage,
        length: rows.length,
        total: Number(total?.count ?? 0),
      };
    },

    // One statement (#1883): direct user_roles plus the group_roles of the
    // user's groups and of the groups they are nested in (group_closure),
    // all under the token's scopes. The roles join drops
    // assignments to deleted roles.
    async listEffectiveRoles(
      tenantId: string,
      userId: string,
      organizationId?: string,
    ): Promise<EffectiveRole[]> {
      const scopes = tokenScopes(organizationId);
      const member = memberGroups(db, tenantId, userId);
      const direct = db
        .select({
          role_id: userRoles.role_id,
          name: roles.name,
          organization_id: userRoles.organization_id,
          group_id: sql<string | null>`NULL`.as("group_id"),
          depth: sql<number | null>`NULL`.as("depth"),
        })
        .from(userRoles)
        .innerJoin(
          roles,
          and(
            eq(roles.tenant_id, userRoles.tenant_id),
            eq(roles.id, userRoles.role_id),
          ),
        )
        .where(
          and(
            eq(userRoles.tenant_id, tenantId),
            eq(userRoles.user_id, userId),
            inArray(userRoles.organization_id, scopes),
          ),
        );
      const inherited = db
        .select({
          role_id: groupRoles.role_id,
          name: roles.name,
          organization_id: groupRoles.organization_id,
          group_id: sql<string | null>`${groupRoles.group_id}`.as("group_id"),
          depth: sql<number | null>`${member.member_depth}`.as("depth"),
        })
        // The user's groups and every group they are nested in (#1883).
        .from(member)
        .innerJoin(
          groupRoles,
          and(
            eq(groupRoles.tenant_id, tenantId),
            eq(groupRoles.group_id, member.member_group_id),
          ),
        )
        // Assignments written after their group was removed don't count.
        .innerJoin(
          groups,
          and(
            eq(groups.tenant_id, groupRoles.tenant_id),
            eq(groups.id, groupRoles.group_id),
          ),
        )
        .innerJoin(
          roles,
          and(
            eq(roles.tenant_id, groupRoles.tenant_id),
            eq(roles.id, groupRoles.role_id),
          ),
        )
        .where(and(inArray(groupRoles.organization_id, scopes)));
      const rows = await unionAll(direct, inherited).all();
      return rows.map((row) => ({
        role_id: row.role_id,
        name: row.name,
        organization_id: row.organization_id,
        ...(row.group_id ? { group_id: row.group_id } : {}),
        ...(row.group_id && row.depth !== null
          ? { depth: Number(row.depth) }
          : {}),
      }));
    },

    // One statement (#1883): permissions of direct roles, of group roles and
    // direct user_permissions, all under the token's scopes and audience.
    async listEffectivePermissions(
      tenantId: string,
      userId: string,
      { audience, organizationId },
    ): Promise<EffectivePermission[]> {
      const scopes = tokenScopes(organizationId);
      const member = memberGroups(db, tenantId, userId);
      const viaDirectRoles = db
        .select({
          resource_server_identifier:
            rolePermissions.resource_server_identifier,
          permission_name: rolePermissions.permission_name,
          role_id: sql<string | null>`${userRoles.role_id}`.as("role_id"),
          group_id: sql<string | null>`NULL`.as("group_id"),
          depth: sql<number | null>`NULL`.as("depth"),
        })
        .from(userRoles)
        .innerJoin(
          roles,
          and(
            eq(roles.tenant_id, userRoles.tenant_id),
            eq(roles.id, userRoles.role_id),
          ),
        )
        .innerJoin(
          rolePermissions,
          and(
            eq(rolePermissions.tenant_id, userRoles.tenant_id),
            eq(rolePermissions.role_id, userRoles.role_id),
          ),
        )
        .where(
          and(
            eq(userRoles.tenant_id, tenantId),
            eq(userRoles.user_id, userId),
            inArray(userRoles.organization_id, scopes),
            audience === undefined
              ? undefined
              : eq(rolePermissions.resource_server_identifier, audience),
          ),
        );
      const viaGroupRoles = db
        .select({
          resource_server_identifier:
            rolePermissions.resource_server_identifier,
          permission_name: rolePermissions.permission_name,
          role_id: sql<string | null>`${groupRoles.role_id}`.as("role_id"),
          group_id: sql<string | null>`${groupRoles.group_id}`.as("group_id"),
          depth: sql<number | null>`${member.member_depth}`.as("depth"),
        })
        // The user's groups and every group they are nested in (#1883).
        .from(member)
        .innerJoin(
          groupRoles,
          and(
            eq(groupRoles.tenant_id, tenantId),
            eq(groupRoles.group_id, member.member_group_id),
          ),
        )
        // Assignments written after their group was removed don't count.
        .innerJoin(
          groups,
          and(
            eq(groups.tenant_id, groupRoles.tenant_id),
            eq(groups.id, groupRoles.group_id),
          ),
        )
        .innerJoin(
          roles,
          and(
            eq(roles.tenant_id, groupRoles.tenant_id),
            eq(roles.id, groupRoles.role_id),
          ),
        )
        .innerJoin(
          rolePermissions,
          and(
            eq(rolePermissions.tenant_id, groupRoles.tenant_id),
            eq(rolePermissions.role_id, groupRoles.role_id),
          ),
        )
        .where(
          and(
            inArray(groupRoles.organization_id, scopes),
            audience === undefined
              ? undefined
              : eq(rolePermissions.resource_server_identifier, audience),
          ),
        );
      const direct = db
        .select({
          resource_server_identifier:
            userPermissions.resource_server_identifier,
          permission_name: userPermissions.permission_name,
          role_id: sql<string | null>`NULL`.as("role_id"),
          group_id: sql<string | null>`NULL`.as("group_id"),
          depth: sql<number | null>`NULL`.as("depth"),
        })
        .from(userPermissions)
        .where(
          and(
            eq(userPermissions.tenant_id, tenantId),
            eq(userPermissions.user_id, userId),
            inArray(userPermissions.organization_id, scopes),
            audience === undefined
              ? undefined
              : eq(userPermissions.resource_server_identifier, audience),
          ),
        );
      const rows = await unionAll(viaDirectRoles, viaGroupRoles, direct).all();
      return rows.map((row) => ({
        resource_server_identifier: row.resource_server_identifier,
        permission_name: row.permission_name,
        ...(row.role_id ? { role_id: row.role_id } : {}),
        ...(row.group_id ? { group_id: row.group_id } : {}),
        ...(row.group_id && row.depth !== null
          ? { depth: Number(row.depth) }
          : {}),
      }));
    },
  };
}

export function createGroupRolesAdapter(db: DrizzleDb): GroupRolesAdapter {
  const listGroupsWhere = async (
    where: SQL | undefined,
    params: ListParams,
  ) => {
    const take = keysetTake(params);
    const rows = await db
      .selectDistinct({ group: groups })
      .from(groupRoles)
      .innerJoin(
        groups,
        and(
          eq(groups.tenant_id, groupRoles.tenant_id),
          eq(groups.id, groupRoles.group_id),
        ),
      )
      .innerJoin(
        roles,
        and(
          eq(roles.tenant_id, groupRoles.tenant_id),
          eq(roles.id, groupRoles.role_id),
        ),
      )
      .where(and(where, keysetCondition(params, groupKeyset)))
      .orderBy(...keysetOrderBy(groupKeyset))
      .limit(take + 1)
      .all();
    const page = sliceWithNext(
      rows.map((r) => r.group),
      take,
      "id",
      "id",
    );
    return { groups: page.rows.map(groupFromRow), next: page.next };
  };

  return {
    async assign(tenantId, groupId, roleIds, organizationId) {
      const now = new Date().toISOString();
      const statements = toStatementList(
        chunk([...new Set(roleIds)], INSERT_CHUNK).map((ids) =>
          db
            .insert(groupRoles)
            .values(
              ids.map((role_id) => ({
                tenant_id: tenantId,
                group_id: groupId,
                role_id,
                organization_id: organizationId || "",
                created_at: now,
              })),
            )
            .onConflictDoNothing(),
        ),
      );
      if (statements) await runAtomic(db, statements);
      return true;
    },

    async remove(tenantId, groupId, roleIds, organizationId) {
      const statements = toStatementList(
        chunk([...new Set(roleIds)], DELETE_CHUNK).map((ids) =>
          db
            .delete(groupRoles)
            .where(
              and(
                eq(groupRoles.tenant_id, tenantId),
                eq(groupRoles.group_id, groupId),
                eq(groupRoles.organization_id, organizationId || ""),
                inArray(groupRoles.role_id, ids),
              ),
            ),
        ),
      );
      if (statements) await runAtomic(db, statements);
      return true;
    },

    async listRoles(tenantId, groupId, params = {}, organizationId) {
      const cols = {
        sortColumn: roles.id,
        idColumn: roles.id,
        sortOrder: "asc" as const,
      };
      const take = keysetTake(params);
      const rows = await db
        .selectDistinct({ role: roles })
        .from(groupRoles)
        .innerJoin(
          roles,
          and(
            eq(roles.tenant_id, groupRoles.tenant_id),
            eq(roles.id, groupRoles.role_id),
          ),
        )
        // Assignments outlive a deleted group only if written after its
        // removal; the join keeps them out.
        .innerJoin(
          groups,
          and(
            eq(groups.tenant_id, groupRoles.tenant_id),
            eq(groups.id, groupRoles.group_id),
          ),
        )
        .where(
          and(
            eq(groupRoles.tenant_id, tenantId),
            eq(groupRoles.group_id, groupId),
            scopeCondition(organizationId),
            keysetCondition(params, cols),
          ),
        )
        .orderBy(...keysetOrderBy(cols))
        .limit(take + 1)
        .all();
      const page = sliceWithNext(
        rows.map((r) => r.role),
        take,
        "id",
        "id",
      );
      return { roles: page.rows.map(roleFromRow), next: page.next };
    },

    listGroups(tenantId, roleId, params = {}, organizationId) {
      return listGroupsWhere(
        and(
          eq(groupRoles.tenant_id, tenantId),
          eq(groupRoles.role_id, roleId),
          scopeCondition(organizationId),
        ),
        params,
      );
    },

    listOrganizationGroups(tenantId, organizationId, params = {}) {
      return listGroupsWhere(
        and(
          eq(groupRoles.tenant_id, tenantId),
          eq(groupRoles.organization_id, organizationId),
        ),
        params,
      );
    },
  };
}
