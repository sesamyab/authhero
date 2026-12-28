import { CreateTenantParams, DataAdapters, Tenant } from "authhero";
import { Context } from "hono";
import type { StepReporter } from "./operations/types";
import type { ConfigSyncStatus } from "./rollouts/status";
import type { ConfigSyncVerification } from "./rollouts/verify";

/**
 * Bindings type from authhero core - simplified version for this package
 */
export interface MultiTenancyBindings {
  data: DataAdapters;
  [key: string]: unknown;
}

/**
 * Variables type from authhero core - simplified version for this package
 */
export interface MultiTenancyVariables {
  /** The request's adapter stack, set by authhero (see `getRequestData`). */
  data?: DataAdapters;
  /**
   * Raw per-tenant adapter installed by `createDatabaseMiddleware`; authhero
   * composes its per-request stack on top of it.
   */
  baseData?: DataAdapters;
  tenant_id: string;
  organization_id?: string;
  org_name?: string;
  user?: { sub: string; tenant_id: string };
  [key: string]: unknown;
}

/**
 * Context type for multi-tenancy operations
 */
export type MultiTenancyContext = Context<{
  Bindings: MultiTenancyBindings;
  Variables: MultiTenancyVariables;
}>;

/**
 * Configuration for organization-based tenant access control.
 *
 * This enables a model where:
 * - A "control plane" tenant manages all other tenants
 * - Organizations on the control plane correspond to child tenants
 * - Tokens with an org claim can access the matching tenant
 * - Tokens without an org claim can only access the control plane
 */
export interface AccessControlConfig {
  /**
   * The control plane tenant ID.
   * This is the tenant that manages all other tenants.
   * Tokens without an organization claim can access this tenant.
   */
  controlPlaneTenantId: string;

  /**
   * If true, tokens must have an organization claim matching the target tenant ID
   * (except for control plane access where no org is required).
   * @default true
   */
  requireOrganizationMatch?: boolean;

  /**
   * Permissions to automatically grant when creating an organization
   * for a new tenant on the control plane.
   * @example ["tenant:admin", "tenant:read", "tenant:write"]
   */
  defaultPermissions?: string[];

  /**
   * Roles to automatically assign to the organization when created.
   * These roles should exist on the control plane.
   */
  defaultRoles?: string[];

  /**
   * The issuer URL used to construct the Management API identifier.
   * If provided, a "Tenant Admin" role will be created with all Management API
   * permissions, and the user creating a new tenant will be assigned this role.
   * @example "https://auth.example.com/"
   */
  issuer?: string;

  /**
   * The name of the admin role to create/use for tenant administrators.
   * This role will have full Management API permissions.
   * @default "Tenant Admin"
   */
  adminRoleName?: string;

  /**
   * Description for the admin role.
   * @default "Full access to all tenant management operations"
   */
  adminRoleDescription?: string;

  /**
   * If true, the user creating a tenant will be added to the organization
   * and assigned the admin role.
   * @default true
   */
  addCreatorToOrganization?: boolean;

  /**
   * Create and assign the tenant roles even when no `issuer` is set.
   * `initMultiTenant` turns this on; `setupMultiTenancy` keeps the older rule
   * that roles are only created when `issuer` is set.
   *
   * Both roles (admin and owner) are kept up to date by adding the scopes they
   * lack every time a tenant is created, under whatever name they have.
   * Nothing is ever removed, so a scope an operator took off one of them on
   * purpose (say `delete:tenants` off the admin role) is added back on the next
   * tenant creation, and renaming a role changes nothing about that.
   * Provisioning never adds the operator-only scopes to the owner role, but it
   * removes nothing either: an owner role that already carries operator-only
   * scopes (put there by an operator, or by a role of that name that existed
   * before) keeps them and hands them to every owner. The owner scope list is
   * what provisioning adds, not a ceiling.
   */
  provisionRoles?: boolean;

  /**
   * Name of the role a creator gets in their tenant unless they already hold
   * the operator scopes globally (then they get the admin role). It carries
   * every management scope except the operator-only ones (creating or deleting
   * tenants, `admin:organizations`, rollouts, tenant operations). Those are the
   * scopes provisioning adds; it does not remove permissions already on a role
   * of that name.
   * @default "Tenant Owner"
   */
  ownerRoleName?: string;

  /**
   * Description for the owner role.
   * @default "Manages the tenant's own configuration, users and applications"
   */
  ownerRoleDescription?: string;
}

/**
 * How a tenant is hosted: `shared` runs in the control plane's worker and
 * database, `wfp` gets its own dispatch worker and D1 database.
 */
export type TenantDeploymentType = "shared" | "wfp";

/**
 * Which deployment types this cluster can host. A cluster without a shared
 * database (no PlanetScale) allows only `wfp`.
 */
export interface TenantDeploymentTypesConfig {
  /** The deployment types a new tenant may be created with. Must not be empty. */
  allowed: TenantDeploymentType[];
  /**
   * Used when a create request leaves `deployment_type` out.
   * @default the first entry of `allowed`
   */
  default?: TenantDeploymentType;
}

/**
 * Configuration for per-tenant database isolation.
 *
 * This enables scenarios where each tenant has its own database instance,
 * providing complete data isolation between tenants.
 */
export interface DatabaseIsolationConfig {
  /**
   * Factory function to get or create DataAdapters for a specific tenant.
   * This is called on each request to resolve the correct database connection.
   *
   * @param tenantId - The tenant ID to get adapters for
   * @returns DataAdapters configured for the tenant's database
   *
   * @example
   * ```typescript
   * getAdapters: async (tenantId) => {
   *   const db = await getTenantD1Binding(tenantId);
   *   return createD1Adapter(db);
   * }
   * ```
   */
  getAdapters: (tenantId: string) => Promise<DataAdapters>;

  /**
   * Called when a new tenant is created to provision its database.
   * Use this to run migrations, seed data, etc.
   *
   * @param tenantId - The ID of the newly created tenant
   *
   * When the control plane carries the tenant-operations adapters, the
   * hook receives an optional `StepReporter` — call it at step boundaries
   * to surface per-step events in the operation history (issue #1026).
   * Implementations may ignore it; a single coarse step is recorded then.
   *
   * @example
   * ```typescript
   * onProvision: async (tenantId) => {
   *   await createD1Database(tenantId);
   *   await runMigrations(tenantId);
   *   await seedDefaultData(tenantId);
   * }
   * ```
   */
  onProvision?: (tenantId: string, report?: StepReporter) => Promise<void>;

  /**
   * Whether `afterCreate` wraps `onProvision` in
   * `runRecordedTenantOperation` (default true). Set to `false` when the
   * hook manages its own operation rows — e.g.
   * `createWfpWorkflowProvisioningHook`, whose durable workflow creates
   * and finalizes the operation itself; the wrapper would otherwise write
   * a second, immediately-"succeeded" row for a run that is still in
   * flight on the engine.
   */
  recordProvisionOperations?: boolean;

  /**
   * Called when a tenant is being deleted to cleanup its database.
   * Use this to delete the database, backup data, etc.
   *
   * @param tenantId - The ID of the tenant being deleted
   */
  onDeprovision?: (tenantId: string) => Promise<void>;
}

/**
 * Configuration for subdomain-based tenant routing.
 *
 * This enables using subdomains to route requests to different tenants,
 * where the subdomain matches an organization ID on the control plane.
 */
export interface SubdomainRoutingConfig {
  /**
   * The base domain for subdomain routing.
   * @example "auth.example.com"
   */
  baseDomain: string;

  /**
   * If true, use organizations to resolve subdomains to tenants.
   * The subdomain will be matched against organization IDs on the control plane.
   * @default true
   */
  useOrganizations?: boolean;

  /**
   * Custom function to resolve a subdomain to a tenant ID.
   * If provided, this takes precedence over organization-based resolution.
   */
  resolveSubdomain?: (subdomain: string) => Promise<string | null>;

  /**
   * Subdomains that should not be resolved (e.g., "www", "api", "admin").
   */
  reservedSubdomains?: string[];
}

/**
 * Full multi-tenancy configuration.
 *
 * Each feature can be enabled independently, allowing you to use only
 * the parts you need:
 *
 * - **accessControl**: Organization-based tenant access validation
 * - **databaseIsolation**: Per-tenant database instances
 * - **subdomainRouting**: Route requests via subdomains
 */
export interface TenantCreationLimitsConfig {
  /**
   * The most tenants one non-operator user may own (those whose organization
   * they belong to with the owner role). A number, `null` for unlimited, or a
   * function so a plan can decide per user. An operator can override it for one
   * user with `app_metadata.tenant_limit` (a number, or `"unlimited"`).
   * Unset means no cap.
   */
  perUser?:
    | number
    | null
    | ((user: { user_id: string }) => number | null | Promise<number | null>);
  /**
   * Refuse a new tenant while the user has one still `pending` provisioning.
   * @default true
   */
  blockWhilePending?: boolean;
}

/**
 * Settings a new tenant starts with. These are the tenant row's own settings
 * (MFA, attack protection, flags, sessions and so on), not identity or sync
 * fields, which a default may never set.
 */
export type TenantDefaults = Partial<
  Omit<
    CreateTenantParams,
    | "id"
    | "friendly_name"
    | "audience"
    | "parent_tenant_id"
    | "config_sync"
    | "config_sync_hash"
    | "config_synced_at"
    | "database_version"
  >
>;

export interface MultiTenancyConfig {
  /**
   * Settings copied onto a new tenant when it is created, then the tenant's
   * own: a later change to the defaults does not reach existing tenants, and
   * the tenant can change every one of them except the operator's
   * `management_api_rate_limit`. A value in the create request wins over the
   * default. May be a function, so a plan can decide the values.
   * Unset leaves creation as it was.
   */
  tenantDefaults?:
    | TenantDefaults
    | ((
        params: CreateTenantParams,
        ctx: TenantHookContext,
      ) => TenantDefaults | Promise<TenantDefaults>);

  /**
   * Limits on how many tenants a non-operator can create. Operators (callers
   * with `delete:tenants`, `admin:organizations`, `create:tenant_operations`
   * or `create:rollouts`) are exempt. Unset leaves tenant creation unlimited.
   */
  tenantCreationLimits?: TenantCreationLimitsConfig;

  /**
   * Organization-based access control configuration.
   * Links organizations on the control plane to tenant access.
   */
  accessControl?: AccessControlConfig;

  /**
   * Per-tenant database isolation configuration.
   */
  databaseIsolation?: DatabaseIsolationConfig;

  /**
   * Subdomain-based tenant routing configuration.
   */
  subdomainRouting?: SubdomainRoutingConfig;

  /**
   * The deployment types new tenants may use, served to the admin UI by
   * `GET /tenants/deployment-options`. Unset allows `shared` and `wfp`, with
   * `shared` as the default.
   */
  deploymentTypes?: TenantDeploymentTypesConfig;

  /**
   * The hostname a new tenant gets, with `{id}` for the tenant id. Served by
   * `GET /tenants/deployment-options` as `tenant_host_template`.
   */
  tenantHostTemplate?: string;

  /**
   * The Management API rate limit tiers that have limits. Served by
   * `GET /tenants/deployment-options` as `management_api_rate_limit_tiers`.
   */
  managementApiRateLimitTiers?: string[];

  /**
   * Reads a tenant's config sync status for `GET /tenants/{id}/config-sync`.
   * Supplied by `initMultiTenant`; the route is not mounted without it.
   */
  configSyncStatus?: (tenantId: string) => Promise<ConfigSyncStatus | null>;

  /**
   * Compares a tenant's config with what its parents publish, for
   * `GET /tenants/{id}/config-sync/verify`. Supplied by `initMultiTenant`; the
   * route is not mounted without it.
   */
  verifyConfigSync?: (
    tenantId: string,
  ) => Promise<ConfigSyncVerification | null>;

  /**
   * Called after a tenant is created or its `config_sync` mode is changed, so
   * the sync mode the runtime remembers for it is dropped. Other isolates still
   * take up to the resolver's TTL (`configSyncCacheTtlMs`, 10 s by default) to
   * notice. Supplied by `initMultiTenant`.
   */
  onConfigSyncChange?: (tenantId: string) => void;
}

// ============================================================================
// Tenant Entity Hooks (consistent with EntityHooks pattern in authhero)
// ============================================================================

/**
 * Context passed to tenant entity hooks.
 * Similar to EntityHookContext in authhero, but without tenantId
 * since tenants are the top-level entity.
 */
export interface TenantHookContext {
  /** Data adapters for database operations */
  adapters: DataAdapters;
  /** The Hono request context (optional, not available in all scenarios) */
  ctx?: MultiTenancyContext;
}

/**
 * CRUD hooks for tenant lifecycle events.
 *
 * This follows the same pattern as EntityHooks in authhero core,
 * providing before/after hooks for create, update, and delete operations.
 *
 * @example
 * ```typescript
 * const tenantHooks: TenantEntityHooks = {
 *   afterCreate: async (ctx, tenant) => {
 *     // Copy resource servers from the control plane
 *     await syncResourceServersToNewTenant(ctx, tenant);
 *   },
 *   beforeDelete: async (ctx, tenantId) => {
 *     // Clean up tenant resources
 *     await cleanupTenantResources(ctx, tenantId);
 *   },
 * };
 * ```
 */
export interface TenantEntityHooks {
  /** Called before a tenant is created. Can modify the input data. */
  beforeCreate?: (
    ctx: TenantHookContext,
    data: CreateTenantParams,
  ) => Promise<CreateTenantParams>;

  /** Called after a tenant is created */
  afterCreate?: (ctx: TenantHookContext, tenant: Tenant) => Promise<void>;

  /** Called before a tenant is updated. Can modify the update data. */
  beforeUpdate?: (
    ctx: TenantHookContext,
    tenantId: string,
    data: Partial<Tenant>,
  ) => Promise<Partial<Tenant>>;

  /** Called after a tenant is updated */
  afterUpdate?: (ctx: TenantHookContext, tenant: Tenant) => Promise<void>;

  /** Called before a tenant is deleted */
  beforeDelete?: (ctx: TenantHookContext, tenantId: string) => Promise<void>;

  /** Called after a tenant is deleted */
  afterDelete?: (ctx: TenantHookContext, tenantId: string) => Promise<void>;
}

/**
 * Hooks interface for multi-tenancy events.
 * These hooks are called during tenant lifecycle events.
 */
export interface MultiTenancyHooks {
  /**
   * Validate if a token/request can access a specific tenant.
   * Return true to allow access, false to deny.
   *
   * @param ctx - The Hono context
   * @param targetTenantId - The tenant ID being accessed
   * @returns true if access is allowed, false otherwise
   */
  onTenantAccessValidation?: (
    ctx: MultiTenancyContext,
    targetTenantId: string,
  ) => Promise<boolean>;

  /**
   * Entity hooks for tenant CRUD operations.
   * Follows the same pattern as EntityHooks in authhero core.
   *
   * Use these for:
   * - Syncing resource servers to new tenants (afterCreate)
   * - Cleaning up resources before deletion (beforeDelete)
   * - Audit logging
   */
  tenants?: TenantEntityHooks;

  /**
   * Resolve data adapters for a specific tenant.
   * Use for multi-database setups where each tenant has its own DB.
   *
   * @param tenantId - The tenant ID to resolve adapters for
   * @returns DataAdapters for the tenant, or undefined to use default
   */
  resolveDataAdapters?: (tenantId: string) => Promise<DataAdapters | undefined>;
}

/**
 * Result of tenant creation including any provisioned resources.
 */
export interface TenantCreateResult {
  tenant: Tenant;
  organization?: {
    id: string;
    name: string;
  };
  databaseProvisioned?: boolean;
}

/**
 * Options for listing tenants.
 */
export interface ListTenantsOptions {
  page?: number;
  per_page?: number;
  include_totals?: boolean;
  q?: string;
}

/**
 * Token payload with organization claim.
 */
export interface TokenWithOrg {
  sub: string;
  org_id?: string;
  permissions?: string[];
  [key: string]: unknown;
}
