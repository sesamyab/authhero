import { HttpError } from "ra-core";
import { httpStatusOf } from "./httpStatus";

// The management API answers a write that keeps a stored secret while
// changing where it is sent with a 400 `invalid_body`:
//   "options.client_secret must be provided when options.token_endpoint changes"
const MUST_BE_PROVIDED = /^(.+) must be provided when (.+) changes$/;

function bodyMessage(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("body" in error)) {
    return undefined;
  }
  let body: unknown = error.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return undefined;
    }
  }
  if (typeof body !== "object" || body === null || !("message" in body)) {
    return undefined;
  }
  return typeof body.message === "string" ? body.message : undefined;
}

/**
 * Field errors for the secrets a write must provide again, keyed by form
 * path (`options.client_secret`), or undefined for any other error.
 */
export function secretDestinationFieldErrors(
  error: unknown,
): Record<string, string> | undefined {
  if (httpStatusOf(error) !== 400) return undefined;
  const match = bodyMessage(error)?.match(MUST_BE_PROVIDED);
  if (!match?.[1] || !match[2]) return undefined;

  const changed = match[2];
  const errors: Record<string, string> = {};
  for (const field of match[1].split(", ")) {
    errors[field] =
      `Enter this secret again: it is only kept while ${changed} stays the same.`;
  }
  return errors;
}

/**
 * Rethrows a "must be provided" response as an `HttpError` carrying field
 * errors, so the form marks the secret inputs instead of showing a toast.
 */
export function withSecretFieldErrors(error: unknown): never {
  const errors = secretDestinationFieldErrors(error);
  if (errors) {
    throw new HttpError("Enter the secret again to save this change", 400, {
      errors,
    });
  }
  throw error;
}
