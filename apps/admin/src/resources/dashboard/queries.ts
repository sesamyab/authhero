import { useGetList, useGetOne } from "ra-core";

/**
 * The dashboard's shared reads. Each card asks for what it needs through
 * these, with the same parameters, so React Query sends one request per
 * resource however many cards use it, and a revisit shows the cached answer
 * while it refreshes.
 *
 * No retries: a failure here usually means a missing permission or a feature
 * that is not set up, and the cards then hide or say so rather than wait.
 */
export const DASHBOARD_QUERY_OPTIONS = { retry: false } as const;

/** The tenant's settings: default client, MFA factors, control plane flag. */
export function useTenantSettings() {
  return useGetOne<{
    id: string;
    default_client_id?: string;
    is_control_plane?: boolean;
    mfa?: unknown;
  }>("settings", { id: "settings" }, DASHBOARD_QUERY_OPTIONS);
}

/** Every client (the data provider loads them all and pages locally). */
export function useTenantClients() {
  return useGetList<{ id: string; client_id?: string; app_type?: string }>(
    "clients",
    {
      pagination: { page: 1, perPage: 100 },
      sort: { field: "id", order: "ASC" },
      filter: {},
    },
    DASHBOARD_QUERY_OPTIONS,
  );
}

/** The tenant's custom domains, primary first. */
export function useCustomDomains() {
  return useGetList<{
    id: string;
    domain?: string;
    status?: string;
    primary?: boolean;
  }>(
    "custom-domains",
    {
      pagination: { page: 1, perPage: 100 },
      sort: { field: "domain", order: "ASC" },
      filter: {},
    },
    DASHBOARD_QUERY_OPTIONS,
  );
}
