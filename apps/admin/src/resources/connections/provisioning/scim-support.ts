import { Strategy } from "@/utils/Strategy";
import type { ScimTokenRecord } from "@/auth0DataProvider";

/**
 * Strategies SCIM provisioning is offered for: the enterprise connections, the
 * same set Auth0 enables SCIM on. The server stores a configuration for any
 * connection, but provisioned users only meet their logins on these.
 */
export const SCIM_STRATEGIES: ReadonlySet<string> = new Set([
  Strategy.SAMLP,
  Strategy.OIDC,
  Strategy.OKTA,
  Strategy.WAAD,
]);

export function supportsScim(strategy: unknown): boolean {
  return typeof strategy === "string" && SCIM_STRATEGIES.has(strategy);
}

/** The SCIM base URL path the server serves for a connection. */
export function scimEndpointPath(connectionId: string): string {
  return `/scim/v2/connections/${encodeURIComponent(connectionId)}`;
}

export function scimEndpointUrl(base: string, connectionId: string): string {
  return `${base.replace(/\/+$/, "")}${scimEndpointPath(connectionId)}`;
}

export interface ScimEndpoint {
  url: string;
  /** Where the host comes from; decides how the server finds the tenant. */
  source: "custom_domain" | "tenant_host" | "shared_host";
}

/** The host the admin reaches the tenant on, and whether it names the tenant. */
export interface TenantBase {
  url: string | null;
  source: "tenant_host" | "shared_host";
  /** The server hosts one tenant, so any host resolves to it. */
  singleTenant: boolean;
}

/**
 * The SCIM base URLs an identity provider can use: the tenant's ready custom
 * domain first, then the admin's host when it reaches this tenant without the
 * `tenant-id` header an identity provider can't send. That is a tenant
 * subdomain, or the shared API host only on a single-tenant server.
 */
export function selectScimEndpoints(
  connectionId: string,
  customBase: string | null | undefined,
  tenantBase: TenantBase | null,
): ScimEndpoint[] {
  const endpoints: ScimEndpoint[] = [];
  if (customBase) {
    endpoints.push({
      url: scimEndpointUrl(customBase, connectionId),
      source: "custom_domain",
    });
  }
  if (
    tenantBase?.url &&
    (tenantBase.source === "tenant_host" || tenantBase.singleTenant)
  ) {
    endpoints.push({
      url: scimEndpointUrl(tenantBase.url, connectionId),
      source: tenantBase.source,
    });
  }
  return endpoints;
}

export type ScimResource = "users" | "groups";
export type ScimVerb = "get" | "post" | "put" | "patch" | "delete";

export const SCIM_RESOURCES: { id: ScimResource; label: string }[] = [
  { id: "users", label: "Users" },
  { id: "groups", label: "Groups" },
];

/**
 * The scopes a SCIM token can carry, in the server's vocabulary
 * (`get:users`, `patch:groups`, …). A token without scopes may do everything.
 */
export const SCIM_VERBS: { id: ScimVerb; label: string }[] = [
  { id: "get", label: "Read" },
  { id: "post", label: "Create" },
  { id: "put", label: "Replace" },
  { id: "patch", label: "Update" },
  { id: "delete", label: "Delete" },
];

export function scimScope(verb: ScimVerb, resource: ScimResource): string {
  return `${verb}:${resource}`;
}

export const ALL_SCIM_SCOPES: string[] = SCIM_RESOURCES.flatMap((resource) =>
  SCIM_VERBS.map((verb) => scimScope(verb.id, resource.id)),
);

export type TokenLifetime = "30" | "90" | "180" | "365" | "never" | "custom";

export const TOKEN_LIFETIMES: { id: TokenLifetime; label: string }[] = [
  { id: "30", label: "30 days" },
  { id: "90", label: "90 days" },
  { id: "180", label: "180 days" },
  { id: "365", label: "1 year" },
  { id: "never", label: "Never expires" },
  { id: "custom", label: "Until a date…" },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The `valid_until` to send for a lifetime: `undefined` for a token that never
 * expires, the end of the chosen local day for a custom date, and `null` when
 * the custom date is missing or not in the future.
 */
export function validUntilFor(
  lifetime: TokenLifetime,
  customDate: string,
  now: Date = new Date(),
): string | undefined | null {
  if (lifetime === "never") return undefined;
  if (lifetime === "custom") {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(customDate);
    if (!match) return null;
    const end = new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      23,
      59,
      59,
    );
    if (Number.isNaN(end.getTime()) || end.getTime() <= now.getTime()) {
      return null;
    }
    return end.toISOString();
  }
  return new Date(now.getTime() + Number(lifetime) * DAY_MS).toISOString();
}

export function isTokenExpired(
  token: Pick<ScimTokenRecord, "valid_until">,
  now: Date = new Date(),
): boolean {
  if (!token.valid_until) return false;
  const until = new Date(token.valid_until).getTime();
  // The server treats an unreadable expiry as expired, so the UI does too.
  return Number.isNaN(until) || until < now.getTime();
}

/** A short description of a token's scopes. */
export function describeScopes(scopes: string[]): string {
  if (scopes.length === 0) return "All operations";
  return scopes.join(", ");
}
