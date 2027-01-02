import { getTableColumns } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";

/**
 * D1 rejects a statement with more bound parameters than this ("too many SQL
 * variables"). better-sqlite3 allows far more, so only the guard in the test
 * server catches a statement that is too large before it reaches D1.
 */
export const MAX_BOUND_PARAMETERS = 100;

/**
 * Ids per `IN (…)` list. Leaves ten parameters for the rest of the statement
 * (tenant id, other conditions, assigned values).
 */
export const ID_LIST_CHUNK = MAX_BOUND_PARAMETERS - 10;

/**
 * Rows that fit in one multi-row INSERT into `table`. Drizzle binds at most
 * one parameter per column and row, so this stays correct when a column is
 * added.
 */
export function rowsPerInsert(table: SQLiteTable): number {
  const columns = Object.keys(getTableColumns(table)).length;
  return Math.max(1, Math.floor(MAX_BOUND_PARAMETERS / columns));
}

export function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}
