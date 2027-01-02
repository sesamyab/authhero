import {
  ListParams,
  Log,
  LogCategory,
  logTypeCategories,
} from "@authhero/adapter-interfaces";
import { fieldConditions, FieldFilter, parseLogQuery } from "../log-filter";
import { AnalyticsEngineLogsAdapterConfig } from "./types";
import {
  executeAnalyticsEngineQuery,
  escapeSQLString,
  escapeSQLIdentifier,
} from "./query";
import { formatLogFromStorage } from "./logs";

interface ListLogsResponse {
  logs: Log[];
  start: number;
  limit: number;
  length: number;
}

/**
 * Map filter keys to Analytics Engine blob field names
 * Note: date is stored in double2 (timestamp), not a blob
 */
function mapFilterKeyToBlob(key: string): string | null {
  const mapping: Record<string, string> = {
    log_id: "blob1",
    tenant_id: "blob2",
    type: "blob3",
    description: "blob4",
    ip: "blob5",
    user_agent: "blob6",
    user_id: "blob7",
    user_name: "blob8",
    connection: "blob9",
    connection_id: "blob10",
    client_id: "blob11",
    client_name: "blob12",
    audience: "blob13",
    scope: "blob14",
    strategy: "blob15",
    strategy_type: "blob16",
    hostname: "blob17",
  };

  return Object.hasOwn(mapping, key) ? (mapping[key] ?? null) : null;
}

/** The log types `success:true` and `success:false` stand for, as SQL. */
function outcomeTypes(value: string): string | undefined {
  const category: LogCategory | undefined =
    value === "true" ? "success" : value === "false" ? "failure" : undefined;
  if (!category) return undefined;

  return Object.entries(logTypeCategories)
    .filter(([, typeCategory]) => typeCategory === category)
    .map(([type]) => escapeSQLString(type))
    .join(", ");
}

/**
 * Build WHERE clause conditions from filters
 */
function buildWhereConditions(filters: Map<string, FieldFilter>): string[] {
  const conditions: string[] = [];

  for (const [key, { values, excluded }] of filters) {
    if (key === "success") {
      // Repeated values are alternatives, as for any other field.
      const matching = values.flatMap((value) => {
        const types = outcomeTypes(value);
        return types ? [`blob3 IN (${types})`] : [];
      });
      if (matching.length > 0) {
        conditions.push(`(${matching.join(" OR ")})`);
      }
      for (const value of excluded) {
        const types = outcomeTypes(value);
        if (types) conditions.push(`blob3 NOT IN (${types})`);
      }
      continue;
    }

    const blobField = mapFilterKeyToBlob(key);
    if (!blobField) continue;

    conditions.push(
      ...fieldConditions(blobField, values, excluded, escapeSQLString),
    );
    // An absent field is stored as "". The database adapters store NULL, which
    // a negated filter does not match, so leave these out too.
    if (excluded.length > 0) conditions.push(`${blobField} != ''`);
  }

  return conditions;
}

/**
 * Build WHERE conditions for bare free-text terms. Each term matches user_id
 * (blob7, exact), or ip (blob5) / description (blob4) as a substring. Searching
 * description matters because a user's email can appear there before login
 * completes — i.e. before any user_id exists to match against.
 */
function buildTermConditions(terms: string[]): string[] {
  return terms
    .filter((term) => term !== "")
    .map((term) => {
      const exact = escapeSQLString(term);
      const like = escapeSQLString(`%${term}%`);
      return `(blob7 = ${exact} OR blob5 LIKE ${like} OR blob4 LIKE ${like})`;
    });
}

/**
 * Map sort field to Analytics Engine field name
 */
function mapSortFieldToColumn(field: string): string {
  // For date sorting, use the timestamp double field for efficiency
  if (field === "date") {
    return "double2";
  }

  const blobField = mapFilterKeyToBlob(field);
  if (blobField) {
    return blobField;
  }

  // Default to timestamp if unknown field
  return "timestamp";
}

export function listLogs(config: AnalyticsEngineLogsAdapterConfig) {
  return async (
    tenantId: string,
    params: ListParams = {},
  ): Promise<ListLogsResponse> => {
    const {
      page = 0,
      per_page = 50,
      include_totals = false,
      sort,
      q,
      from_date,
      to_date,
    } = params;

    const dataset = config.dataset || "authhero_logs";

    // Build WHERE clause
    // Use index1 for efficient tenant filtering
    const whereConditions: string[] = [`index1 = ${escapeSQLString(tenantId)}`];

    if (q) {
      const { fields, terms } = parseLogQuery(q);
      whereConditions.push(...buildWhereConditions(fields));
      whereConditions.push(...buildTermConditions(terms));
    }

    // Date range filter (Unix seconds → epoch ms stored in double2)
    if (typeof from_date === "number" && Number.isFinite(from_date)) {
      whereConditions.push(`double2 >= ${Math.floor(from_date) * 1000}`);
    }
    if (typeof to_date === "number" && Number.isFinite(to_date)) {
      whereConditions.push(`double2 <= ${Math.floor(to_date) * 1000}`);
    }

    const whereClause = whereConditions.join(" AND ");

    // Build ORDER BY clause
    // Default to timestamp descending (most recent first)
    let orderByClause = "ORDER BY timestamp DESC";
    if (sort && sort.sort_by) {
      const sortColumn = mapSortFieldToColumn(sort.sort_by);
      const sortOrder = sort.sort_order === "asc" ? "ASC" : "DESC";
      orderByClause = `ORDER BY ${sortColumn} ${sortOrder}`;
    }

    // Build LIMIT and OFFSET
    const offset = page * per_page;
    const limitClause = `LIMIT ${per_page} OFFSET ${offset}`;

    // Execute main query
    const query = `
      SELECT *
      FROM ${escapeSQLIdentifier(dataset)}
      WHERE ${whereClause}
      ${orderByClause}
      ${limitClause}
    `;

    const rows = await executeAnalyticsEngineQuery(config, query);
    const logs = rows.map(formatLogFromStorage);

    if (!include_totals) {
      return {
        logs,
        start: 0,
        limit: 0,
        length: 0,
      };
    }

    // Get total count. This is deliberately `count()` (stored rows), not
    // `SUM(_sample_interval)`: it sizes pagination over the rows the list
    // query can actually return, which under sampling is the stored rows only.
    const countQuery = `
      SELECT count() as count
      FROM ${escapeSQLIdentifier(dataset)}
      WHERE ${whereClause}
    `;

    try {
      const countRows = await executeAnalyticsEngineQuery(config, countQuery);
      const count = countRows[0]?.count || 0;

      return {
        logs,
        start: offset,
        limit: per_page,
        length: Number(count),
      };
    } catch {
      // If count query fails, return without totals
      return {
        logs,
        start: offset,
        limit: per_page,
        length: logs.length,
      };
    }
  };
}
