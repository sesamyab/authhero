import {
  escapeLuceneValue,
  isUnsupportedLuceneToken,
  tokenizeLuceneQuery,
} from "@authhero/adapter-interfaces";

// A field clause, a quoted phrase or an operator: the user wrote a query.
// `or` separates in any case; `AND` and `NOT` are operators only in capitals.
const QUERY_SYNTAX = /^(?:-?[\w.-]+[:=].*|-?".*|[Oo][Rr]|AND|NOT)$/;

/**
 * The `q` to send for the text of a search box. In plain text, a word the
 * server would refuse as query syntax, such as `(Work)` or `-jane`, is quoted
 * so that it is searched for as written. Anything else is sent unchanged.
 */
export function toSearchQuery(text: unknown): string | undefined {
  if (typeof text !== "string" || !text) return undefined;

  const tokens = tokenizeLuceneQuery(text);
  const isPlainText = !tokens.some((token) => QUERY_SYNTAX.test(token));
  if (!isPlainText || !tokens.some(isUnsupportedLuceneToken)) return text;

  // Word by word: each word still matches on its own, in any order.
  return tokens
    .map((token) =>
      isUnsupportedLuceneToken(token) ? escapeLuceneValue(token) : token,
    )
    .join(" ");
}
