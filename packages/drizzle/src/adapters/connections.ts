import { eq, and, count as countFn, asc, desc, isNull } from "drizzle-orm";
import { customAlphabet } from "nanoid";
import { HTTPException } from "hono/http-exception";
import type {
  Connection,
  ConnectionWriteCondition,
  ListParams,
} from "@authhero/adapter-interfaces";
import { writeWithNextRevision } from "@authhero/adapter-interfaces";
import { connections } from "../schema/sqlite";
import { removeNullProperties, parseJsonIfString } from "../helpers/transform";
import { buildLuceneFilter } from "../helpers/filter";
import {
  isKeysetRequest,
  keysetCondition,
  keysetOrderBy,
  keysetTake,
  sliceWithNext,
} from "../helpers/paginate";
import type { DrizzleDb } from "./types";

function generateConnectionId(): string {
  const generate = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 17);
  return `con_${generate()}`;
}

function sqlToConnection(row: any): Connection {
  const {
    tenant_id: _,
    is_system,
    options,
    metadata,
    self_service,
    show_as_button,
    is_domain_connection,
    ...rest
  } = row;
  return removeNullProperties({
    ...rest,
    show_as_button: intToBool(show_as_button),
    is_domain_connection: intToBool(is_domain_connection),
    options: parseJsonIfString(options, {}),
    metadata: parseJsonIfString(metadata),
    self_service: parseJsonIfString(self_service),
    is_system: is_system ? true : undefined,
  });
}

/** Integer column (0/1/NULL) → boolean; NULL stays unset. */
function intToBool(value: unknown): boolean | undefined {
  if (value === null || value === undefined) return undefined;
  return Boolean(value);
}

/** Boolean → integer column; `undefined` leaves the column untouched/NULL. */
function boolToInt(value: boolean | undefined): number | undefined {
  if (value === undefined) return undefined;
  return value ? 1 : 0;
}

/** `null` clears the column; an object is stored as JSON. */
function selfServiceToSql(
  value: Connection["self_service"],
): string | null | undefined {
  if (value === undefined) return undefined;
  return value === null ? null : JSON.stringify(value);
}

export function createConnectionsAdapter(db: DrizzleDb) {
  return {
    async create(tenant_id: string, params: any): Promise<Connection> {
      const now = new Date().toISOString();
      const connection = {
        id: params.id || generateConnectionId(),
        ...params,
        tenant_id,
        options: JSON.stringify(params.options || {}),
        metadata: params.metadata ? JSON.stringify(params.metadata) : undefined,
        self_service: selfServiceToSql(params.self_service),
        is_system: params.is_system ? 1 : 0,
        show_as_button: boolToInt(params.show_as_button),
        is_domain_connection: boolToInt(params.is_domain_connection),
        created_at: now,
        updated_at: now,
      };

      try {
        await db.insert(connections).values(connection);
      } catch (error: any) {
        if (
          error?.message?.includes("UNIQUE constraint failed") ||
          error?.message?.includes("duplicate key")
        ) {
          throw new HTTPException(409, {
            message: `Connection already exists`,
          });
        }
        throw error;
      }

      return sqlToConnection(connection);
    },

    async get(
      tenant_id: string,
      connection_id: string,
    ): Promise<Connection | null> {
      const result = await db
        .select()
        .from(connections)
        .where(
          and(
            eq(connections.tenant_id, tenant_id),
            eq(connections.id, connection_id),
          ),
        )
        .get();

      if (!result) return null;
      return sqlToConnection(result);
    },

    async update(
      tenant_id: string,
      connection_id: string,
      params: Partial<Connection>,
      condition?: ConnectionWriteCondition,
    ): Promise<boolean> {
      const updateData: any = {};

      if (params.name !== undefined) updateData.name = params.name;
      if (params.strategy !== undefined) updateData.strategy = params.strategy;
      if (params.options !== undefined)
        updateData.options = JSON.stringify(params.options);
      if (params.metadata !== undefined)
        updateData.metadata = JSON.stringify(params.metadata);
      if (params.self_service !== undefined)
        updateData.self_service = selfServiceToSql(params.self_service);
      if (params.display_name !== undefined)
        updateData.display_name = params.display_name;
      if (params.response_type !== undefined)
        updateData.response_type = params.response_type;
      if (params.response_mode !== undefined)
        updateData.response_mode = params.response_mode;
      if (params.scope !== undefined) updateData.scope = params.scope;
      if (params.override !== undefined) updateData.override = params.override;
      if (params.enforce !== undefined) updateData.enforce = params.enforce;
      if (params.show_as_button !== undefined)
        updateData.show_as_button = boolToInt(params.show_as_button);
      if (params.is_domain_connection !== undefined)
        updateData.is_domain_connection = boolToInt(
          params.is_domain_connection,
        );

      const row = and(
        eq(connections.tenant_id, tenant_id),
        eq(connections.id, connection_id),
      );
      // `updated_at` is the connection's revision: every write changes it.
      return writeWithNextRevision({
        condition,
        read: async () =>
          (
            await db
              .select({ updated_at: connections.updated_at })
              .from(connections)
              .where(row)
              .limit(1)
          )[0],
        write: async (previous, next) => {
          const updated = await db
            .update(connections)
            .set({ ...updateData, updated_at: next })
            .where(
              and(
                row,
                previous === null
                  ? isNull(connections.updated_at)
                  : eq(connections.updated_at, previous),
              ),
            )
            .returning({ id: connections.id });
          return updated.length > 0;
        },
      });
    },

    async list(tenant_id: string, params?: ListParams) {
      const {
        page = 0,
        per_page = 50,
        include_totals = false,
        sort,
        q,
      } = params || {};

      let filter = eq(connections.tenant_id, tenant_id);

      if (q) {
        const lucene = buildLuceneFilter(connections, q, ["name"]);
        if (lucene) filter = and(filter, lucene)!;
      }

      // Keyset (checkpoint) pagination: from/take. Fixed created_at desc order
      // with an id tiebreaker; no total, matching Auth0's checkpoint responses.
      if (isKeysetRequest(params)) {
        const cols = {
          sortColumn: connections.created_at,
          idColumn: connections.id,
          sortOrder: "desc" as const,
        };
        const keyset = keysetCondition(params, cols);
        const take = keysetTake(params);
        const rows = await db
          .select()
          .from(connections)
          .where(keyset ? and(filter, keyset) : filter)
          .orderBy(...keysetOrderBy(cols))
          .limit(take + 1);
        const { rows: pageRows, next } = sliceWithNext(
          rows,
          take,
          "created_at",
          "id",
        );
        const pageConnections = pageRows.map(sqlToConnection);
        return {
          connections: pageConnections,
          start: 0,
          limit: take,
          length: pageConnections.length,
          next,
        };
      }

      let query = db.select().from(connections).where(filter).$dynamic();

      if (sort?.sort_by) {
        const col = (connections as any)[sort.sort_by];
        if (col) {
          query = query.orderBy(
            sort.sort_order === "desc" ? desc(col) : asc(col),
          );
        }
      }

      const results = await query.offset(page * per_page).limit(per_page);
      const mapped = results.map(sqlToConnection);

      if (!include_totals) {
        return { connections: mapped };
      }

      const [countResult] = await db
        .select({ count: countFn() })
        .from(connections)
        .where(filter);

      return {
        connections: mapped,
        start: page * per_page,
        limit: per_page,
        length: Number(countResult?.count ?? 0),
      };
    },

    async remove(tenant_id: string, connection_id: string): Promise<boolean> {
      const results = await db
        .delete(connections)
        .where(
          and(
            eq(connections.tenant_id, tenant_id),
            eq(connections.id, connection_id),
          ),
        )
        .returning();

      return results.length > 0;
    },
  };
}
