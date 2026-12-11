import { Connection } from "@authhero/adapter-interfaces";

/**
 * The Microsoft Entra ID directory a `waad` connection signs users in from,
 * read from `options.realms`:
 *
 * - `{ kind: "id" }`: a directory (tenant) id, a GUID.
 * - `{ kind: "domain" }`: a domain verified in one directory, such as
 *   `contoso.com` or `contoso.onmicrosoft.com`.
 * - `{ kind: "any" }`: unset, `common`, `organizations`, `consumers` or
 *   anything else. Work accounts of any directory (or personal accounts) can
 *   sign in.
 */
export type EntraDirectory =
  | { kind: "id"; id: string }
  | { kind: "domain"; domain: string }
  | { kind: "any" };

const MULTI_DIRECTORY_REALMS = new Set([
  "common",
  "organizations",
  "consumers",
]);

/** The directory Microsoft issues personal (consumer) account tokens from. */
const CONSUMER_DIRECTORY_ID = "9188040d-6c67-4c5b-b112-36a304b66dad";

const DIRECTORY_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const DOMAIN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

export function entraDirectory(realms: string | undefined): EntraDirectory {
  const value = (realms ?? "").trim().toLowerCase();
  if (!value || MULTI_DIRECTORY_REALMS.has(value)) {
    return { kind: "any" };
  }
  if (DIRECTORY_ID.test(value)) {
    return value === CONSUMER_DIRECTORY_ID
      ? { kind: "any" }
      : { kind: "id", id: value };
  }
  if (DOMAIN.test(value)) {
    return { kind: "domain", domain: value };
  }
  return { kind: "any" };
}

/**
 * True when the ID token was issued by the directory the connection names.
 * The token's `tid` must be a work directory and its `iss` that directory's
 * v2.0 issuer. For a directory id, `tid` must be that id. A domain can't be
 * resolved to its directory id offline, so for a domain the token must come
 * from one work directory, the one Microsoft resolved the domain to when the
 * user signed in.
 */
export function isTokenFromDirectory(
  directory: EntraDirectory,
  claims: Record<string, unknown>,
): boolean {
  if (directory.kind === "any") {
    return false;
  }
  const { tid, iss } = claims;
  if (typeof tid !== "string" || typeof iss !== "string") {
    return false;
  }
  const tokenDirectory = tid.toLowerCase();
  if (
    !DIRECTORY_ID.test(tokenDirectory) ||
    tokenDirectory === CONSUMER_DIRECTORY_ID ||
    iss.toLowerCase() !==
      `https://login.microsoftonline.com/${tokenDirectory}/v2.0`
  ) {
    return false;
  }
  return directory.kind === "domain" || tokenDirectory === directory.id;
}

/**
 * Whether a `waad` login may use the email from Microsoft: to find an
 * existing user of the connection by email or username, and as
 * `email_verified`. Only when the connection names one directory, the token
 * was issued by it, and Microsoft doesn't flag the email's domain as
 * unverified (`xms_edov: false`). `claims` are the ID token's claims; without
 * them (a strategy that doesn't expose them) the email is not used.
 */
export function isEntraEmailTrusted(
  connection: Pick<Connection, "options">,
  claims: Record<string, unknown> | null | undefined,
): boolean {
  if (!claims) {
    return false;
  }
  return (
    isTokenFromDirectory(entraDirectory(connection.options?.realms), claims) &&
    claims.xms_edov !== false
  );
}
