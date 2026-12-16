/**
 * A human-readable message for a failed request, whichever client made it.
 * react-admin's `HttpError` and the admin's own client carry the server's
 * JSON in `body`; the management SDK puts it in `body` too, or only in
 * `message`. Falls back to `fallback` when nothing useful is found, so a toast
 * never reads "[object Object]" or is empty.
 */
export function getErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === "string") return error || fallback;
  if (typeof error !== "object" || error === null) return fallback;

  const { body, message } = error as { body?: unknown; message?: unknown };

  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    for (const key of ["message", "error_description", "error"]) {
      const value = b[key];
      if (typeof value === "string" && value.trim()) return value;
    }
  } else if (typeof body === "string" && body.trim() && !body.startsWith("<")) {
    return body;
  }

  if (typeof message === "string" && message.trim()) {
    // The browser's wording for a request that never got an answer.
    if (/^(Failed to fetch|NetworkError|Load failed)/i.test(message)) {
      return NETWORK_ERROR_MESSAGE;
    }
    return message;
  }
  return fallback;
}

export const NETWORK_ERROR_MESSAGE =
  "Could not reach the server. Check your connection and try again.";

/** `"<prefix>: <server message>"`, or just the prefix when there is none. */
export function withErrorMessage(prefix: string, error: unknown): string {
  const detail = getErrorMessage(error, "");
  return detail && detail !== prefix ? `${prefix}: ${detail}` : prefix;
}
