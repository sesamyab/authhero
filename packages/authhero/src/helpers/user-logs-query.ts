import {
  escapeLuceneValue,
  tokenizeLuceneQuery,
} from "@authhero/adapter-interfaces";

// A token whose field is `user_id`, or may be read as it: `user_id` somewhere
// before the first `:`, followed by `:` or `=`. A quoted phrase is free text.
const USER_ID_CLAUSE = /^(?!-?")[^:]*user_id[^:]*[:=]/i;

// The tokenizer splits on spaces only, so other whitespace becomes a space,
// except inside a quoted value or after a backslash.
function toSpaces(q: string): string {
  return q.replace(/\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|[\t\n\v\f\r]/g, (match) =>
    match.length === 1 ? " " : match,
  );
}

/**
 * The `q` for the logs of a user's identities: any of `userIds`, and the
 * caller's `q`, repeated after each id. Returns an error message for a `q`
 * this endpoint does not support.
 */
export function userLogsQuery(
  userIds: string[],
  callerQ = "",
): { q: string } | { error: string } {
  const tokens = tokenizeLuceneQuery(toSpaces(callerQ));
  while (/^and$/i.test(tokens[0] ?? "")) tokens.shift();

  if (tokens.some((token) => /^or$/i.test(token))) {
    return { error: "q must not contain OR" };
  }
  // The quotes and escapes have to be complete.
  const rest = tokens.join(" ");
  if (tokenizeLuceneQuery(`${rest} _`).at(-1) !== "_") {
    return {
      error: "q must not end inside a quoted value or with a backslash",
    };
  }
  // The ids come from the path.
  if (tokens.some((token) => USER_ID_CLAUSE.test(token))) {
    return { error: "q must not filter on user_id" };
  }

  return {
    q: userIds
      .map((id) =>
        [`user_id:${escapeLuceneValue(id)}`, rest].filter(Boolean).join(" "),
      )
      .join(" OR "),
  };
}
