import { Connection } from "@authhero/adapter-interfaces";
import { emailDomain } from "./self-service-connections";

/** Read-only Directory API scopes, as Auth0 requests them. */
export const GOOGLE_DIRECTORY_USER_SCOPE =
  "https://www.googleapis.com/auth/admin.directory.user.readonly";
export const GOOGLE_DIRECTORY_GROUP_SCOPES = [
  "https://www.googleapis.com/auth/admin.directory.group.readonly",
  "https://www.googleapis.com/auth/admin.directory.group.member.readonly",
] as const;

type ConnectionOptions = Connection["options"];

/** The Directory API scopes the connection's options ask for. */
export function googleDirectoryScopes(options: ConnectionOptions): string[] {
  if (!options.api_enable_users) return [];
  return [
    GOOGLE_DIRECTORY_USER_SCOPE,
    ...(options.api_enable_groups ? GOOGLE_DIRECTORY_GROUP_SCOPES : []),
  ];
}

/** The Google Workspace domains a connection is for, lowercased. */
export function googleWorkspaceDomains(
  options: ConnectionOptions,
): Set<string> {
  return new Set(
    [options.domain, options.tenant_domain, ...(options.domain_aliases ?? [])]
      .map((domain) => domain?.trim().toLowerCase())
      .filter((domain): domain is string => !!domain),
  );
}

/**
 * The domains whose accounts can only sign in through the connection
 * (`options.enforced_domains`), lowercased. See workspace-enforcement.ts.
 */
export function enforcedDomains(options: ConnectionOptions): string[] {
  return [
    ...new Set(
      (options.enforced_domains ?? [])
        .map((domain) => domain.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

/**
 * Whether the email is in one of the connection's domains. Exact match, so
 * `example.com` does not cover `sub.example.com`.
 */
export function isGoogleWorkspaceEmail(
  options: ConnectionOptions,
  email: string | undefined,
): boolean {
  const domain = emailDomain(email);
  return domain !== undefined && googleWorkspaceDomains(options).has(domain);
}

/**
 * The part of the user id after `google-apps|`. Auth0's formats: the email,
 * or with `map_user_id_to_id` the Google id. Sign-in and directory sync both
 * use this, so they give a person the same id.
 */
export function googleWorkspaceSubject(
  options: ConnectionOptions,
  account: { id: string; email: string },
): string {
  return options.map_user_id_to_id ? account.id : account.email.toLowerCase();
}

/**
 * Why these id token claims do not belong to an account of the connection's
 * Google Workspace, or undefined when they do. `hd` is what proves that the
 * account is managed by the customer: anybody can create a consumer Google
 * account with a company email address.
 */
export function googleWorkspaceClaimsError(
  options: ConnectionOptions,
  claims: Record<string, unknown>,
): string | undefined {
  const domains = googleWorkspaceDomains(options);
  if (domains.size === 0) {
    return "The connection has no Google Workspace domain";
  }
  const hd = typeof claims.hd === "string" ? claims.hd.toLowerCase() : "";
  if (!domains.has(hd)) {
    return "The account does not belong to the connection's Google Workspace domain";
  }
  if (
    claims.email_verified !== true ||
    typeof claims.email !== "string" ||
    !isGoogleWorkspaceEmail(options, claims.email)
  ) {
    return "The account has no verified email in the connection's Google Workspace domain";
  }
  return undefined;
}

/**
 * What an administrator's consent is for: the Google client it was given to,
 * and the domains it was checked against. The tokens are worthless or wrong
 * when this changes.
 */
export function consentTarget(options: ConnectionOptions): string {
  return JSON.stringify([
    options.client_id ?? "",
    [...googleWorkspaceDomains(options)].sort(),
  ]);
}

/** Whether an administrator has gone through the setup. */
export function hasAdminConsent(options: ConnectionOptions): boolean {
  return !!options.admin_refresh_token;
}
