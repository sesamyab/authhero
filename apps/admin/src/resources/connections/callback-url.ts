import { useDataProvider } from "ra-core";
import { useQuery } from "@tanstack/react-query";
import { useTenantId } from "@/TenantContext";
import type { AuthHeroDataProvider } from "@/auth0DataProvider";
import {
  getTokenBaseUrl,
  resolveCustomBaseUrl,
} from "@/resources/clients/login-button";

const trimSlash = (url: string) => url.replace(/\/+$/, "");

/**
 * The redirect_uri a connection hands to its identity provider: the override
 * when set, else `/login/callback` on the tenant's own host. Mirrors the
 * server's default (`getConnectionCallbackUrl`).
 */
export function connectionCallbackUrl(
  base: string | null,
  override?: string | null,
): string {
  if (override) return override;
  return `${base ? trimSlash(base) : "https://{auth-domain}"}/login/callback`;
}

/** The SAML ACS URL: the override verbatim, else the callback with `?connection=`. */
export function samlAcsUrl(
  base: string | null,
  connectionName: string | undefined,
  override?: string | null,
): string {
  if (override) return override;
  const connection = connectionName
    ? encodeURIComponent(connectionName)
    : "{connection}";
  return `${connectionCallbackUrl(base, null)}?connection=${connection}`;
}

/** The SAML SP metadata URL for a connection on the tenant's own host. */
export function samlSpMetadataUrl(
  base: string | null,
  connectionName: string | undefined,
): string {
  const connection = connectionName
    ? encodeURIComponent(connectionName)
    : "{connection}";
  return `${base ? trimSlash(base) : "https://{auth-domain}"}/samlp/metadata?connection=${connection}`;
}

/**
 * The tenant's own host, as the server picks it for links and callbacks: its
 * ready custom domain, else the host the admin reaches the tenant on (its
 * subdomain when the domain config uses tenant subdomains). `null` until
 * known or when neither is available.
 */
export function useTenantLoginBase(): {
  base: string | null;
  isPending: boolean;
} {
  const tenantId = useTenantId();
  const dataProvider = useDataProvider<AuthHeroDataProvider>();

  // Same query as the SCIM endpoints panel, so the two share one lookup.
  const customDomain = useQuery({
    queryKey: ["scim-endpoint", "custom-domain", tenantId],
    queryFn: async () => {
      try {
        return await resolveCustomBaseUrl(dataProvider);
      } catch {
        // No access to custom domains, or none configured.
        return null;
      }
    },
    enabled: !!tenantId,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  const fallback = tenantId ? getTokenBaseUrl(tenantId) : null;
  return {
    base: customDomain.data ?? fallback,
    isPending: !!tenantId && customDomain.isPending,
  };
}
