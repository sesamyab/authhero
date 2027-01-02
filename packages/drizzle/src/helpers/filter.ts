import {
  eq,
  ne,
  gt,
  gte,
  lt,
  lte,
  like,
  notLike,
  and,
  or,
  isNull,
  isNotNull,
  is,
  getTableColumns,
  Column,
  SQL,
  sql,
} from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { SQLiteTable } from "drizzle-orm/sqlite-core";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";

// A filter target backed by a nullable LEFT-JOINed column that the public
// shape presents with a numeric default (e.g. `login_count` -> 0 when the
// user has no user_activity row). Comparisons wrap the column in COALESCE so
// rows without a joined row still match, and bind the operand as a number: a
// COALESCE expression has no column affinity in SQLite, so a string operand
// would compare as text and never match.
export type CoalescedNumericColumn = {
  coalesce: AnySQLiteColumn;
  defaultValue: number;
};

export function isCoalescedNumericColumn(
  value: unknown,
): value is CoalescedNumericColumn {
  return (
    typeof value === "object" &&
    value !== null &&
    "coalesce" in value &&
    "defaultValue" in value
  );
}

export function coalescedExpr(mapping: CoalescedNumericColumn): SQL {
  return sql`coalesce(${mapping.coalesce}, ${mapping.defaultValue})`;
}

// Re-exported so existing `../helpers/filter` imports keep working; the
// implementation is shared with the kysely adapter via adapter-interfaces,
// so both adapters get the same tenant-boundary protection: without it a
// clause like `q=tenant_id:other` would emit SQL against arbitrary columns.
export { sanitizeLuceneQuery } from "@authhero/adapter-interfaces";
import {
  isEmailSearchTerm,
  isQuotedLuceneToken,
  isUnsupportedLuceneToken,
  MATCH_NOTHING_TOKEN,
  splitLuceneOrGroups,
  unescapeLuceneValue,
  unquoteLuceneValue,
} from "@authhero/adapter-interfaces";

/**
 * Apply a Lucene-style filter query string to a Drizzle query.
 * Returns an array of SQL conditions that should be applied with `and()`.
 *
 * Supports:
 * - field:value exact match
 * - field:>value, field:>=value, field:<value, field:<=value comparisons
 * - -field:value negation
 * - _exists_:field / -_exists_:field null checks
 * - field:value OR field:value disjunctions
 * - Unqualified search terms (search across specified columns with LIKE)
 * - Quoted values: field:"value with spaces"
 * - likeFields: fields matched with substring LIKE instead of exact equality
 *   (e.g. free-text log descriptions), mirroring the kysely adapter.
 *
 * `table` can also be a plain field→column map. Use that when the query joins
 * several tables (e.g. users + user_activity) so each public field resolves to
 * a column of the right table.
 */
export function buildLuceneFilter(
  table: SQLiteTable | Record<string, unknown>,
  query: string,
  searchableColumns: string[],
  likeFields: string[] = [],
): SQL | undefined {
  // Normalize to a plain field→value record so the lookups below stay typed;
  // `is()` + `getTableColumns()` avoid reaching into the table via `any`.
  const columns: Record<string, unknown> = is(table, SQLiteTable)
    ? getTableColumns(table)
    : table;
  const likeSet = new Set(likeFields);
  const toNumericOperand = (value: string): string | number => {
    const num = Number(value);
    return Number.isFinite(num) ? num : value;
  };

  // One clause as a condition, or null for a token that adds none. Used for
  // every OR group alike, so a clause means the same with and without `OR`.
  const toCondition = (token: string): SQL | null => {
    // `AND` is the implicit conjunction in Lucene (operators are uppercase),
    // so a literal `AND` between clauses is a no-op marker. Read as a bare
    // value it would be a `LIKE '%AND%'` search that silently matches nothing.
    if (token === "AND") return null;
    if (token === MATCH_NOTHING_TOKEN) return sql`1 = 0`;
    if (isUnsupportedLuceneToken(token)) {
      throw new HTTPException(400, {
        message:
          "Invalid q: parentheses and negating a bare term are not supported",
      });
    }

    // A quoted phrase is one bare value, whatever it contains.
    const filter = isQuotedLuceneToken(token)
      ? token
      : token.replace(/^([^:]+)=/g, "$1:");

    let isNegation = filter.startsWith("-");
    let key: string | null = null;
    let value = "";
    let isExistsQuery = false;
    let operator: string | undefined;

    if (filter.startsWith("-_exists_:")) {
      key = filter.substring(10);
      isExistsQuery = true;
      isNegation = true;
    } else if (filter.startsWith("_exists_:")) {
      key = filter.substring(9);
      isExistsQuery = true;
      isNegation = false;
    } else if (!isQuotedLuceneToken(filter) && filter.includes(":")) {
      const raw = isNegation ? filter.substring(1) : filter;
      const idx = raw.indexOf(":");
      key = raw.substring(0, idx);
      value = raw.substring(idx + 1);
      isExistsQuery = false;

      if (value.startsWith(">=")) {
        operator = ">=";
        value = value.substring(2);
      } else if (value.startsWith(">")) {
        operator = ">";
        value = value.substring(1);
      } else if (value.startsWith("<=")) {
        operator = "<=";
        value = value.substring(2);
      } else if (value.startsWith("<")) {
        operator = "<";
        value = value.substring(1);
      } else {
        operator = "=";
      }

      if (value.startsWith('"') && value.endsWith('"') && value.length > 1) {
        value = value.slice(1, -1);
      }

      // Reverse client-side Lucene escaping (e.g. `\-` -> `-`) so the operand
      // matches the stored value rather than a backslash-prefixed literal,
      // matching the kysely adapter.
      value = unescapeLuceneValue(value);
    } else {
      key = null;
      value = unquoteLuceneValue(filter);
      isExistsQuery = false;
    }

    if (key) {
      const mapped = columns[key];
      // `_exists_` still checks the raw column — "no activity row" is the
      // meaningful NULL there, and COALESCE would make it never-null.
      const isCoalesced = isCoalescedNumericColumn(mapped);
      const col = isCoalesced
        ? mapped.coalesce
        : is(mapped, Column)
          ? mapped
          : undefined;
      const operand = isCoalesced ? toNumericOperand(value) : value;
      if (!col) {
        // Use raw SQL for unknown columns
        if (isExistsQuery) {
          return isNegation
            ? sql`${sql.identifier(key)} IS NULL`
            : sql`${sql.identifier(key)} IS NOT NULL`;
        } else {
          return sql`${sql.identifier(key)} ${sql.raw(isNegation ? "!=" : (operator ?? "="))} ${value}`;
        }
      }

      // Interpolating a Column into `sql` renders its qualified name, so both
      // arms produce the same SQL a bare-column operator call would.
      const lhs: SQL = isCoalesced ? coalescedExpr(mapped) : sql`${col}`;

      if (isExistsQuery) {
        return isNegation ? isNull(col) : isNotNull(col);
      } else if (likeSet.has(key) && operator === "=") {
        // Substring match for free-text fields (e.g. log descriptions),
        // where exact-match is rarely useful.
        return isNegation
          ? notLike(col, `%${value}%`)
          : like(col, `%${value}%`);
      } else if (isNegation) {
        switch (operator) {
          case ">":
            return lte(lhs, operand);
          case ">=":
            return lt(lhs, operand);
          case "<":
            return gte(lhs, operand);
          case "<=":
            return gt(lhs, operand);
          default:
            return ne(lhs, operand);
        }
      } else {
        switch (operator) {
          case ">":
            return gt(lhs, operand);
          case ">=":
            return gte(lhs, operand);
          case "<":
            return lt(lhs, operand);
          case "<=":
            return lte(lhs, operand);
          default:
            return eq(lhs, operand);
        }
      }
    } else if (value) {
      // A bare token that is a full email address can only match the email
      // column, so resolve it with an indexed equality lookup instead of a
      // leading-wildcard LIKE across every searchable column. Emails are
      // stored lowercased, so the term is lowercased too — SQLite's `=` is
      // case-sensitive, unlike its `LIKE`.
      const emailColumn = searchableColumns.includes("email")
        ? columns.email
        : undefined;
      if (isEmailSearchTerm(value) && is(emailColumn, Column)) {
        return eq(emailColumn, value.toLowerCase());
      }

      // Generic search across searchable columns
      const columnsToSearch = value.includes("|")
        ? [...searchableColumns, "user_id"]
        : searchableColumns;

      const searchConditions = columnsToSearch
        .map((colName) => {
          const col = columns[colName];
          if (!is(col, Column)) return null;
          return colName === "user_id"
            ? eq(col, value)
            : like(col, `%${value}%`);
        })
        .filter((condition): condition is SQL => condition !== null);

      if (searchConditions.length > 0) {
        return or(...searchConditions)!;
      }
    }
    return null;
  };

  // Tokenize (quote-aware) and split on the OR operator. The split runs on
  // tokens rather than on the raw string so a quoted value containing ` OR `
  // stays one literal instead of breaking out into extra clauses.
  const groups = splitLuceneOrGroups(query)
    .map((tokens) =>
      and(
        ...tokens
          .map(toCondition)
          .filter((condition): condition is SQL => condition !== null),
      ),
    )
    .filter((condition): condition is SQL => condition !== undefined);

  return or(...groups);
}
