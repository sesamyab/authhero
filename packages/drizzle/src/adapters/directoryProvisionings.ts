import {
  SQL,
  and,
  asc,
  eq,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import {
  directoryProvisioningFromRow,
  directorySyncStateFromRow,
  isUniqueViolation,
  synchronizedGroupFromRow,
  type DirectoryProvisioningsAdapter,
  type SynchronizedGroup,
} from "@authhero/adapter-interfaces";
import {
  directoryProvisionings,
  directorySynchronizedGroups,
} from "../schema/sqlite";
import {
  keysetCondition,
  keysetOrderBy,
  keysetTake,
  sliceWithNext,
} from "../helpers/paginate";
import { runAtomicWrites, type AtomicWrite } from "./atomic";
import type { DrizzleDb } from "./types";

// Rows per insert / ids per delete. D1 allows at most 100 bound parameters
// per statement.
const INSERT_CHUNK = 16;
const DELETE_CHUNK = 90;

function chunk<T>(values: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    out.push(values.slice(i, i + size));
  }
  return out;
}

/** The last entry wins when an id is repeated. */
function uniqueById(groups: SynchronizedGroup[]): SynchronizedGroup[] {
  return [...new Map(groups.map((group) => [group.id, group])).values()];
}

/** A sync is queued or paused, or an automatic one is due. */
function isDue(now: string): SQL | undefined {
  return or(
    sql`${directoryProvisionings.synchronization_id} IS NOT NULL`,
    and(
      eq(directoryProvisionings.synchronize_automatically, true),
      lte(directoryProvisionings.next_synchronization_at, now),
    ),
  );
}

/** Nobody holds the lease. */
function isFree(now: string): SQL | undefined {
  return or(
    isNull(directoryProvisionings.lease_expires_at),
    lte(directoryProvisionings.lease_expires_at, now),
  );
}

/**
 * Case-insensitive prefix match. Not `LIKE`: D1 limits a pattern to 50 bytes.
 */
function startsWith(
  column:
    | typeof directorySynchronizedGroups.name
    | typeof directorySynchronizedGroups.email,
  prefix: string,
): SQL {
  return sql`substr(lower(${column}), 1, ${[...prefix].length}) = lower(${prefix})`;
}

export function createDirectoryProvisioningsAdapter(
  db: DrizzleDb,
): DirectoryProvisioningsAdapter {
  const byConnection = (tenant_id: string, connection_id: string) =>
    and(
      eq(directoryProvisionings.tenant_id, tenant_id),
      eq(directoryProvisionings.connection_id, connection_id),
    );
  const groupsOf = (tenant_id: string, connection_id: string) =>
    and(
      eq(directorySynchronizedGroups.tenant_id, tenant_id),
      eq(directorySynchronizedGroups.connection_id, connection_id),
    );

  const deleteGroups = (
    tenant_id: string,
    connection_id: string,
    ids: string[],
  ): AtomicWrite[] =>
    chunk(ids, DELETE_CHUNK).map((part) =>
      db
        .delete(directorySynchronizedGroups)
        .where(
          and(
            groupsOf(tenant_id, connection_id),
            inArray(directorySynchronizedGroups.group_id, part),
          ),
        ),
    );
  const insertGroups = (
    tenant_id: string,
    connection_id: string,
    groups: SynchronizedGroup[],
  ): AtomicWrite[] =>
    chunk(groups, INSERT_CHUNK).map((part) =>
      db.insert(directorySynchronizedGroups).values(
        part.map((group) => ({
          tenant_id,
          connection_id,
          group_id: group.id,
          name: group.name ?? null,
          email: group.email ?? null,
          direct_members_count: group.direct_members_count ?? null,
        })),
      ),
    );
  const runAll = async (writes: AtomicWrite[]): Promise<void> => {
    const [first, ...rest] = writes;
    if (first) await runAtomicWrites(db, [first, ...rest]);
  };

  return {
    async create(tenant_id, input) {
      const now = new Date().toISOString();
      const row: typeof directoryProvisionings.$inferSelect = {
        tenant_id,
        connection_id: input.connection_id,
        strategy: input.strategy,
        mapping: JSON.stringify(input.mapping),
        synchronize_automatically: input.synchronize_automatically,
        synchronize_groups: input.synchronize_groups,
        settings: null,
        created_at: now,
        updated_at: now,
        last_synchronization_at: null,
        last_synchronization_status: null,
        last_synchronization_error: null,
        last_synchronization_result: null,
        next_synchronization_at: input.next_synchronization_at ?? null,
        synchronization_id: null,
        sync_state: null,
        lease_token: null,
        lease_expires_at: null,
      };
      try {
        await db.insert(directoryProvisionings).values(row);
      } catch (err) {
        if (isUniqueViolation(err)) return null;
        throw err;
      }
      return directoryProvisioningFromRow(row);
    },

    async get(tenant_id, connection_id) {
      const row = await db
        .select()
        .from(directoryProvisionings)
        .where(byConnection(tenant_id, connection_id))
        .get();
      return row ? directoryProvisioningFromRow(row) : null;
    },

    async list(tenant_id, params = {}) {
      const cols = {
        sortColumn: directoryProvisionings.connection_id,
        idColumn: directoryProvisionings.connection_id,
        sortOrder: "asc" as const,
      };
      const take = keysetTake(params);
      const rows = await db
        .select()
        .from(directoryProvisionings)
        .where(
          and(
            eq(directoryProvisionings.tenant_id, tenant_id),
            keysetCondition(params, cols),
          ),
        )
        .orderBy(...keysetOrderBy(cols))
        .limit(take + 1);
      const page = sliceWithNext(rows, take, "connection_id", "connection_id");
      return {
        directory_provisionings: page.rows.map(directoryProvisioningFromRow),
        next: page.next,
      };
    },

    async update(tenant_id, connection_id, updates) {
      const set: Partial<typeof directoryProvisionings.$inferInsert> = {
        updated_at: new Date().toISOString(),
      };
      if (updates.mapping !== undefined)
        set.mapping = JSON.stringify(updates.mapping);
      if (updates.synchronize_automatically !== undefined)
        set.synchronize_automatically = updates.synchronize_automatically;
      if (updates.synchronize_groups !== undefined)
        set.synchronize_groups = updates.synchronize_groups;
      if (updates.next_synchronization_at !== undefined)
        set.next_synchronization_at = updates.next_synchronization_at;

      const updated = await db
        .update(directoryProvisionings)
        .set(set)
        .where(byConnection(tenant_id, connection_id))
        .returning({ id: directoryProvisionings.connection_id });
      return updated.length > 0;
    },

    async remove(tenant_id, connection_id) {
      const results = await runAtomicWrites(db, [
        {
          rows: db
            .delete(directoryProvisionings)
            .where(byConnection(tenant_id, connection_id))
            .returning({ id: directoryProvisionings.connection_id }),
        },
        db
          .delete(directorySynchronizedGroups)
          .where(groupsOf(tenant_id, connection_id)),
      ]);
      const deleted = results[0];
      return Array.isArray(deleted) && deleted.length > 0;
    },

    async listGroups(tenant_id, connection_id, params = {}) {
      const cols = {
        sortColumn: directorySynchronizedGroups.group_id,
        idColumn: directorySynchronizedGroups.group_id,
        sortOrder: "asc" as const,
      };
      const take = keysetTake(params);
      const rows = await db
        .select()
        .from(directorySynchronizedGroups)
        .where(
          and(
            groupsOf(tenant_id, connection_id),
            params.name_prefix !== undefined
              ? startsWith(directorySynchronizedGroups.name, params.name_prefix)
              : undefined,
            params.email_prefix !== undefined
              ? startsWith(
                  directorySynchronizedGroups.email,
                  params.email_prefix,
                )
              : undefined,
            keysetCondition(params, cols),
          ),
        )
        .orderBy(...keysetOrderBy(cols))
        .limit(take + 1);
      const page = sliceWithNext(rows, take, "group_id", "group_id");
      return {
        groups: page.rows.map(synchronizedGroupFromRow),
        next: page.next,
      };
    },

    async replaceGroups(tenant_id, connection_id, groups) {
      await runAll([
        db
          .delete(directorySynchronizedGroups)
          .where(groupsOf(tenant_id, connection_id)),
        ...insertGroups(tenant_id, connection_id, uniqueById(groups)),
      ]);
    },

    async addGroups(tenant_id, connection_id, groups) {
      const unique = uniqueById(groups);
      await runAll([
        ...deleteGroups(
          tenant_id,
          connection_id,
          unique.map((group) => group.id),
        ),
        ...insertGroups(tenant_id, connection_id, unique),
      ]);
    },

    async removeGroups(tenant_id, connection_id, group_ids) {
      await runAll(deleteGroups(tenant_id, connection_id, group_ids));
    },

    async requestSync(tenant_id, connection_id, request) {
      const updated = await db
        .update(directoryProvisionings)
        .set({
          synchronization_id: request.synchronization_id,
          sync_state: JSON.stringify(request.state),
          lease_token: null,
          // Expired, so it can be claimed at once, and it tells how long the
          // sync has waited.
          lease_expires_at: request.now,
        })
        .where(
          and(
            byConnection(tenant_id, connection_id),
            or(
              and(
                isNull(directoryProvisionings.synchronization_id),
                // A run that has claimed the row but not begun yet.
                isFree(request.now),
              ),
              lt(directoryProvisionings.lease_expires_at, request.stale_before),
            ),
          ),
        )
        .returning({ id: directoryProvisionings.connection_id });
      return updated.length > 0;
    },

    async listDue({ now, limit, tenant_id }) {
      return db
        .select({
          tenant_id: directoryProvisionings.tenant_id,
          connection_id: directoryProvisionings.connection_id,
        })
        .from(directoryProvisionings)
        .where(
          and(
            isDue(now),
            isFree(now),
            tenant_id !== undefined
              ? eq(directoryProvisionings.tenant_id, tenant_id)
              : undefined,
          ),
        )
        .orderBy(
          asc(
            sql`coalesce(${directoryProvisionings.lease_expires_at}, ${directoryProvisionings.next_synchronization_at})`,
          ),
        )
        .limit(limit);
    },

    async claim(tenant_id, connection_id, { token, now, expires_at }) {
      const [row] = await db
        .update(directoryProvisionings)
        .set({ lease_token: token, lease_expires_at: expires_at })
        .where(
          and(byConnection(tenant_id, connection_id), isDue(now), isFree(now)),
        )
        .returning();
      if (!row) return null;
      const state = directorySyncStateFromRow(row.sync_state);
      return {
        provisioning: directoryProvisioningFromRow(row),
        ...(state ? { state } : {}),
      };
    },

    async checkpoint(tenant_id, connection_id, token, progress) {
      const updated = await db
        .update(directoryProvisionings)
        .set({
          synchronization_id: progress.synchronization_id,
          sync_state: JSON.stringify(progress.state),
          lease_expires_at: progress.expires_at,
        })
        .where(
          and(
            byConnection(tenant_id, connection_id),
            eq(directoryProvisionings.lease_token, token),
          ),
        )
        .returning({ id: directoryProvisionings.connection_id });
      return updated.length > 0;
    },

    async finish(tenant_id, connection_id, token, result) {
      const updated = await db
        .update(directoryProvisionings)
        .set({
          last_synchronization_at: result.finished_at,
          last_synchronization_status: result.status,
          last_synchronization_error: result.error ?? null,
          next_synchronization_at: result.next_synchronization_at,
          synchronization_id: null,
          sync_state: null,
          lease_token: null,
          lease_expires_at: null,
        })
        .where(
          and(
            byConnection(tenant_id, connection_id),
            eq(directoryProvisionings.lease_token, token),
          ),
        )
        .returning({ id: directoryProvisionings.connection_id });
      return updated.length > 0;
    },
  };
}
