import { generateTicketId, hashTicketId } from "./self-service-tickets";
import { LOGIN_PATH_SEGMENT } from "../login-path";

/**
 * Self-Service SSO access tickets (#1763). The ticket id is the bearer value
 * in the ticket URL: random, returned once, and stored only as its hash.
 */

/** Default and maximum ticket lifetime. Auth0's default is 5 days. */
export const SSO_TICKET_DEFAULT_TTL_SEC = 432000;
export const SSO_TICKET_MAX_TTL_SEC = 30 * 24 * 60 * 60;

/** A new ticket id: 32 random bytes, base64url (43 characters). */
export function generateSsoTicketId(): string {
  return generateTicketId();
}

/** The stored form of a ticket id: hex SHA-256. */
export async function hashSsoTicketId(ticketId: string): Promise<string> {
  return hashTicketId(ticketId);
}

/** The setup assistant's path on the tenant's own domain. */
export const SSO_TICKET_PATH = `${LOGIN_PATH_SEGMENT}/self-service`;

// `POST /self-service-profiles/{profileId}/sso-ticket/{id}/revoke` carries the
// ticket id (a bearer value) in its path.
const SSO_TICKET_REVOKE_PATH =
  /(\/self-service-profiles\/[^/]+\/sso-ticket\/)[^/]+(\/revoke\/?)$/;

/**
 * The request path with an SSO ticket id replaced, for logs: a log reader
 * must never get a usable ticket (a failed revoke leaves it valid).
 */
export function redactSsoTicketPath(path: string): string {
  return path.replace(SSO_TICKET_REVOKE_PATH, "$1[redacted]$2");
}
