/**
 * Shared pieces of the Lucene-style `q` filter handling. The SQL generation
 * itself is ORM-specific and lives in each adapter; what is shared here is
 * the tokenizer (including the OR split) and the query-string sanitization
 * that enforces the tenant boundary.
 */

// Split a query into tokens on unquoted whitespace. Quote characters are kept
// in the token so the caller can tell `field:"a b"` from `field:a b` and strip
// the quotes itself; an unterminated quote swallows the rest of the query,
// which keeps a crafted value in a single token rather than letting it break
// out into query syntax.
//
// A backslash-escaped quote (`\"`, as produced by `escapeLuceneValue`) is part
// of the value and does not end the quoted run — otherwise an escaped value
// could still close its own quoting and inject clauses after it.
export function tokenizeLuceneQuery(query: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inQuotes = false;

  // Trim the token, but keep whitespace that a backslash escapes.
  const push = () => {
    const untrimmed = current.trimStart();
    const trimmed = untrimmed.trimEnd();
    const backslashes = trimmed.length - trimmed.replace(/\\+$/, "").length;
    const token =
      backslashes % 2 === 1 ? untrimmed.slice(0, trimmed.length + 1) : trimmed;
    if (token) tokens.push(token);
    current = "";
  };

  for (let i = 0; i < query.length; i++) {
    const char = query[i];

    if (char === "\\" && i + 1 < query.length) {
      // Keep the escape sequence intact; value-level unescaping happens once
      // the field's value has been extracted.
      current += char + query[i + 1];
      i++;
    } else if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
    } else if (char === " " && !inQuotes) {
      push();
    } else {
      current += char;
    }
  }

  push();

  return tokens;
}

// Reverse Lucene escaping on a value operand: a backslash followed by a Lucene
// reserved character is a literal of that character (e.g. `auth0|abc\-123` ->
// `auth0|abc-123`). Clients (such as the admin UI) escape filter values per
// Lucene rules before interpolating them into the query string, so without
// this the backslash leaks into the SQL comparison and exact matches never hit.
export function unescapeLuceneValue(value: string): string {
  return value.replace(/\\([\\"+\-!(){}[\]^~*?:/&|])/g, "$1");
}

// Escape a value so it can be interpolated into a `q` filter as a single
// literal, and wrap it in quotes so whitespace stays inside the value.
//
// Server-side callers that select rows by a caller-controlled value (a user id,
// say) must use this rather than interpolating raw: an unquoted value carrying
// ` OR ` is genuinely two clauses and would widen the match. Escaping the
// backslash and the quote is what makes the quoting airtight — the tokenizer
// above ignores `\"`, and the adapters unescape the value again once the clause
// has been split off.
export function escapeLuceneValue(value: string): string {
  return `"${value.replace(/([\\"])/g, "\\$1")}"`;
}

// The inverse of `escapeLuceneValue`: strip one layer of surrounding quotes
// from a clause operand and reverse the escaping. Adapters that pick a value
// out of `q` without going through the full filter (the user_organizations
// lists, which only ever support one exact clause) use this so a quoted value
// compares as its unquoted self.
export function unquoteLuceneValue(value: string): string {
  const trimmed = value.trim();
  const inner =
    trimmed.length > 1 && trimmed.startsWith('"') && trimmed.endsWith('"')
      ? trimmed.slice(1, -1)
      : trimmed;
  return unescapeLuceneValue(inner);
}

// Syntax the filters do not support: grouping (`(a OR b)`, `field:(a OR b)`),
// a negated bare term (`-jane`, `-"jane doe"`) and a `NOT` with no field clause
// to negate (`splitLuceneOrGroups` folds the
// others into `-field:value`). The database adapters answer 400 for these.
export function isUnsupportedLuceneToken(token: string): boolean {
  return (
    token === "NOT" ||
    /^-(?:"|[^:=]+$)/.test(token) ||
    /^(?:-|NOT)?\(/.test(token) ||
    /^-?[\w.-]+[:=][<>]?=?\(/.test(token)
  );
}

// `NOT field:value` means the same as `-field:value`, and two negations cancel.
function foldNot(tokens: string[]): string[] {
  const folded: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const clause = tokens[i + 1];
    if (token === "NOT" && clause && /^-?[\w.-]+[:=]/.test(clause)) {
      folded.push(clause.startsWith("-") ? clause.slice(1) : `-${clause}`);
      i++;
    } else {
      folded.push(token);
    }
  }
  return folded;
}

// A token that is a quoted phrase, negated or not: free text, never a field.
export function isQuotedLuceneToken(token: string): boolean {
  return /^-?"/.test(token);
}

// Tokenize and then split on the OR operator, returning one token group per
// disjunct (tokens within a group are conjoined, Lucene's implicit AND).
//
// The split has to run on tokens, not on the raw string: splitting the string
// on / OR /i first means quoting a value does not contain it, so a value like
// `attacker OR user_id:victim OR x` interpolated into `user_id:"…"` yields a
// clean middle clause that matches another user's rows. As a token the whole
// quoted value stays together and can only ever be compared as a literal.
//
// Empty groups (a leading, trailing or doubled OR) are dropped, so a query
// with a single meaningful group takes the plain conjunction path.
export function splitLuceneOrGroups(query: string): string[][] {
  const groups: string[][] = [];
  let current: string[] = [];

  for (const token of tokenizeLuceneQuery(query)) {
    // Lucene spells its operators uppercase, but the previous string split was
    // case-insensitive and callers rely on it, so `or` separates too. A quoted
    // `"OR"` keeps its quotes in the token and is therefore never an operator.
    if (/^or$/i.test(token)) {
      groups.push(current);
      current = [];
    } else {
      current.push(token);
    }
  }
  groups.push(current);

  return groups.filter((group) => group.length > 0).map(foldNot);
}

export interface RangeClause {
  operator: ">" | "<";
  value: string;
}

// Split the `field:>value` / `field:<value` clauses off a query. A cursor walk
// (`sort` by a unique field plus "everything after the last row") adds such a
// clause to the caller's own query. Adapters whose `q` handling is not a full
// Lucene filter use this to apply the position exactly and treat the rest as
// they would without it, so every page of the walk filters the same way.
//
// `rest` is the caller's query character for character: only the clauses and
// the `AND` that joins each of them are cut out, since a free-text search sees
// the caller's own `AND` and spacing too. An OR query is never split: a range
// inside one disjunct does not limit the others.
export function splitRangeClauses(
  query: string,
  field: string,
): { ranges: RangeClause[]; rest: string } {
  if (splitLuceneOrGroups(query).length !== 1) {
    return { ranges: [], rest: query };
  }

  const prefix = `${field}:`;
  const ranges: RangeClause[] = [];
  const tokens = tokenizeLuceneQuery(query);
  const cut = new Set<number>();
  tokens.forEach((token, i) => {
    const operand = token.startsWith(prefix) ? token.slice(prefix.length) : "";
    const operator = operand[0];
    if ((operator !== ">" && operator !== "<") || operand[1] === "=") return;
    // A negated range is not a position; the filter applies it.
    if (tokens[i - 1] === "NOT") return;
    ranges.push({ operator, value: unquoteLuceneValue(operand.slice(1)) });
    cut.add(i);
    if (tokens[i - 1] === "AND" && !cut.has(i - 1)) cut.add(i - 1);
    else if (tokens[i + 1] === "AND") cut.add(i + 1);
  });

  let rest = "";
  let position = 0;
  tokens.forEach((token, i) => {
    // Only whitespace lies between two tokens, so this finds the token itself.
    const start = query.indexOf(token, position);
    const end = start + token.length;
    if (!cut.has(i)) {
      rest += query.slice(position, end);
    } else if (rest) {
      // Without the one space that separated the clause from the rest.
      rest += query.slice(position, start - 1);
    }
    position = end;
    if (cut.has(i) && !rest) position += 1;
  });
  return { ranges, rest: rest + query.slice(position) };
}

// What `sanitizeLuceneQuery` returns when no row can match. The adapters'
// filters turn it into a false condition; an empty string would filter nothing.
export const MATCH_NOTHING_TOKEN = "_match_:nothing";

const PRIMARIES_ONLY = /^\s*(?:-|NOT +)_exists_:linked_to(?=\s|$)/;

// Take a leading "leave out linked users" clause off a users `q`. It holds for
// the whole query, also when the rest of it contains `OR`, so the adapters
// apply it as a condition of its own.
export function splitPrimariesOnly(query: string): {
  primariesOnly: boolean;
  rest: string;
} {
  return {
    primariesOnly: PRIMARIES_ONLY.test(query),
    rest: query.replace(PRIMARIES_ONLY, ""),
  };
}

// Strip field-scoped clauses (`field:value`, `-field:value`, `_exists_:field`,
// `field=value`) whose field is not in `allowedFields`. Bare-string tokens are
// preserved (the adapters' lucene filters route them through their own
// searchable-columns whitelist). Returns a query string safe to pass into the
// adapter's lucene filter.
//
// Removing a clause must not widen an OR query: a disjunct that loses one
// matches nothing, and so does the query when no disjunct is left. Without
// `OR`, a field that is not allowed is ignored.
//
// Both adapters share this so they get the same tenant-boundary protection:
// without it a clause like `q=tenant_id:other` would emit SQL against
// arbitrary columns.
export function sanitizeLuceneQuery(
  query: string,
  allowedFields: string[],
): string {
  const allowed = new Set(allowedFields);

  const isAllowedToken = (token: string): boolean => {
    if (token === MATCH_NOTHING_TOKEN) return true;
    // Kept so the filter can reject it, and a quoted phrase is free text even
    // when it contains a colon.
    if (isUnsupportedLuceneToken(token) || isQuotedLuceneToken(token))
      return true;

    const normalized = token.replace(/^([^:]+)=/, "$1:");
    const stripped = normalized.startsWith("-")
      ? normalized.slice(1)
      : normalized;

    if (stripped.startsWith("_exists_:")) {
      return allowed.has(stripped.slice(9));
    }
    const colonIdx = stripped.indexOf(":");
    if (colonIdx > 0) {
      return allowed.has(stripped.slice(0, colonIdx));
    }
    return true;
  };

  // Tokenizing before the OR split matters here too: without it the field of a
  // quoted value that contains ` OR ` would be checked against the whitelist
  // as if it were a clause of its own.
  const groups = splitLuceneOrGroups(query);
  if (groups.length < 2) {
    return (groups[0] ?? []).filter(isAllowedToken).join(" ");
  }

  // Kept whichever disjunct it is in, so the filter can reject it.
  const unsupported = groups.flat().find(isUnsupportedLuceneToken);
  if (unsupported) return unsupported;

  const kept = groups.filter(
    (group) =>
      group.every(isAllowedToken) &&
      // `AND` and a clause with neither a field nor a value (`""`, `:""`) add
      // no condition, so they are no disjunct on their own.
      group.some(
        (token) =>
          token !== "AND" &&
          unquoteLuceneValue(token.replace(/^-?:(?:[<>]=?)?/, "")) !== "",
      ),
  );
  return (
    kept.map((group) => group.join(" ")).join(" OR ") || MATCH_NOTHING_TOKEN
  );
}

// A bare (unscoped) `q` token that is unambiguously a full email address.
//
// Free-text search normally emits `LIKE '%token%'` across every searchable
// column, and a leading wildcard is unindexable: on a large tenant every user
// row has to be read and string-compared, twice when `include_totals=true`.
// An email address can only ever be an email, so adapters resolve such a token
// with an equality comparison against the email column alone, which the
// (email, provider, tenant_id) unique index serves as a seek.
//
// Deliberately strict — anything carrying whitespace, a LIKE wildcard or a
// Lucene operator falls back to the substring search, so partial searches
// ("@example.com", "jane") keep behaving as before.
const EMAIL_SEARCH_TERM =
  /^[^\s@%_*?"'()[\]{}^~:\\/]+@[^\s@%_*?"'()[\]{}^~:\\/]+\.[^\s@%_*?"'()[\]{}^~:\\/]+$/;

export function isEmailSearchTerm(value: string): boolean {
  return EMAIL_SEARCH_TERM.test(value);
}
