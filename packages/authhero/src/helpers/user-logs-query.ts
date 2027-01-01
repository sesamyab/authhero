import {
  escapeLuceneValue,
  tokenizeLuceneQuery,
} from "@authhero/adapter-interfaces";

// A quoted clause on another field, with no quote or backslash in the value.
const PLAIN_QUOTED_CLAUSE = /^-?(?!user_id:)[\w.]+:"[^"\\]*"$/i;

/**
 * The `q` for the logs of a user's identities: any of `userIds`, and the
 * caller's `q`, repeated after each id. Returns an error message for a `q`
 * this endpoint does not support.
 */
export function userLogsQuery(
  userIds: string[],
  callerQ = "",
): { q: string } | { error: string } {
  // The tokenizer splits on spaces only.
  const tokens = tokenizeLuceneQuery(callerQ.replace(/[\t\n\v\f\r]+/g, " "));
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
  if (
    tokens.some(
      (token) =>
        /user_id["\s]*[:=]/i.test(token) && !PLAIN_QUOTED_CLAUSE.test(token),
    )
  ) {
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
