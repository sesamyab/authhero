import { useDataProvider } from "ra-core";
import { useQuery } from "@tanstack/react-query";
import { useTenantId } from "@/TenantContext";
import type { AuthHeroDataProvider } from "@/auth0DataProvider";
import { resolveApiBase } from "@/dataProvider";
import { isSingleTenantForDomain } from "@/authProvider";
import {
  formatDomain,
  getSelectedDomainFromStorage,
} from "@/utils/domainUtils";
import { getConfigValue } from "@/utils/runtimeConfig";
import {
  getTokenBaseUrl,
  resolveCustomBaseUrl,
} from "@/resources/clients/login-button";
import {
  selectScimEndpoints,
  type ScimEndpoint,
  type TenantBase,
} from "./scim-support";

export type { ScimEndpoint } from "./scim-support";

export interface ScimEndpoints {
  endpoints: ScimEndpoint[];
  /**
   * True when no endpoint names the tenant in its host and the server hosts
   * more than one tenant. An identity provider can't send the `tenant-id`
   * header the admin uses, so such a URL would not reach this tenant.
   */
  tenantUnresolvable: boolean;
  isPending: boolean;
}

/**
 * Where the server finds the tenant of a request it receives on `base`, the
 * way the SCIM routes see it: a tenant subdomain or a custom domain names the
 * tenant, the shared API host does not.
 */
export function classifyTenantBase(tenantId: string): TenantBase {
  const domain = getConfigValue("domain") || getSelectedDomainFromStorage();
  const url = getTokenBaseUrl(tenantId);
  const shared = resolveApiBase(domain || undefined).replace(/\/+$/, "");
  return {
    url,
    source: url && url !== shared ? "tenant_host" : "shared_host",
    singleTenant: domain
      ? isSingleTenantForDomain(formatDomain(domain))
      : false,
  };
}

/**
 * The SCIM base URLs to give the identity provider: the tenant's ready custom
 * domain first (what its users already see), then the host the admin reaches
 * the tenant on when that host resolves the tenant by itself. The server
 * builds its own links from the request's origin, so any of them works.
 */
export function useScimEndpoints(connectionId: string): ScimEndpoints {
  const tenantId = useTenantId();
  const dataProvider = useDataProvider<AuthHeroDataProvider>();

  const customDomain = useQuery({
    queryKey: ["scim-endpoint", "custom-domain", tenantId],
    queryFn: async () => {
      try {
        return await resolveCustomBaseUrl(dataProvider);
      } catch {
        // No access to custom domains, or none configured: use the tenant host.
        return null;
      }
    },
    enabled: !!tenantId,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  const base = tenantId ? classifyTenantBase(tenantId) : null;
  const endpoints = selectScimEndpoints(connectionId, customDomain.data, base);

  return {
    endpoints,
    tenantUnresolvable:
      !customDomain.isPending &&
      !customDomain.data &&
      base?.source === "shared_host" &&
      !base.singleTenant,
    isPending: !!tenantId && customDomain.isPending,
  };
}
