import {
  splitLuceneOrGroups,
  unquoteLuceneValue,
} from "@authhero/adapter-interfaces";

export interface FieldFilter {
  /** Values the field may have (`field:value`). */
  values: string[];
  /** Values it must not have (`-field:value`, `NOT field:value`). */
  excluded: string[];
}

export interface LogQuery {
  fields: Map<string, FieldFilter>;
  /** Bare free-text terms (no `field:` prefix). */
  terms: string[];
}

/**
 * Parse the `q` of a log list for the stores that build their own SQL.
 *
 * Tokens come from the shared tokenizer, so a quoted value is one value
 * whatever it contains. OR is not a general operator here: the values of a
 * repeated field are alternatives, and everything else is joined with AND.
 */
export function parseLogQuery(q: string): LogQuery {
  const fields = new Map<string, FieldFilter>();
  const terms: string[] = [];

  for (const token of splitLuceneOrGroups(q).flat()) {
    if (token === "AND") continue;

    const match = token.match(/^(-?)(\w+):([\s\S]*)$/);
    if (!match) {
      const term = unquoteLuceneValue(token);
      if (term) terms.push(term);
      continue;
    }

    const [, negation, key = "", operand = ""] = match;
    const value = unquoteLuceneValue(operand);
    if (!value) continue;

    const filter = fields.get(key) ?? { values: [], excluded: [] };
    const list = negation ? filter.excluded : filter.values;
    if (!list.includes(value)) list.push(value);
    fields.set(key, filter);
  }

  return { fields, terms };
}

/** The SQL conditions for one column: `=` / `IN`, and `!=` / `NOT IN`. */
export function fieldConditions(
  column: string,
  values: string[],
  excluded: string[],
  escape: (value: string) => string,
): string[] {
  const list = (items: string[]) => items.map(escape).join(", ");
  const conditions: string[] = [];
  const [value] = values;
  const [other] = excluded;

  if (value !== undefined) {
    conditions.push(
      values.length === 1
        ? `${column} = ${escape(value)}`
        : `${column} IN (${list(values)})`,
    );
  }
  if (other !== undefined) {
    conditions.push(
      excluded.length === 1
        ? `${column} != ${escape(other)}`
        : `${column} NOT IN (${list(excluded)})`,
    );
  }

  return conditions;
}
