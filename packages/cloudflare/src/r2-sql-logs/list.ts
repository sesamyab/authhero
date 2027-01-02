import { ListParams } from "@authhero/adapter-interfaces";
import { Log } from "@authhero/adapter-interfaces";
import { R2SQLLogsAdapterConfig } from "./types";
import {
  executeR2SQLQuery,
  escapeSQLString,
  escapeSQLIdentifier,
} from "./query";
import { formatLogFromStorage } from "./logs";
import { fieldConditions, FieldFilter, parseLogQuery } from "../log-filter";

interface ListLogsResponse {
  logs: Log[];
  start: number;
  limit: number;
  length: number;
}

/**
 * Build WHERE clause conditions from filters
 */
function buildWhereConditions(filters: Map<string, FieldFilter>): string[] {
  // A key is `\w+` only, and is quoted as an identifier as well.
  return [...filters].flatMap(([key, { values, excluded }]) =>
    fieldConditions(
      escapeSQLIdentifier(key),
      values,
      excluded,
      escapeSQLString,
    ),
  );
}

export function listLogs(config: R2SQLLogsAdapterConfig) {
  return async (
    tenantId: string,
    params: ListParams = {},
  ): Promise<ListLogsResponse> => {
    // Query R2 SQL
    const { page = 0, per_page = 50, include_totals = false, sort, q } = params;

    const namespace = config.namespace || "default";
    const tableName = config.tableName || "logs";

    // Build WHERE clause
    const whereConditions: string[] = [
      `tenant_id = ${escapeSQLString(tenantId)}`,
    ];

    if (q) {
      // Bare terms are not searched on this store.
      whereConditions.push(...buildWhereConditions(parseLogQuery(q).fields));
    }

    const whereClause = whereConditions.join(" AND ");

    // Build ORDER BY clause
    let orderByClause = "ORDER BY date DESC";
    if (sort && sort.sort_by) {
      const sanitizedSortBy = sort.sort_by.replace(/[^a-zA-Z0-9_]/g, "");
      const sortOrder = sort.sort_order === "asc" ? "ASC" : "DESC";
      orderByClause = `ORDER BY ${escapeSQLIdentifier(sanitizedSortBy)} ${sortOrder}`;
    }

    // Build LIMIT and OFFSET
    const offset = page * per_page;
    const limitClause = `LIMIT ${per_page} OFFSET ${offset}`;

    // Execute main query
    const query = `
      SELECT * FROM ${escapeSQLIdentifier(namespace)}.${escapeSQLIdentifier(tableName)}
      WHERE ${whereClause}
      ${orderByClause}
      ${limitClause}
    `;

    const rows = await executeR2SQLQuery(config, query);
    const logs = rows.map(formatLogFromStorage);

    if (!include_totals) {
      return {
        logs,
        start: 0,
        limit: 0,
        length: 0,
      };
    }

    // Get total count
    const countQuery = `
      SELECT COUNT(*) as count FROM ${escapeSQLIdentifier(namespace)}.${escapeSQLIdentifier(tableName)}
      WHERE ${whereClause}
    `;

    const countRows = await executeR2SQLQuery(config, countQuery);
    const count = countRows[0]?.count || 0;

    return {
      logs,
      start: offset,
      limit: per_page,
      length: Number(count),
    };
  };
}
