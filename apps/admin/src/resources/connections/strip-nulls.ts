/**
 * Recursively strips null values so cleared inputs don't send "null" to the
 * API. The server replaces a connection's `options` as a whole, so an option
 * dropped here is removed from the connection, which is how clearing a field
 * or removing every SAML attribute mapping takes effect.
 */
export function stripNulls(value: unknown): unknown {
  if (value === null) return undefined;
  if (Array.isArray(value)) {
    return value.map(stripNulls).filter((v) => v !== undefined);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .map(([k, v]) => [k, stripNulls(v)])
        .filter(([, v]) => v !== undefined),
    );
  }
  return value;
}
