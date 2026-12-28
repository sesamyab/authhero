import { Tenant, Totals } from "../types";
import { ListParams } from "../types/ListParams";
import { CreateOptions } from "../types/ImportMetadata";

export interface CreateTenantParams {
  friendly_name: string;
  audience?: string;
  sender_name?: string;
  sender_email?: string | null;
  id?: string;
  session_lifetime?: number;
  idle_session_lifetime?: number;
  // Initial feature flags, e.g. from multi-tenancy `tenantDefaults` or the
  // new-tenant login version (#1741).
  flags?: Tenant["flags"];

  // Config inheritance: the tenant this one inherits published config from.
  parent_tenant_id?: string | null;
  config_sync?: "inherit-on-read" | "synced" | "detached" | null;

  // Rate limit tier of the tenant's management API calls.
  management_api_rate_limit?: string | null;

  // Deployment / provisioning. See `Tenant` for field semantics; included here
  // so the adapter can write the initial row atomically when a wfp tenant is
  // created.
  deployment_type?: "shared" | "wfp";
  provisioning_state?: "pending" | "ready" | "failed";
  provisioning_error?: string | null;
  provisioning_state_changed_at?: string;
  bundle_configuration?: string;
  worker_version?: string;
  database_version?: string;
  worker_script_name?: string;
  storage_kind?: "own_d1" | "existing_d1" | "shared_planetscale";
  d1_database_id?: string;
}

export interface TenantsDataAdapter {
  /**
   * Single source of truth for the new tenant id: `options.importMetadata.id`
   * takes precedence, then `params.id`, then a generated id. The tenant
   * importer relies on this by passing the *target* id via `params.id` and
   * leaving `importMetadata.id` unset, so an export always lands under the
   * requested tenant.
   */
  create(params: CreateTenantParams, options?: CreateOptions): Promise<Tenant>;
  get(id: string): Promise<Tenant | null>;
  list(params?: ListParams): Promise<{ tenants: Tenant[]; totals?: Totals }>;
  update(id: string, tenant: Partial<Tenant>): Promise<void>;
  remove(tenantId: string): Promise<boolean>;
}
