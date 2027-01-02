import { type Expression, sql, type SqlBool } from "kysely";

/**
 * Whether two texts are the same apart from case and surrounding spaces.
 *
 * `=` follows the collation of the column, which differs between databases.
 * Add this next to `=` where a text identifies a user, so that a lookup means
 * the same on all of them. Keep the `=` as well: it is what uses the index.
 *
 * Identical bytes always match: MySQL may use another case table for the value
 * than for the column. Its `lower()` and `upper()` also map a few letters onto
 * another one, or cut the text short where a letter takes more bytes in the
 * other case. They do so for different letters, so both have to agree, and the
 * length too.
 */
export function sameText(
  column: Expression<unknown>,
  value: string,
): Expression<SqlBool> {
  return sql<SqlBool>`(
    hex(trim(${column})) = hex(trim(${value}))
    or hex(lower(trim(${column}))) = hex(lower(trim(${value})))
    and hex(upper(trim(${column}))) = hex(upper(trim(${value})))
    and length(trim(${column})) = length(trim(${value}))
  )`;
}
