import { deriveTenantSubdomainUrl } from "@/utils/domainUtils";

// The login tab is blank while this runs, so give up quickly.
export const DISCOVERY_TIMEOUT_MS = 2500;
const CACHE_TTL_MS = 5 * 60 * 1000;

const cache = new Map<
  string,
  { expires: number; url: Promise<string | null> }
>();

/** The issuer a server reports on `baseUrl`; `null` on any failure. */
async function fetchIssuer(baseUrl: string): Promise<URL | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
  try {
    const response = await fetch(
      `${baseUrl.replace(/\/+$/, "")}/.well-known/openid-configuration`,
      { credentials: "omit", signal: controller.signal },
    );
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null || !("issuer" in body)) {
      return null;
    }
    return typeof body.issuer === "string" ? new URL(body.issuer) : null;
  } catch {
    // Unreachable, no certificate, timed out, not JSON, or an error response
    // (those carry no CORS header).
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** `{tenant}.{issuer host}`, or `null` when that can't name this tenant. */
function tenantHostFor(issuer: URL, tenantId: string): string | null {
  // DNS lowercases hosts but the server matches tenant ids exactly, so a
  // mixed-case id could only ever reach some other tenant.
  if (tenantId !== tenantId.toLowerCase()) return null;
  // Rules out loopback, IP addresses and ids that aren't a DNS label.
  const derived = deriveTenantSubdomainUrl(issuer.origin, tenantId);
  if (!derived) return null;
  // A WFP tenant's issuer already is its own host: don't prefix it again.
  // The server's getTenantPlatformHost applies the same rule.
  return issuer.hostname.split(".")[0] === tenantId
    ? issuer.host
    : new URL(derived).host;
}

async function probeTenantHost(
  tenantId: string,
  apiBase: string,
): Promise<string | null> {
  const issuer = await fetchIssuer(apiBase);
  if (!issuer) return null;
  const host = tenantHostFor(issuer, tenantId);
  if (!host) return null;
  // Many installs have no wildcard DNS or certificate: only use the host when
  // it answers for itself.
  const hostIssuer = await fetchIssuer(`https://${host}`);
  return hostIssuer?.host === host ? `https://${host}` : null;
}

/**
 * The tenant's own host under the issuer of `apiBase`, when it really serves
 * the tenant. The answer is cached for a few minutes per tenant and API base.
 */
export function findTenantHostUrl(
  tenantId: string,
  apiBase: string,
): Promise<string | null> {
  if (!apiBase) return Promise.resolve(null);
  const key = `${apiBase} ${tenantId}`;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.url;
  const url = probeTenantHost(tenantId, apiBase);
  cache.set(key, { expires: Date.now() + CACHE_TTL_MS, url });
  return url;
}
