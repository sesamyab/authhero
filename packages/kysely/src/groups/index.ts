import { Kysely, sql } from "kysely";
import { HTTPException } from "hono/http-exception";
import {
  generateGroupId,
  groupFromRow,
  groupScopeError,
  groupMetadataToRow,
  isUniqueViolation,
  likeContains,
  Group,
  GroupInsert,
  GroupMemberChanges,
  GroupWriteCondition,
  GroupWriteLease,
  GroupRolesAdapter,
  GroupsAdapter,
  GroupUpdate,
  ListGroupsParams,
  ListParams,
  EffectivePermission,
  EffectiveRole,
  Role,
  UserGroupsAdapter,
  GroupMembership,
} from "@authhero/adapter-interfaces";
import { Database } from "../db";
import { isKeysetRequest, keysetPaginate } from "../helpers/paginate";
import { insertSelfRow, removeGroup, setGroupParent } from "./tree";

// Rows per multi-row insert / ids per delete. Kept well under MySQL's
// placeholder limit and SQLite's default of 999 variables.
const CHUNK = 100;
// listMembersOfGroups binds the group ids plus five more values, and D1
// allows 100 bound parameters per statement.
const MEMBERSHIP_GROUP_CHUNK = 90;
// Below PlanetScale's 100,000-row result limit.
const MEMBERSHIP_PAGE = 5000;

function chunk<T>(values: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    out.push(values.slice(i, i + size));
  }
  return out;
}

let savepointCounter = 0;

/**
 * The tail of each open transaction's savepoint queue. Every adapter built in
 * one `data.transaction` shares its transaction object, so this orders all of
 * that transaction's group writes.
 */
const savepointQueues = new WeakMap<Kysely<Database>, Promise<void>>();

/**
 * Run `fn` atomically. Outside a transaction it opens one. Inside the
 * caller's (adapters built in `data.transaction`; Kysely cannot nest
 * transactions) it runs behind a savepoint, so a failed write rolls back
 * every earlier statement of `fn` even when the caller catches the error and
 * commits the rest of its transaction.
 *
 * Savepoints of one transaction run one at a time: a caller awaiting two
 * writes concurrently would otherwise interleave them, and rolling back the
 * first savepoint would undo (and release) the second write's as well.
 */
async function inTransaction<T>(
  db: Kysely<Database>,
  fn: (trx: Kysely<Database>) => Promise<T>,
): Promise<T> {
  if (!db.isTransaction) return db.transaction().execute(fn);

  const previous = savepointQueues.get(db) ?? Promise.resolve();
  let finished: () => void = () => {};
  const turn = new Promise<void>((resolve) => {
    finished = resolve;
  });
  savepointQueues.set(
    db,
    previous.then(() => turn),
  );
  await previous;

  const name = sql.raw(`groups_sp_${++savepointCounter}`);
  try {
    await sql`savepoint ${name}`.execute(db);
    try {
      const result = await fn(db);
      await sql`release savepoint ${name}`.execute(db);
      return result;
    } catch (error) {
      await sql`rollback to savepoint ${name}`.execute(db);
      await sql`release savepoint ${name}`.execute(db);
      throw error;
    }
  } finally {
    finished();
  }
}

/**
 * Run a single-statement write. Inside a caller's transaction it takes its
 * turn in the savepoint queue, so a concurrent write that rolls back to its
 * savepoint cannot undo this one; outside, the statement is atomic already.
 */
async function queuedWrite<T>(
  db: Kysely<Database>,
  fn: (trx: Kysely<Database>) => Promise<T>,
): Promise<T> {
  return db.isTransaction ? inTransaction(db, fn) : fn(db);
}

function conflict(): HTTPException {
  return new HTTPException(409, {
    message: "A group with this name or external_id already exists",
  });
}

type RoleRow = Database["roles"];

/**
 * Organization scopes a token reads: tenant-level (`""`) always, plus the
 * token's organization when it has one.
 */
function tokenScopes(organizationId: string | undefined): string[] {
  return organizationId ? ["", organizationId] : [""];
}

/**
 * The groups whose role assignments reach a user, as rows of (`group_id`,
 * `depth`): the user's own groups at depth 0, read from `user_groups` so a
 * group missing its closure self-row (e.g. one written by a worker that
 * predates the closure) still counts, and every group they are nested in,
 * from the closure rows with depth > 0 (#1883).
 */
function memberGroups(
  db: Kysely<Database>,
  tenant_id: string,
  user_id: string,
) {
  return db
    .selectFrom("user_groups as ug")
    .select([
      sql<string>`ug.group_id`.as("group_id"),
      sql<number>`0`.as("depth"),
    ])
    .where("ug.tenant_id", "=", tenant_id)
    .where("ug.user_id", "=", user_id)
    .unionAll(
      db
        .selectFrom("user_groups as ug")
        .innerJoin("group_closure as gc", (join) =>
          join
            .onRef("gc.tenant_id", "=", "ug.tenant_id")
            .onRef("gc.descendant_id", "=", "ug.group_id")
            .on("gc.depth", ">", 0),
        )
        .select([
          sql<string>`gc.ancestor_id`.as("group_id"),
          sql<number>`gc.depth`.as("depth"),
        ])
        .where("ug.tenant_id", "=", tenant_id)
        .where("ug.user_id", "=", user_id),
    )
    .as("mg");
}

function roleFromRow(row: RoleRow): Role {
  const role: Role = { id: row.id, name: row.name };
  if (row.description) role.description = row.description;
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

/**
 * Whether the dialect speaks MySQL: its compiler quotes identifiers with
 * backticks, while SQLite and Postgres use double quotes. Compiling needs no
 * round trip, so this cannot misread a connection error as a dialect.
 */
function compilesForMysql(db: Kysely<Database>): boolean {
  return db.selectFrom("groups").select("id").compile().sql.includes("`");
}

/** The row of a new group; throws a 400 when type and connection disagree. */
function newGroupRow(
  tenant_id: string,
  params: GroupInsert,
): Database["groups"] {
  const scopeError = groupScopeError(params);
  if (scopeError) throw new HTTPException(400, { message: scopeError });
  const now = new Date().toISOString();
  return {
    tenant_id,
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

function groupUpdateValues(updates: GroupUpdate): Partial<Database["groups"]> {
  const values: Partial<Database["groups"]> = {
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

/** Add members inside `trx`, skipping the ones already present. */
/**
 * Update the group row, only while it matches `condition` and the sync holds
 * `lease`, when given.
 */
async function updateGroupRow(
  trx: Kysely<Database>,
  tenant_id: string,
  group_id: string,
  updates: GroupUpdate,
  condition: GroupWriteCondition | undefined,
  lease?: GroupWriteLease,
): Promise<boolean> {
  let query = trx
    .updateTable("groups")
    .set(groupUpdateValues(updates))
    .where("tenant_id", "=", tenant_id)
    .where("id", "=", group_id);
  if (lease) {
    // MySQL locks the provisioning row that the update reads (shared, except
    // under READ COMMITTED) until the transaction ends, so a takeover waits
    // for the member writes below.
    query = query.where(({ exists, selectFrom }) =>
      exists(
        selectFrom("directory_provisionings")
          .select("connection_id")
          .where("tenant_id", "=", tenant_id)
          .where("connection_id", "=", lease.connection_id)
          .where("lease_token", "=", lease.token),
      ),
    );
  }
  if (condition) {
    query = query.where("name", "=", condition.name);
    query =
      condition.external_id === undefined
        ? query.where("external_id", "is", null)
        : query.where("external_id", "=", condition.external_id);
  }
  const result = await query.executeTakeFirst();
  return Number(result.numUpdatedRows) > 0;
}

async function insertMembers(
  trx: Kysely<Database>,
  tenant_id: string,
  group_id: string,
  userIds: string[],
): Promise<void> {
  const now = new Date().toISOString();
  const mysql = compilesForMysql(trx);
  // No pre-read of existing rows: under MySQL REPEATABLE READ a plain read
  // sees the snapshot, which can still show a member another transaction has
  // since removed. Each chunk is one insert that skips rows whose key already
  // exists (checked on the current rows) and keeps their created_at; any
  // other error still fails it.
  for (const ids of chunk([...new Set(userIds)], CHUNK)) {
    const insert = trx.insertInto("user_groups").values(
      ids.map((user_id) => ({
        tenant_id,
        user_id,
        group_id,
        created_at: now,
      })),
    );
    await (
      mysql
        ? insert.onDuplicateKeyUpdate((eb) => ({
            created_at: eb.ref("user_groups.created_at"),
          }))
        : insert.onConflict((oc) => oc.doNothing())
    ).execute();
  }
}

async function deleteMembers(
  trx: Kysely<Database>,
  tenant_id: string,
  group_id: string,
  userIds: string[],
): Promise<void> {
  for (const ids of chunk([...new Set(userIds)], CHUNK)) {
    await trx
      .deleteFrom("user_groups")
      .where("tenant_id", "=", tenant_id)
      .where("group_id", "=", group_id)
      .where("user_id", "in", ids)
      .execute();
  }
}

/**
 * Lock order: every multi-table write of one group touches the `groups` row
 * before its `user_groups` and `group_roles` rows (create, updateWithMembers
 * and remove), so on MySQL two writes of the same group queue on the group
 * row instead of deadlocking on each other's membership rows.
 */
export function createGroupsAdapter(db: Kysely<Database>): GroupsAdapter {
  return {
    async create(tenant_id: string, params: GroupInsert): Promise<Group> {
      const row = newGroupRow(tenant_id, params);
      // The group and its closure self-row (#1883 phase 2) in one write.
      await withConflict(() =>
        inTransaction(db, async (trx) => {
          await trx.insertInto("groups").values(row).execute();
          await insertSelfRow(trx, tenant_id, row.id);
        }),
      );
      return groupFromRow(row);
    },

    // The group row goes first (see the lock order on createGroupsAdapter);
    // a conflict on it fails the transaction before any member is written.
    async createWithMembers(
      tenant_id: string,
      params: GroupInsert,
      userIds: string[],
    ): Promise<Group> {
      const row = newGroupRow(tenant_id, params);
      await withConflict(() =>
        inTransaction(db, async (trx) => {
          await trx.insertInto("groups").values(row).execute();
          await insertSelfRow(trx, tenant_id, row.id);
          await insertMembers(trx, tenant_id, row.id, userIds);
        }),
      );
      return groupFromRow(row);
    },

    async updateWithMembers(
      tenant_id: string,
      group_id: string,
      updates: GroupUpdate,
      members: GroupMemberChanges,
      condition?: GroupWriteCondition,
      lease?: GroupWriteLease,
    ): Promise<boolean> {
      return withConflict(() =>
        inTransaction(db, async (trx) => {
          // The update comes first: it locks the group row (MySQL) until the
          // transaction ends, so a concurrent delete or rename cannot slip in
          // before the member writes, and a missing or changed group writes
          // nothing.
          if (
            !(await updateGroupRow(
              trx,
              tenant_id,
              group_id,
              updates,
              condition,
              lease,
            ))
          ) {
            return false;
          }
          await deleteMembers(trx, tenant_id, group_id, members.remove ?? []);
          await insertMembers(trx, tenant_id, group_id, members.add ?? []);
          return true;
        }),
      );
    },

    async get(tenant_id: string, group_id: string): Promise<Group | null> {
      const row = await db
        .selectFrom("groups")
        .selectAll()
        .where("tenant_id", "=", tenant_id)
        .where("id", "=", group_id)
        .executeTakeFirst();
      return row ? groupFromRow(row) : null;
    },

    async list(tenant_id: string, params: ListGroupsParams = {}) {
      let query = db.selectFrom("groups").where("tenant_id", "=", tenant_id);
      if (params.connection_id !== undefined) {
        query = query.where("connection_id", "=", params.connection_id);
      }
      if (params.name !== undefined) {
        query = query.where("name", "=", params.name);
      }
      if (params.external_id !== undefined) {
        query = query.where("external_id", "=", params.external_id);
      }
      if (params.type !== undefined) {
        query = query.where("type", "=", params.type);
      }
      if (params.search) {
        const search = params.search;
        if (compilesForMysql(db)) {
          // A literal substring: `%` and `_` in the search are escaped.
          const pattern = likeContains(search);
          query = query.where((eb) =>
            eb.or([
              sql<boolean>`lower(name) like ${pattern} escape '!'`,
              sql<boolean>`lower(external_id) like ${pattern} escape '!'`,
            ]),
          );
        } else {
          // SQLite and D1: instr(), not LIKE. D1 rejects LIKE patterns longer
          // than 50 bytes, and instr() has no wildcards to escape. Both sides
          // go through SQLite's lower(), which folds ASCII letters only, so a
          // non-ASCII value always matches itself.
          query = query.where((eb) =>
            eb.or([
              sql<boolean>`instr(lower(name), lower(${search})) > 0`,
              sql<boolean>`instr(lower(external_id), lower(${search})) > 0`,
            ]),
          );
        }
      }

      if (isKeysetRequest(params)) {
        const { rows, next } = await keysetPaginate(query.selectAll(), params, {
          sortColumn: "id",
          idColumn: "id",
          sortOrder: "asc",
        });
        return {
          groups: rows.map(groupFromRow),
          start: 0,
          limit: params.take ?? 50,
          length: rows.length,
          next,
        };
      }

      const perPage = params.per_page || 50;
      const pageIndex = params.page || 0;
      const rows = await query
        .selectAll()
        .orderBy("name", "asc")
        .orderBy("id", "asc")
        .limit(perPage)
        .offset(pageIndex * perPage)
        .execute();
      const result = {
        groups: rows.map(groupFromRow),
        start: pageIndex * perPage,
        limit: perPage,
        length: rows.length,
      };
      if (!params.include_totals) return result;
      const total = await query
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .executeTakeFirst();
      return { ...result, total: Number(total?.count ?? 0) };
    },

    async update(
      tenant_id: string,
      group_id: string,
      updates: GroupUpdate,
      condition?: GroupWriteCondition,
    ): Promise<boolean> {
      return withConflict(() =>
        queuedWrite(db, (trx) =>
          updateGroupRow(trx, tenant_id, group_id, updates, condition),
        ),
      );
    },

    remove(tenant_id: string, group_id: string, options = {}) {
      return removeGroup(
        inTransaction,
        db,
        tenant_id,
        group_id,
        options.recursive === true,
      );
    },

    setParent(tenant_id, group_id, parent_id, options) {
      return withConflict(() =>
        setGroupParent(
          inTransaction,
          db,
          tenant_id,
          group_id,
          parent_id,
          options,
          options?.updates ? groupUpdateValues(options.updates) : {},
        ),
      );
    },

    async listChildren(tenant_id, group_id, params = {}) {
      const { rows, next } = await keysetPaginate(
        db
          .selectFrom("groups")
          .selectAll()
          .where("tenant_id", "=", tenant_id)
          .where("parent_id", "=", group_id),
        { ...params, take: params.take ?? 50 },
        { sortColumn: "id", idColumn: "id", sortOrder: "asc" },
      );
      return { groups: rows.map(groupFromRow), next };
    },
  };
}

export function createUserGroupsAdapter(
  db: Kysely<Database>,
): UserGroupsAdapter {
  return {
    async assign(tenant_id: string, group_id: string, userIds: string[]) {
      await inTransaction(db, (trx) =>
        insertMembers(trx, tenant_id, group_id, userIds),
      );
      return true;
    },

    async remove(tenant_id: string, group_id: string, userIds: string[]) {
      await inTransaction(db, (trx) =>
        deleteMembers(trx, tenant_id, group_id, userIds),
      );
      return true;
    },

    async listMembers(tenant_id: string, group_id: string, params = {}) {
      const query = db
        .selectFrom("user_groups")
        .where("tenant_id", "=", tenant_id)
        .where("group_id", "=", group_id);

      if (isKeysetRequest(params)) {
        const { rows, next } = await keysetPaginate(query.selectAll(), params, {
          sortColumn: "user_id",
          idColumn: "user_id",
          sortOrder: "asc",
        });
        return {
          members: rows,
          start: 0,
          limit: params.take ?? 50,
          length: rows.length,
          next,
        };
      }

      const perPage = params.per_page || 50;
      const pageIndex = params.page || 0;
      const rows = await query
        .selectAll()
        .orderBy("user_id", "asc")
        .limit(perPage)
        .offset(pageIndex * perPage)
        .execute();
      const total = await query
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .executeTakeFirst();
      return {
        members: rows,
        start: pageIndex * perPage,
        limit: perPage,
        length: rows.length,
        total: Number(total?.count ?? 0),
      };
    },

    async listMembersOfGroups(tenant_id: string, groupIds: string[]) {
      const unique = [...new Set(groupIds)];
      const memberships: GroupMembership[] = [];
      for (let i = 0; i < unique.length; i += MEMBERSHIP_GROUP_CHUNK) {
        const query = db
          .selectFrom("user_groups")
          .select(["group_id", "user_id"])
          .where("tenant_id", "=", tenant_id)
          .where("group_id", "in", unique.slice(i, i + MEMBERSHIP_GROUP_CHUNK))
          .orderBy("group_id", "asc")
          .orderBy("user_id", "asc")
          .limit(MEMBERSHIP_PAGE);
        let last: GroupMembership | undefined;
        for (;;) {
          const after = last;
          const rows: GroupMembership[] = await (
            after
              ? query.where((eb) =>
                  eb.or([
                    eb("group_id", ">", after.group_id),
                    eb.and([
                      eb("group_id", "=", after.group_id),
                      eb("user_id", ">", after.user_id),
                    ]),
                  ]),
                )
              : query
          ).execute();
          for (const row of rows) memberships.push(row);
          if (rows.length < MEMBERSHIP_PAGE) break;
          last = rows[rows.length - 1];
        }
      }
      return memberships;
    },

    async listGroups(tenant_id: string, user_id: string, params = {}) {
      const query = db
        .selectFrom("user_groups as ug")
        .innerJoin("groups as g", (join) =>
          join
            .onRef("g.tenant_id", "=", "ug.tenant_id")
            .onRef("g.id", "=", "ug.group_id"),
        )
        .where("ug.tenant_id", "=", tenant_id)
        .where("ug.user_id", "=", user_id);
      const columns = [
        "g.tenant_id",
        "g.id",
        "g.type",
        "g.connection_id",
        "g.external_id",
        "g.name",
        "g.description",
        "g.metadata",
        "g.parent_id",
        "g.created_at",
        "g.updated_at",
        "ug.created_at as membership_created_at",
      ] as const;
      const toGroup = (
        row: Database["groups"] & { membership_created_at: string },
      ) => ({
        ...groupFromRow(row),
        membership_created_at: row.membership_created_at,
      });

      if (isKeysetRequest(params)) {
        const { rows, next } = await keysetPaginate(
          query.select(columns),
          params,
          { sortColumn: "g.id", idColumn: "g.id", sortOrder: "asc" },
        );
        return {
          groups: rows.map(toGroup),
          start: 0,
          limit: params.take ?? 50,
          length: rows.length,
          next,
        };
      }

      const perPage = params.per_page || 50;
      const pageIndex = params.page || 0;
      const rows = await query
        .select(columns)
        .orderBy("g.id", "asc")
        .limit(perPage)
        .offset(pageIndex * perPage)
        .execute();
      const total = await query
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .executeTakeFirst();
      return {
        groups: rows.map(toGroup),
        start: pageIndex * perPage,
        limit: perPage,
        length: rows.length,
        total: Number(total?.count ?? 0),
      };
    },

    // One statement (#1883): direct user_roles plus the group_roles of the
    // user's groups and the groups they are nested in, all under the token's
    // scopes. The roles join drops
    // assignments to deleted roles.
    async listEffectiveRoles(
      tenant_id: string,
      user_id: string,
      organizationId?: string,
    ): Promise<EffectiveRole[]> {
      const scopes = tokenScopes(organizationId);
      const rows = await db
        .selectFrom("user_roles as ur")
        .innerJoin("roles as r", (join) =>
          join
            .onRef("r.tenant_id", "=", "ur.tenant_id")
            .onRef("r.id", "=", "ur.role_id"),
        )
        .select([
          "ur.role_id as role_id",
          "r.name as name",
          "ur.organization_id as organization_id",
          sql<string | null>`NULL`.as("group_id"),
          sql<number | null>`NULL`.as("depth"),
        ])
        .where("ur.tenant_id", "=", tenant_id)
        .where("ur.user_id", "=", user_id)
        .where("ur.organization_id", "in", scopes)
        .unionAll(
          db
            // The user's groups and every group they are nested in (#1883).
            .selectFrom(memberGroups(db, tenant_id, user_id))
            .innerJoin("group_roles as gr", (join) =>
              join
                .on("gr.tenant_id", "=", tenant_id)
                .onRef("gr.group_id", "=", "mg.group_id"),
            )
            // Assignments written after their group was removed don't count.
            .innerJoin("groups as g", (join) =>
              join
                .onRef("g.tenant_id", "=", "gr.tenant_id")
                .onRef("g.id", "=", "gr.group_id"),
            )
            .innerJoin("roles as r", (join) =>
              join
                .onRef("r.tenant_id", "=", "gr.tenant_id")
                .onRef("r.id", "=", "gr.role_id"),
            )
            .select([
              "gr.role_id as role_id",
              "r.name as name",
              "gr.organization_id as organization_id",
              sql<string | null>`gr.group_id`.as("group_id"),
              sql<number | null>`mg.depth`.as("depth"),
            ])
            .where("gr.organization_id", "in", scopes),
        )
        .execute();
      return rows.map((row) => ({
        role_id: row.role_id,
        name: row.name,
        organization_id: row.organization_id ?? "",
        ...(row.group_id ? { group_id: row.group_id } : {}),
        ...(row.group_id && row.depth !== null
          ? { depth: Number(row.depth) }
          : {}),
      }));
    },

    // One statement (#1883): permissions of direct roles, of group roles and
    // direct user_permissions, all under the token's scopes and audience.
    async listEffectivePermissions(
      tenant_id: string,
      user_id: string,
      { audience, organizationId },
    ): Promise<EffectivePermission[]> {
      const scopes = tokenScopes(organizationId);
      const rows = await db
        .selectFrom("user_roles as ur")
        .innerJoin("roles as r", (join) =>
          join
            .onRef("r.tenant_id", "=", "ur.tenant_id")
            .onRef("r.id", "=", "ur.role_id"),
        )
        .innerJoin("role_permissions as rp", (join) =>
          join
            .onRef("rp.tenant_id", "=", "ur.tenant_id")
            .onRef("rp.role_id", "=", "ur.role_id"),
        )
        .select([
          "rp.resource_server_identifier as resource_server_identifier",
          "rp.permission_name as permission_name",
          sql<string | null>`ur.role_id`.as("role_id"),
          sql<string | null>`NULL`.as("group_id"),
          sql<number | null>`NULL`.as("depth"),
        ])
        .where("ur.tenant_id", "=", tenant_id)
        .where("ur.user_id", "=", user_id)
        .where("ur.organization_id", "in", scopes)
        .$if(audience !== undefined, (qb) =>
          qb.where("rp.resource_server_identifier", "=", audience ?? ""),
        )
        .unionAll(
          db
            // The user's groups and every group they are nested in (#1883).
            .selectFrom(memberGroups(db, tenant_id, user_id))
            .innerJoin("group_roles as gr", (join) =>
              join
                .on("gr.tenant_id", "=", tenant_id)
                .onRef("gr.group_id", "=", "mg.group_id"),
            )
            // Assignments written after their group was removed don't count.
            .innerJoin("groups as g", (join) =>
              join
                .onRef("g.tenant_id", "=", "gr.tenant_id")
                .onRef("g.id", "=", "gr.group_id"),
            )
            .innerJoin("roles as r", (join) =>
              join
                .onRef("r.tenant_id", "=", "gr.tenant_id")
                .onRef("r.id", "=", "gr.role_id"),
            )
            .innerJoin("role_permissions as rp", (join) =>
              join
                .onRef("rp.tenant_id", "=", "gr.tenant_id")
                .onRef("rp.role_id", "=", "gr.role_id"),
            )
            .select([
              "rp.resource_server_identifier as resource_server_identifier",
              "rp.permission_name as permission_name",
              sql<string | null>`gr.role_id`.as("role_id"),
              sql<string | null>`gr.group_id`.as("group_id"),
              sql<number | null>`mg.depth`.as("depth"),
            ])
            .where("gr.organization_id", "in", scopes)
            .$if(audience !== undefined, (qb) =>
              qb.where("rp.resource_server_identifier", "=", audience ?? ""),
            ),
        )
        .unionAll(
          db
            .selectFrom("user_permissions as up")
            .select([
              "up.resource_server_identifier as resource_server_identifier",
              "up.permission_name as permission_name",
              sql<string | null>`NULL`.as("role_id"),
              sql<string | null>`NULL`.as("group_id"),
              sql<number | null>`NULL`.as("depth"),
            ])
            .where("up.tenant_id", "=", tenant_id)
            .where("up.user_id", "=", user_id)
            .where("up.organization_id", "in", scopes)
            .$if(audience !== undefined, (qb) =>
              qb.where("up.resource_server_identifier", "=", audience ?? ""),
            ),
        )
        .execute();
      // MySQL compares the audience with the table's case-insensitive
      // collation, so rows stored under another spelling of the identifier
      // match too. Keep only exact matches, as the per-role path does.
      return rows
        .filter(
          (row) =>
            audience === undefined ||
            row.resource_server_identifier === audience,
        )
        .map((row) => ({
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

export function createGroupRolesAdapter(
  db: Kysely<Database>,
): GroupRolesAdapter {
  const groupColumns = [
    "g.tenant_id",
    "g.id",
    "g.type",
    "g.connection_id",
    "g.external_id",
    "g.name",
    "g.description",
    "g.metadata",
    "g.parent_id",
    "g.created_at",
    "g.updated_at",
  ] as const;

  async function listGroupsWhere(
    tenant_id: string,
    filter: { role_id?: string; organization_id?: string },
    params: ListParams,
  ) {
    let query = db
      .selectFrom("group_roles as gr")
      .innerJoin("groups as g", (join) =>
        join
          .onRef("g.tenant_id", "=", "gr.tenant_id")
          .onRef("g.id", "=", "gr.group_id"),
      )
      .innerJoin("roles as r", (join) =>
        join
          .onRef("r.tenant_id", "=", "gr.tenant_id")
          .onRef("r.id", "=", "gr.role_id"),
      )
      .where("gr.tenant_id", "=", tenant_id);
    if (filter.role_id !== undefined) {
      query = query.where("gr.role_id", "=", filter.role_id);
    }
    if (filter.organization_id !== undefined) {
      query = query.where("gr.organization_id", "=", filter.organization_id);
    }
    const { rows, next } = await keysetPaginate(
      query.select(groupColumns).distinct(),
      { ...params, take: params.take ?? 50 },
      { sortColumn: "g.id", idColumn: "g.id", sortOrder: "asc" },
    );
    return { groups: rows.map(groupFromRow), next };
  }

  return {
    async assign(tenant_id, group_id, roleIds, organizationId) {
      const organization_id = organizationId || "";
      const now = new Date().toISOString();
      await inTransaction(db, async (trx) => {
        // One insert per chunk that skips existing rows; see insertMembers.
        const mysql = compilesForMysql(trx);
        for (const ids of chunk([...new Set(roleIds)], CHUNK)) {
          const insert = trx.insertInto("group_roles").values(
            ids.map((role_id) => ({
              tenant_id,
              group_id,
              role_id,
              organization_id,
              created_at: now,
            })),
          );
          await (
            mysql
              ? insert.onDuplicateKeyUpdate((eb) => ({
                  created_at: eb.ref("group_roles.created_at"),
                }))
              : insert.onConflict((oc) => oc.doNothing())
          ).execute();
        }
      });
      return true;
    },

    async remove(tenant_id, group_id, roleIds, organizationId) {
      await inTransaction(db, async (trx) => {
        for (const ids of chunk([...new Set(roleIds)], CHUNK)) {
          await trx
            .deleteFrom("group_roles")
            .where("tenant_id", "=", tenant_id)
            .where("group_id", "=", group_id)
            .where("organization_id", "=", organizationId || "")
            .where("role_id", "in", ids)
            .execute();
        }
      });
      return true;
    },

    async listRoles(tenant_id, group_id, params = {}, organizationId) {
      let query = db
        .selectFrom("group_roles as gr")
        .innerJoin("roles as r", (join) =>
          join
            .onRef("r.tenant_id", "=", "gr.tenant_id")
            .onRef("r.id", "=", "gr.role_id"),
        )
        // Assignments outlive a deleted group only if written after its
        // removal; the join keeps them out.
        .innerJoin("groups as g", (join) =>
          join
            .onRef("g.tenant_id", "=", "gr.tenant_id")
            .onRef("g.id", "=", "gr.group_id"),
        )
        .where("gr.tenant_id", "=", tenant_id)
        .where("gr.group_id", "=", group_id);
      if (organizationId !== undefined) {
        query = query.where("gr.organization_id", "=", organizationId);
      }
      const { rows, next } = await keysetPaginate(
        query
          .select([
            "r.tenant_id",
            "r.id",
            "r.name",
            "r.description",
            "r.is_system",
            "r.metadata",
            "r.created_at",
            "r.updated_at",
          ])
          .distinct(),
        { ...params, take: params.take ?? 50 },
        { sortColumn: "r.id", idColumn: "r.id", sortOrder: "asc" },
      );
      return { roles: rows.map(roleFromRow), next };
    },

    listGroups(tenant_id, role_id, params = {}, organizationId) {
      return listGroupsWhere(
        tenant_id,
        { role_id, organization_id: organizationId },
        params,
      );
    },

    listOrganizationGroups(tenant_id, organization_id, params = {}) {
      return listGroupsWhere(tenant_id, { organization_id }, params);
    },
  };
}
