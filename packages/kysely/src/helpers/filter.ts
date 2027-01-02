import {
  Expression,
  ExpressionBuilder,
  Kysely,
  SelectQueryBuilder,
  SqlBool,
  sql,
} from "kysely";
import { HTTPException } from "hono/http-exception";
import { Database } from "../db";
import { sameText } from "./same-text";

// A field backed by a nullable LEFT-JOINed column that the public shape
// presents with a numeric default (e.g. `login_count` -> 0 when the user has
// no user_activity row). Comparisons wrap the column in COALESCE so rows
// without a joined row still match, and bind the operand as a number: a
// COALESCE expression has no column affinity in SQLite, so a string operand
// would compare as text and never match.
export type CoalescedNumericField = {
  column: string;
  defaultValue: number;
};

export type FieldMapping = string | CoalescedNumericField;

export function coalescedRef(field: CoalescedNumericField) {
  return sql`coalesce(${sql.ref(field.column)}, ${sql.lit(field.defaultValue)})`;
}

// Re-exported so existing `../helpers/filter` imports keep working; the
// implementation is shared with the drizzle adapter via adapter-interfaces.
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

// Generic over the query builder's DB type (not just `Database`) because
// left-joined builders carry a widened DB type with nullable joined columns.
export function luceneFilter<DB, TB extends keyof DB, O>(
  db: Kysely<Database>,
  qb: SelectQueryBuilder<DB, TB, O>,
  query: string,
  searchableColumns: string[],
  likeFields: string[] = [],
  // Maps a public field name to a qualified column ref (e.g.
  // `login_count` -> `user_activity.login_count`). Needed when the query
  // joins tables that share column names, where an unqualified ref would be
  // ambiguous. Fields not in the map are used as-is. A CoalescedNumericField
  // value additionally makes comparisons NULL-aware (see its doc above).
  fieldMap: Record<string, FieldMapping> = {},
  // Fields that identify a row. An equality clause on one of them matches the
  // same text only, see `sameText`.
  identifierFields: string[] = [],
) {
  const identifierSet = new Set(identifierFields);
  const likeSet = new Set(likeFields);
  const { ref } = db.dynamic;
  const toColumn = (field: string): string => {
    const mapped = fieldMap[field];
    if (mapped === undefined) return field;
    return typeof mapped === "string" ? mapped : mapped.column;
  };
  // Left-hand side for comparison clauses; unlike toColumn this wraps
  // coalesced fields in their COALESCE expression. Dynamic references go
  // through `db.dynamic.ref` so runtime-resolved column names stay typed.
  const toLhs = (field: string) => {
    const mapped = fieldMap[field];
    if (mapped === undefined || typeof mapped === "string") {
      return ref(mapped ?? field);
    }
    return coalescedRef(mapped);
  };
  const toOperand = (field: string, value: string): string | number => {
    const mapped = fieldMap[field];
    if (mapped === undefined || typeof mapped === "string") return value;
    const num = Number(value);
    return Number.isFinite(num) ? num : value;
  };
  const isIdentifier = (field: string, value: string) =>
    value !== "" && identifierSet.has(field);
  const sameAs = (field: string, value: string) =>
    sameText(sql.ref(toColumn(field)), value);
  // `field = value`, for an identifier without what its collation adds.
  const equals = (
    eb: ExpressionBuilder<DB, TB>,
    field: string,
    value: string,
    operand: string | number = value,
  ) => {
    const condition = eb(toLhs(field), "=", operand);
    return isIdentifier(field, value)
      ? eb.and([condition, sameAs(field, value)])
      : condition;
  };
  // One clause as a condition, or null for a token that adds none. Used for
  // every OR group alike, so a clause means the same with and without `OR`.
  const toCondition = (
    eb: ExpressionBuilder<DB, TB>,
    token: string,
  ): Expression<SqlBool> | null => {
    // `AND` is the implicit conjunction in Lucene (operators are uppercase),
    // so a literal `AND` between clauses is a no-op marker. Read as a bare
    // value it would be a `LIKE '%AND%'` search that silently matches nothing.
    if (token === "AND") return null;
    if (token === MATCH_NOTHING_TOKEN) return sql<SqlBool>`1 = 0`;
    if (isUnsupportedLuceneToken(token)) {
      throw new HTTPException(400, {
        message:
          "Invalid q: parentheses and negating a bare term are not supported",
      });
    }

    // This handles queries that incorrectly are using a = instead of :
    // A quoted phrase is one bare value, whatever it contains.
    const filter = isQuotedLuceneToken(token)
      ? token
      : token.replace(/^([^:]+)=/g, "$1:");

    let isNegation = filter.startsWith("-");
    let key: string | null = null;
    let value = "";
    let isExistsQuery = false;
    let operator: "=" | ">" | ">=" | "<" | "<=" = "=";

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
      }

      // Strip surrounding quotes from the value (proper Lucene syntax support)
      // This must happen AFTER operator parsing
      if (value.startsWith('"') && value.endsWith('"') && value.length > 1) {
        value = value.slice(1, -1);
      }

      // Reverse client-side Lucene escaping (e.g. `\-` -> `-`) so the operand
      // matches the stored value rather than a backslash-prefixed literal.
      value = unescapeLuceneValue(value);
    } else {
      key = null;
      value = unquoteLuceneValue(filter);
      isExistsQuery = false;
    }

    if (key) {
      const column = ref(toColumn(key));
      const lhs = toLhs(key);
      const operand = toOperand(key, value);
      if (isExistsQuery) {
        return eb(column, isNegation ? "is" : "is not", null);
      }
      if (likeSet.has(key) && operator === "=") {
        // Substring match for free-text fields (e.g. log descriptions),
        // where exact-match is rarely useful.
        return eb(column, isNegation ? "not like" : "like", `%${value}%`);
      }
      if (!isNegation) {
        return operator === "="
          ? equals(eb, key, value, operand)
          : eb(lhs, operator, operand);
      }
      switch (operator) {
        case ">":
          return eb(lhs, "<=", operand);
        case ">=":
          return eb(lhs, "<", operand);
        case "<":
          return eb(lhs, ">=", operand);
        case "<=":
          return eb(lhs, ">", operand);
        default:
          // The opposite of `equals`. Neither matches a row without a value,
          // which SQLite's `hex` would read as an empty text.
          return isIdentifier(key, value)
            ? eb.and([
                eb(column, "is not", null),
                eb.or([eb(lhs, "!=", operand), eb.not(sameAs(key, value))]),
              ])
            : eb(lhs, "!=", operand);
      }
    }
    if (!value) return null;

    // A bare token that is a full email address can only match the email
    // column, so resolve it with an indexed equality lookup instead of a
    // leading-wildcard LIKE across every searchable column. Emails are
    // stored lowercased, so the term is lowercased too (a no-op under
    // MySQL's case-insensitive collation, but SQLite's `=` is not).
    if (searchableColumns.includes("email") && isEmailSearchTerm(value)) {
      return equals(eb, "email", value.toLowerCase());
    }

    return eb.or(
      searchableColumns.map((col) =>
        col === "user_id"
          ? equals(eb, col, value) // Exact match for user_id (e.g. "auth0|12345")
          : eb(ref(toColumn(col)), "like", `%${value}%`),
      ),
    );
  };

  // Tokenize (quote-aware) and split on the OR operator. The split runs on
  // tokens rather than on the raw string so a quoted value containing ` OR `
  // stays one literal instead of breaking out into extra clauses.
  const orGroups = splitLuceneOrGroups(query);
  if (orGroups.length === 0) return qb;

  // The whole filter is one `where`, so an OR never reaches past the other
  // conditions on the query, such as the tenant.
  return qb.where((eb) => {
    const groups = orGroups.map((tokens) =>
      tokens
        .map((token) => toCondition(eb, token))
        .filter((condition) => condition !== null),
    );
    // `AND` on its own filters nothing.
    if (orGroups.length === 1) return eb.and(groups[0]!);
    return eb.or(
      groups.filter((group) => group.length > 0).map((group) => eb.and(group)),
    );
  });
}
