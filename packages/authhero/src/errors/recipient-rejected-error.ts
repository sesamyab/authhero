import { HTTPException } from "hono/http-exception";

/**
 * The mail service refused the address a mail was for. The original error is
 * the `cause`, and is already logged.
 */
export class RecipientRejectedError extends HTTPException {
  constructor(options: { cause?: unknown } = {}) {
    super(400, { message: "Invalid email address", cause: options.cause });
    this.name = "RecipientRejectedError";
  }
}

/** A mail service's error can carry this `code` to say so explicitly. */
const INVALID_RECIPIENT_CODE = "invalid_recipient";

// A client error (HTTP 4xx, or 55x from an SMTP server) whose text blames the
// recipient. Quotes around the field name differ between services.
const CLIENT_ERROR = /\b(?:400|406|422|55\d)\b/;
// SMTP 5.7.x: refused by policy (access, authentication, quota), which says
// nothing about the address.
const POLICY_ERROR = /\b5\.7\.\d+\b/;
const QUOTE = "[\"'`\\\\]*";
const RECIPIENT_ERROR = new RegExp(
  [
    `\\b(?:invalid|parsing|illegal)\\s+${QUOTE}(?:to|recipients?)\\b`,
    `\\b(?:to|recipients?)\\b${QUOTE}(?:\\s+(?:parameter|field|address))?\\s+(?:is\\s+|are\\s+)?(?:not\\s+(?:a\\s+)?valid|invalid|rejected|refused)`,
    `\\brecipient\\(?s?\\)?\\s+that\\s+have\\s+been\\s+marked\\s+as\\s+inactive`,
  ].join("|"),
  "i",
);

/**
 * Whether a mail service's error says that it refused the recipient's address,
 * as opposed to the sender, the credentials, a rate limit or an outage.
 */
export function isRecipientRejection(error: unknown): boolean {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === INVALID_RECIPIENT_CODE
  ) {
    return true;
  }
  return (
    error instanceof Error &&
    CLIENT_ERROR.test(error.message) &&
    !POLICY_ERROR.test(error.message) &&
    RECIPIENT_ERROR.test(error.message)
  );
}
