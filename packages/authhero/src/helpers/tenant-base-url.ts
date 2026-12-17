import type { Context } from "hono";
import type { Bindings, Variables } from "../types";
import { getAuthUrl, getIssuer, getUniversalLoginUrl } from "../variables";
import { getTenantCustomDomain } from "./custom-domain";
import { isWfpSubdomainSafeTenantId } from "../routes/proxy-control-plane/wfp-tenant-hosts";

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

/**
 * Which shared base a link falls back to when the tenant has no host of its
 * own. Each value matches the helper the call site used before
 * `getTenantBaseUrl` existed, so a deployment without custom domains or
 * `tenantSubdomains` keeps generating exactly the links it did:
 *
 * - `auth`: `getAuthUrl` — `OAUTH_API_URL`, else `ISSUER`.
 * - `issuer`: `getIssuer` — `ISSUER`.
 * - `universal-login`: `getUniversalLoginUrl` — the origin of
 *   `UNIVERSAL_LOGIN_URL`, else `ISSUER`, plus the route prefix.
 */
export type TenantUrlFallback = "auth" | "issuer" | "universal-login";

export interface TenantBaseUrl {
  /** Absolute base URL, always ending in `/`. */
  url: string;
  /**
   * True when the host alone identifies the tenant, so the link must not
   * carry `?tenant_id=`. False on the shared host, where `tenant_id` is the
   * only thing that tells `tenantMiddleware` which tenant the link is for.
   */
  tenantInHost: boolean;
}

export interface TenantHost {
  host: string;
  tenantInHost: boolean;
}

// Per-request cache. Keyed by the Hono context so it lives exactly as long as
// the request and never leaks between requests sharing an isolate.
const cache = new WeakMap<object, Map<string, Promise<TenantHost | null>>>();

/** True when `tenantSubdomains` (init option or `TENANT_SUBDOMAINS`) is on. */
export function tenantSubdomainsEnabled(env: Bindings): boolean {
  if (env.tenantSubdomains !== undefined) return env.tenantSubdomains;
  const raw = env.TENANT_SUBDOMAINS?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

function isControlPlaneTenant(ctx: Ctx, tenantId: string): boolean {
  const data = ctx.var.data ?? ctx.env.data;
  return data?.multiTenancyConfig?.controlPlaneTenantId === tenantId;
}

async function lookupTenantHost(
  ctx: Ctx,
  tenantId: string,
): Promise<TenantHost | null> {
  // 1. The tenant's ready custom domain always wins: it is the host the
  //    tenant's users know, also when this request came in on a subdomain.
  try {
    const customDomain = await getTenantCustomDomain(ctx.env, tenantId);
    if (customDomain) return { host: customDomain, tenantInHost: true };
  } catch (err) {
    // A failed lookup must not fail the email or API call that needs the
    // link; fall through to the next candidate.
    console.error("getTenantBaseUrl: custom domain lookup failed", err);
  }

  // 2. The request already came in on the tenant's own host: a subdomain of
  //    the ISSUER host or a custom domain, resolved by tenantMiddleware. That
  //    host demonstrably serves the tenant.
  if (ctx.var.tenant_id === tenantId && ctx.var.custom_domain) {
    return { host: ctx.var.custom_domain, tenantInHost: true };
  }

  // 3. The platform subdomain `{tenant}.{issuer-host}`.
  return getTenantPlatformHost(ctx, tenantId);
}

/**
 * The tenant's platform subdomain `{tenant}.{issuer-host}`: only when the
 * deployment says it serves them (`tenantSubdomains`), never for the control
 * plane, whose own endpoints stay on the shared host, and never for ids that
 * aren't a DNS label. On a WFP tenant worker it is ISSUER's own host.
 */
export function getTenantPlatformHost(
  ctx: Ctx,
  tenantId: string,
): TenantHost | null {
  if (!tenantSubdomainsEnabled(ctx.env)) return null;
  if (isControlPlaneTenant(ctx, tenantId)) return null;

  const issuerHost = new URL(getIssuer(ctx.env)).host.toLowerCase();
  const tenantLabel = tenantId.toLowerCase();
  // On a WFP tenant worker ISSUER already is the tenant's own subdomain
  // (`https://{tenant}.{apex}/`); deriving another label from it would give
  // `{tenant}.{tenant}.{apex}`. Use ISSUER as is. That host doesn't go
  // through the subdomain shortcut in tenantMiddleware on the shard, so keep
  // `tenant_id` in the link.
  if (issuerHost.split(".")[0]?.split(":")[0] === tenantLabel) {
    return { host: issuerHost, tenantInHost: false };
  }
  // Ids that can't round-trip through a hostname (mixed case, dots) never
  // resolve on a subdomain.
  if (!isWfpSubdomainSafeTenantId(tenantId)) return null;

  // Same host `wfpTenantHost` derives, but keeping the port: tenantMiddleware
  // matches `{tenant}.{issuer host incl. port}`.
  return { host: `${tenantLabel}.${issuerHost}`, tenantInHost: true };
}

function resolveTenantHost(
  ctx: Ctx,
  tenantId: string,
): Promise<TenantHost | null> {
  let perRequest = cache.get(ctx);
  if (!perRequest) {
    perRequest = new Map();
    cache.set(ctx, perRequest);
  }
  let pending = perRequest.get(tenantId);
  if (!pending) {
    pending = lookupTenantHost(ctx, tenantId);
    perRequest.set(tenantId, pending);
  }
  return pending;
}

/**
 * The tenant's public base URL, for links that outlive the request: emails,
 * tickets, invitations, setup links, URLs in Management API responses and
 * stored URLs. Unlike `getIssuer(env, ctx.var.custom_domain)`, which follows
 * the host this request came in on, this follows the tenant:
 *
 * 1. the tenant's ready custom domain (primary first);
 * 2. the tenant's own host this request came in on;
 * 3. `{tenant}.{issuer-host}`, when `tenantSubdomains` is on (never for the
 *    control-plane tenant);
 * 4. the shared host (`fallback`), with `tenantInHost: false` so the caller
 *    adds `?tenant_id=`.
 *
 * Don't use it for URLs that must match the host the client called (`iss`,
 * discovery, token endpoint): those stay on `getIssuer(env, custom_domain)`.
 * The lookup is cached per request.
 */
export async function getTenantBaseUrl(
  ctx: Ctx,
  tenantId: string,
  options: { fallback?: TenantUrlFallback; routePrefix?: string } = {},
): Promise<TenantBaseUrl> {
  const { fallback = "auth", routePrefix } = options;
  const tenantHost = await resolveTenantHost(ctx, tenantId);
  const host = tenantHost?.host;
  const tenantInHost = tenantHost?.tenantInHost ?? false;

  switch (fallback) {
    case "universal-login":
      return {
        url: getUniversalLoginUrl(ctx.env, host, routePrefix),
        tenantInHost,
      };
    case "issuer":
      return { url: getIssuer(ctx.env, host), tenantInHost };
    default:
      return { url: getAuthUrl(ctx.env, host), tenantInHost };
  }
}

/**
 * An absolute URL for `path` on the tenant's own host (see
 * `getTenantBaseUrl`), with `params` set and `tenant_id` added only when the
 * host doesn't identify the tenant.
 */
export async function buildTenantUrl(
  ctx: Ctx,
  tenantId: string,
  path: string,
  params: Record<string, string | undefined> = {},
  options: { fallback?: TenantUrlFallback; routePrefix?: string } = {},
): Promise<string> {
  const base = await getTenantBaseUrl(ctx, tenantId, options);
  const url = new URL(path.replace(/^\/+/, ""), base.url);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  if (!base.tenantInHost) url.searchParams.set("tenant_id", tenantId);
  return url.toString();
}
