import { Kysely, SelectQueryBuilder } from "kysely";
import { ListParams } from "@authhero/adapter-interfaces";
import { Database } from "../db";

/**
 * Orders an offset list by the caller's `sort`, with `idColumn` as tiebreaker
 * so page boundaries are stable.
 *
 * `columns` maps the public field names that can be sorted on to their columns.
 * Any other `sort_by` is ignored rather than passed on to SQL: the value comes
 * from the request, and an unknown column would fail the query. Without a
 * usable sort the rows come in `idColumn` order.
 */
export function applyListSort<DB, TB extends keyof DB, O>(
  db: Kysely<Database>,
  qb: SelectQueryBuilder<DB, TB, O>,
  sort: ListParams["sort"],
  columns: Record<string, string>,
  idColumn: string = "id",
): SelectQueryBuilder<DB, TB, O> {
  const { ref } = db.dynamic;
  const column =
    sort && Object.hasOwn(columns, sort.sort_by)
      ? columns[sort.sort_by]
      : undefined;
  if (!column) return qb.orderBy(ref(idColumn), "asc");

  const ordered = qb.orderBy(
    ref(column),
    sort?.sort_order === "desc" ? "desc" : "asc",
  );
  return column === idColumn ? ordered : ordered.orderBy(ref(idColumn), "asc");
}
