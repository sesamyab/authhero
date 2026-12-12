import { Kysely, sql } from "kysely";
import {
  DirectoryProvisioningsAdapter,
  SynchronizedGroup,
  directoryProvisioningFromRow,
  directorySyncStateFromRow,
  isUniqueViolation,
  synchronizedGroupFromRow,
} from "@authhero/adapter-interfaces";
import { Database, databaseOptions } from "../db";
import { keysetPaginate } from "../helpers/paginate";
import { inTransactionWhereSupported } from "../helpers/transaction-where-supported";

// Rows per insert / ids per delete, under D1's 100 bound parameters.
const INSERT_CHUNK = 16;
const DELETE_CHUNK = 90;

/** A sync is queued or paused, or an automatic one is due. */
function isDue(now: string) {
  return sql<boolean>`(synchronization_id IS NOT NULL OR (synchronize_automatically = 1 AND next_synchronization_at <= ${now}))`;
}

/** Nobody holds the lease. */
function isFree(now: string) {
  return sql<boolean>`(lease_expires_at IS NULL OR lease_expires_at <= ${now})`;
}

/**
 * Case-insensitive prefix match. Not `LIKE`: D1 limits a pattern to 50 bytes.
 */
function startsWith(column: "name" | "email", prefix: string) {
  return sql<boolean>`substr(lower(${sql.ref(column)}), 1, ${[...prefix].length}) = lower(${prefix})`;
}

async function deleteGroups(
  db: Kysely<Database>,
  tenant_id: string,
  connection_id: string,
  ids: string[],
): Promise<void> {
  for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
    await db
      .deleteFrom("directory_synchronized_groups")
      .where("tenant_id", "=", tenant_id)
      .where("connection_id", "=", connection_id)
      .where("group_id", "in", ids.slice(i, i + DELETE_CHUNK))
      .execute();
  }
}

async function insertGroups(
  db: Kysely<Database>,
  tenant_id: string,
  connection_id: string,
  groups: SynchronizedGroup[],
): Promise<void> {
  for (let i = 0; i < groups.length; i += INSERT_CHUNK) {
    await db
      .insertInto("directory_synchronized_groups")
      .values(
        groups.slice(i, i + INSERT_CHUNK).map((group) => ({
          tenant_id,
          connection_id,
          group_id: group.id,
          name: group.name ?? null,
          email: group.email ?? null,
          direct_members_count: group.direct_members_count ?? null,
        })),
      )
      .execute();
  }
}

/** The last entry wins when an id is repeated. */
function uniqueById(groups: SynchronizedGroup[]): SynchronizedGroup[] {
  return [...new Map(groups.map((group) => [group.id, group])).values()];
}

export function createDirectoryProvisioningsAdapter(
  db: Kysely<Database>,
  options: databaseOptions = { useTransactions: true },
): DirectoryProvisioningsAdapter {
  return {
    async create(tenant_id, input) {
      const now = new Date().toISOString();
      const row = {
        tenant_id,
        connection_id: input.connection_id,
        strategy: input.strategy,
        mapping: JSON.stringify(input.mapping),
        synchronize_automatically: input.synchronize_automatically ? 1 : 0,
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
        await db.insertInto("directory_provisionings").values(row).execute();
      } catch (err) {
        if (isUniqueViolation(err)) return null;
        throw err;
      }
      return directoryProvisioningFromRow(row);
    },

    async get(tenant_id, connection_id) {
      const row = await db
        .selectFrom("directory_provisionings")
        .where("tenant_id", "=", tenant_id)
        .where("connection_id", "=", connection_id)
        .selectAll()
        .executeTakeFirst();
      return row ? directoryProvisioningFromRow(row) : null;
    },

    async list(tenant_id, params = {}) {
      const { rows, next } = await keysetPaginate(
        db
          .selectFrom("directory_provisionings")
          .where("tenant_id", "=", tenant_id)
          .selectAll(),
        params,
        {
          sortColumn: "connection_id",
          idColumn: "connection_id",
          sortOrder: "asc",
        },
      );
      return {
        directory_provisionings: rows.map(directoryProvisioningFromRow),
        next,
      };
    },

    async update(tenant_id, connection_id, updates) {
      const result = await db
        .updateTable("directory_provisionings")
        .set({
          updated_at: new Date().toISOString(),
          ...(updates.mapping !== undefined
            ? { mapping: JSON.stringify(updates.mapping) }
            : {}),
          ...(updates.synchronize_automatically !== undefined
            ? {
                synchronize_automatically: updates.synchronize_automatically
                  ? 1
                  : 0,
              }
            : {}),
          ...(updates.synchronize_groups !== undefined
            ? { synchronize_groups: updates.synchronize_groups }
            : {}),
          ...(updates.next_synchronization_at !== undefined
            ? { next_synchronization_at: updates.next_synchronization_at }
            : {}),
        })
        .where("tenant_id", "=", tenant_id)
        .where("connection_id", "=", connection_id)
        .executeTakeFirst();
      return Number(result.numUpdatedRows) > 0;
    },

    async remove(tenant_id, connection_id) {
      return inTransactionWhereSupported(db, options, async (trx) => {
        await trx
          .deleteFrom("directory_synchronized_groups")
          .where("tenant_id", "=", tenant_id)
          .where("connection_id", "=", connection_id)
          .execute();
        const result = await trx
          .deleteFrom("directory_provisionings")
          .where("tenant_id", "=", tenant_id)
          .where("connection_id", "=", connection_id)
          .executeTakeFirst();
        return Number(result.numDeletedRows) > 0;
      });
    },

    async listGroups(tenant_id, connection_id, params = {}) {
      let query = db
        .selectFrom("directory_synchronized_groups")
        .where("tenant_id", "=", tenant_id)
        .where("connection_id", "=", connection_id);
      if (params.name_prefix !== undefined) {
        query = query.where(startsWith("name", params.name_prefix));
      }
      if (params.email_prefix !== undefined) {
        query = query.where(startsWith("email", params.email_prefix));
      }
      const { rows, next } = await keysetPaginate(query.selectAll(), params, {
        sortColumn: "group_id",
        idColumn: "group_id",
        sortOrder: "asc",
      });
      return { groups: rows.map(synchronizedGroupFromRow), next };
    },

    async replaceGroups(tenant_id, connection_id, groups) {
      await inTransactionWhereSupported(db, options, async (trx) => {
        await trx
          .deleteFrom("directory_synchronized_groups")
          .where("tenant_id", "=", tenant_id)
          .where("connection_id", "=", connection_id)
          .execute();
        await insertGroups(trx, tenant_id, connection_id, uniqueById(groups));
      });
    },

    async addGroups(tenant_id, connection_id, groups) {
      const unique = uniqueById(groups);
      await inTransactionWhereSupported(db, options, async (trx) => {
        await deleteGroups(
          trx,
          tenant_id,
          connection_id,
          unique.map((group) => group.id),
        );
        await insertGroups(trx, tenant_id, connection_id, unique);
      });
    },

    async removeGroups(tenant_id, connection_id, group_ids) {
      await deleteGroups(db, tenant_id, connection_id, group_ids);
    },

    async requestSync(tenant_id, connection_id, request) {
      const result = await db
        .updateTable("directory_provisionings")
        .set({
          synchronization_id: request.synchronization_id,
          sync_state: JSON.stringify(request.state),
          lease_token: null,
          // Expired, so it can be claimed at once, and it tells how long the
          // sync has waited.
          lease_expires_at: request.now,
        })
        .where("tenant_id", "=", tenant_id)
        .where("connection_id", "=", connection_id)
        .where((eb) =>
          eb.or([
            eb.and([
              eb("synchronization_id", "is", null),
              // A run that has claimed the row but not begun yet.
              isFree(request.now),
            ]),
            eb("lease_expires_at", "<", request.stale_before),
          ]),
        )
        .executeTakeFirst();
      return Number(result.numUpdatedRows) > 0;
    },

    async listDue({ now, limit, tenant_id }) {
      let query = db
        .selectFrom("directory_provisionings")
        .where(isDue(now))
        .where(isFree(now));
      if (tenant_id !== undefined) {
        query = query.where("tenant_id", "=", tenant_id);
      }
      return query
        .select(["tenant_id", "connection_id"])
        .orderBy(sql`coalesce(lease_expires_at, next_synchronization_at)`)
        .limit(limit)
        .execute();
    },

    async claim(tenant_id, connection_id, { token, now, expires_at }) {
      const result = await db
        .updateTable("directory_provisionings")
        .set({ lease_token: token, lease_expires_at: expires_at })
        .where("tenant_id", "=", tenant_id)
        .where("connection_id", "=", connection_id)
        .where(isDue(now))
        .where(isFree(now))
        .executeTakeFirst();
      if (Number(result.numUpdatedRows) === 0) return null;

      const row = await db
        .selectFrom("directory_provisionings")
        .where("tenant_id", "=", tenant_id)
        .where("connection_id", "=", connection_id)
        .where("lease_token", "=", token)
        .selectAll()
        .executeTakeFirst();
      if (!row) return null;
      const state = directorySyncStateFromRow(row.sync_state);
      return {
        provisioning: directoryProvisioningFromRow(row),
        ...(state ? { state } : {}),
      };
    },

    async checkpoint(tenant_id, connection_id, token, progress) {
      const result = await db
        .updateTable("directory_provisionings")
        .set({
          synchronization_id: progress.synchronization_id,
          sync_state: JSON.stringify(progress.state),
          lease_expires_at: progress.expires_at,
        })
        .where("tenant_id", "=", tenant_id)
        .where("connection_id", "=", connection_id)
        .where("lease_token", "=", token)
        .executeTakeFirst();
      return Number(result.numUpdatedRows) > 0;
    },

    async finish(tenant_id, connection_id, token, result) {
      const updated = await db
        .updateTable("directory_provisionings")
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
        .where("tenant_id", "=", tenant_id)
        .where("connection_id", "=", connection_id)
        .where("lease_token", "=", token)
        .executeTakeFirst();
      return Number(updated.numUpdatedRows) > 0;
    },
  };
}
