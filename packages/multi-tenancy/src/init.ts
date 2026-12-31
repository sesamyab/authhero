import {
  init,
  AuthHeroConfig,
  fetchAll,
  DataAdapters,
  Tenant,
  CreateTenantParams,
  type ExecuteTenantMemberRequestOptions,
  type TenantMembersBackend,
} from "authhero";
import { createSyncHooks, EntitySyncConfig } from "./hooks/sync";
import { createProvisioningHooks } from "./hooks";
import {
  chainSelfServiceHooks,
  createSelfServiceSignupHooks,
} from "./hooks/self-service-signup";
import {
  createInProcessDetach,
  createInProcessSyncConfig,
  createInlineExecutor,
  createInProcessMemberRequestStore,
  createOperationRecorder,
  enqueueTenantMemberRequest,
  enqueueTenantOperation,
  reconcileTenantMemberRequests,
  runDetachStep,
  runSyncDefaultsStep,
  runTenantMembersRequestStep,
} from "./operations";
import type {
  DetachConfigFn,
  ReconcileTenantMemberRequestsDeps,
  ReconcileTenantMemberRequestsResult,
  SyncConfigFn,
  TenantMemberRequestStore,
  TenantOperationExecutor,
} from "./operations";
import {
  createRolloutController,
  createRolloutWriteHooks,
  getConfigSyncStatus,
  verifyTenantConfig,
  type RecipientKeyIdResolver,
  type RolloutDeps,
} from "./rollouts";
import { createTenantsOpenAPIRouter } from "./routes";
import { createExecutorHookInheritance } from "./middleware/settings-inheritance";
import {
  buildResolver,
  createConfigSyncResolver,
  createProtectSyncedMiddleware,
  withRuntimeFallback,
  withSystemResourceServerInheritance,
} from "./middleware";
import type { ControlPlaneResolver } from "./middleware";
import type { InheritanceShadowOptions } from "./inheritance";
import {
  DatabaseIsolationConfig,
  MultiTenancyConfig,
  TenantDeploymentTypesConfig,
  TenantCreationLimitsConfig,
  TenantEntityHooks,
  TenantHookContext,
} from "./types";

/**
 * Control plane configuration for multi-tenancy.
 */
export interface ControlPlaneConfig {
  /**
   * The control plane tenant ID - the tenant that manages all other tenants.
   */
  tenantId: string;

  /**
   * The control plane client ID used for fallback client settings.
   * This client's configuration (web_origins, callbacks, etc.) will
   * be merged with child tenant clients at runtime.
   */
  clientId: string;
}

/**
 * Configuration for multi-tenant AuthHero initialization.
 */
export interface MultiTenantConfig extends Omit<
  AuthHeroConfig,
  "entityHooks" | "managementApiExtensions"
> {
  /**
   * Control plane configuration. If provided, enables:
   * - Runtime fallback for connections, clients, and tenant settings
   * - Organization-based access control for the tenants API
   * - Automatic organization creation when tenants are created
   */
  controlPlane?: ControlPlaneConfig;

  /**
   * Per-tenant database isolation. `onProvision` runs when a tenant is
   * created and `onDeprovision` when it is deleted. With `onProvision` set,
   * the default clients are seeded by it (in the tenant's own database)
   * rather than written to the control plane's.
   */
  databaseIsolation?: DatabaseIsolationConfig;

  /**
   * The deployment types new tenants may use. A cluster without a shared
   * database passes `{ allowed: ["wfp"] }`: creates then default to `wfp`,
   * a `shared` request is refused, and the admin UI hides the choice.
   * Unset allows both, with `shared` as the default.
   */
  deploymentTypes?: TenantDeploymentTypesConfig;

  /**
   * Limits on how many tenants a non-operator can create (a ceiling per user
   * and no second tenant while one is still provisioning). Operators are
   * exempt. Unset leaves creation unlimited.
   */
  tenantCreationLimits?: TenantCreationLimitsConfig;

  /**
   * Settings a new tenant starts with (MFA, attack protection, flags, ...),
   * copied once when it is created and the tenant's own after that. A value in
   * the create request wins. May be a function. Unset changes nothing.
   */
  tenantDefaults?: MultiTenancyConfig["tenantDefaults"];

  /**
   * The hostname a new tenant gets, with `{id}` standing for the tenant id,
   * e.g. `"{id}.auth.example.com"`. Served to the admin UI by
   * `GET /tenants/deployment-options` so the create form can show it. Unset,
   * the form shows no hostname.
   */
  tenantHostTemplate?: string;

  /**
   * The names of the Management API rate limit tiers you have set limits for,
   * e.g. `["standard"]`. Served to the admin UI by
   * `GET /tenants/deployment-options`, so an operator can pick one for a
   * tenant. It does not limit anything by itself, and unset, the admin UI does
   * not offer tiers.
   */
  managementApiRateLimitTiers?: string[];

  /**
   * Optional per-tenant override for runtime inheritance lookups
   * (connections, hooks, resource servers, email providers). When provided,
   * this resolver replaces `controlPlane` as the source for inheritance:
   * every wrapped adapter read passes the tenant being read, and the
   * resolver decides which control plane (if any) it inherits from.
   * Return `undefined` to opt a specific tenant out of inheritance.
   *
   * Access control, sync direction, and tenant management routing always
   * use the static `controlPlane.tenantId` and are not affected by this
   * resolver.
   *
   * @example
   * ```typescript
   * const INHERITANCE_OFF = new Set(["isolated_tenant_id"]);
   *
   * initMultiTenant({
   *   dataAdapter,
   *   controlPlane: { tenantId: "main", clientId: "default" },
   *   resolveControlPlane: ({ tenant_id }) =>
   *     INHERITANCE_OFF.has(tenant_id)
   *       ? undefined
   *       : { tenantId: "main", clientId: "default" },
   * });
   * ```
   */
  resolveControlPlane?: ControlPlaneResolver;

  /**
   * Shadow mode for config inheritance: compares the parent chain resolver
   * with read-time inheritance in the background and logs differences as log
   * type `cfgdiff`, queryable per tenant. Never affects a response.
   * `true` uses the defaults.
   *
   * @default false
   */
  inheritanceShadow?: boolean | InheritanceShadowOptions;

  /**
   * How the `sync-defaults` tenant operation reaches a tenant's database. The
   * default syncs tenants that share the control plane's database in-process
   * and refuses tenants with their own worker and database; pass a transport
   * (for example a dispatch push to the tenant worker) to reach those.
   */
  syncDefaults?: SyncConfigFn;

  /**
   * The same data adapter as `dataAdapter`, but the layer that returns secrets
   * as stored: ciphertext, not decrypted. Pass it when `dataAdapter` encrypts at
   * rest (for example `createEncryptedDataAdapterWithKeyRing`) and tenants are
   * synced.
   *
   * A sync copies secrets as stored, so the block it pushes, and the hash of that
   * block, are computed over ciphertext. The sync status (`expected_hash` and
   * `drifted`), `verify` and the fleet rollouts compute the same hash, and they
   * read through `dataAdapter` unless this is set. Through a decrypting layer the
   * hash covers plaintext instead, so it never equals the stored one and every
   * tenant looks drifted. Set it to the same layer the `syncDefaults` transport
   * reads through.
   *
   * Used only to build and hash config blocks, and for the in-process sync;
   * requests are still served through `dataAdapter`. Must carry the same
   * adapters as `dataAdapter` (tenant operations, rollouts, ...).
   *
   * @default `dataAdapter`
   */
  storedDataAdapter?: DataAdapters;

  /**
   * The id of the key each tenant with its own worker (`deployment_type: "wfp"`)
   * is sent secrets under. Pass it exactly when the `syncDefaults` transport has
   * `recipientEncryption`, and return the same id as its `getRecipientKey`. The
   * id is part of the hash a sync stores, so without it every such tenant looks
   * drifted, and with it a rotated key shows as drift until the next sync. When
   * it throws or returns no id, that tenant's sync fails without holding up the
   * others in a rollout.
   */
  recipientKeyId?: RecipientKeyIdResolver;

  /**
   * How the `detach` tenant operation reaches a tenant's database. The default
   * works on tenants that share the control plane's database, in-process, and
   * refuses tenants with their own worker and database.
   */
  detachTenant?: DetachConfigFn;

  /**
   * Carries out the team changes that tenants register as requests (issue
   * #1550) as `tenant-members-request` tenant operations, and answers the
   * request with the outcome. Needs the tenant operations adapters, and
   * returns `memberRequests` for the notify endpoint and the scheduled sweep.
   */
  tenantMemberRequests?: {
    /**
     * The control-plane team backend, built without a request in hand
     * (`createLocalTenantMembersBackend` bound to the control-plane database).
     */
    getBackend: () => TenantMembersBackend | Promise<TenantMembersBackend>;
    /**
     * How the requests are read and answered. The default reaches tenants that
     * share the control plane's database; pass a transport (for example a
     * dispatch push to the tenant worker) for tenants with their own database.
     */
    store?: TenantMemberRequestStore;
    /** Who may still ask. See `executeTenantMemberRequest`. */
    isRequesterAllowed?: ExecuteTenantMemberRequestOptions["isRequesterAllowed"];
  };

  /**
   * How long each isolate remembers a tenant's `config_sync` mode. The
   * isolates that did not handle the `PATCH` notice a flip within this time.
   * It does not cover a cached client bundle, which can keep serving what was
   * read under the old mode for up to 15 minutes. Lower it for a faster flip at the cost of
   * one more `tenants.get` per isolate and tenant per period.
   * @default 10000
   */
  configSyncCacheTtlMs?: number;

  /**
   * Starts the per-tenant operations of a fleet rollout. Defaults to the same
   * inline executor as `sync-defaults` requests; Workflows deployments pass
   * `createCloudflareWorkflowsExecutor(...)` so waves run durably.
   */
  rolloutExecutor?: TenantOperationExecutor;

  /**
   * Control which entities to sync from control plane to child tenants.
   * Set to `false` to disable all syncing.
   * @default { resourceServers: true, roles: true }
   */
  sync?:
    | {
        resourceServers?: boolean;
        roles?: boolean;
      }
    | false;

  /**
   * Let people who sign up on the control plane create their own tenant.
   * Once a user's email is verified they get a global role that carries only
   * `create:tenants` (never `read:tenants`, `delete:tenants` or
   * `admin:organizations`). Off by default. Needs `controlPlane`.
   *
   * It runs through the `onExecutePostUserRegistration` and
   * `onExecutePostUserUpdate` hooks, ahead of any you configure. The control
   * plane's admin client must put permissions in the access token (RBAC and
   * "add permissions to the access token").
   *
   * Existing users are not backfilled.
   */
  selfServiceSignup?: boolean | { roleName?: string };

  /**
   * Default permissions to grant when creating a tenant organization.
   * @default ["tenant:admin"]
   */
  defaultPermissions?: string[];

  /**
   * Whether to require organization match for tenant access.
   * @default false
   */
  requireOrganizationMatch?: boolean;

  /**
   * Additional management API extensions to mount.
   * The tenants router is automatically added.
   */
  managementApiExtensions?: AuthHeroConfig["managementApiExtensions"];

  /**
   * Additional entity hooks to merge with sync hooks.
   * Sync hooks will be called first, then your custom hooks.
   */
  entityHooks?: AuthHeroConfig["entityHooks"];

  /**
   * Custom function to get child tenant IDs.
   * By default, queries all tenants except the control plane.
   */
  getChildTenantIds?: () => Promise<string[]>;

  /**
   * Custom function to get adapters for a specific tenant.
   * By default, returns the main dataAdapter for all tenants.
   * Override this for per-tenant database isolation.
   */
  getAdapters?: (tenantId: string) => Promise<DataAdapters>;
}

/**
 * Result from initMultiTenant
 */
export interface MultiTenantResult {
  /** The configured Hono app */
  app: ReturnType<typeof init>["app"];
  /** The control plane tenant ID */
  controlPlaneTenantId: string;
  /**
   * What a scheduled handler needs to keep fleet rollouts moving, present when
   * the control plane carries the rollouts and tenant operations adapters:
   *
   * ```typescript
   * async scheduled(_event, env) {
   *   if (!rollouts) return;
   *   await reconcileConfigDrift(rollouts); // catches lost triggers
   *   await advanceRollouts(rollouts);      // starts the next wave
   * }
   * ```
   */
  rollouts?: RolloutDeps;
  /**
   * Present when `tenantMemberRequests` is configured and the control plane
   * carries the tenant operations adapters.
   *
   * ```typescript
   * // proxyControlPlane.tenantMembers.requests
   * onNotify: (_c, tenantId, requestId) =>
   *   memberRequests.enqueue(tenantId, requestId).then(() => {}),
   * // and in a scheduled handler, because a tenant worker cannot run a cron
   * await memberRequests.reconcile();
   * ```
   */
  memberRequests?: {
    /** Runs the request for a tenant, once however often it is called. */
    enqueue(
      tenantId: string,
      requestId: string,
    ): ReturnType<typeof enqueueTenantMemberRequest>;
    /** Finds requests that were never run, or whose run failed, and runs them. */
    reconcile(
      options?: Partial<
        Pick<
          ReconcileTenantMemberRequestsDeps,
          "tenantIds" | "graceMs" | "maxAttempts"
        >
      >,
    ): Promise<ReconcileTenantMemberRequestsResult>;
  };
}

/**
 * Initialize a multi-tenant AuthHero application with sensible defaults.
 *
 * This is the easiest way to set up multi-tenancy. It automatically:
 * - Creates sync hooks for resource servers and roles
 * - Mounts the tenants management API at `/tenants`
 * - Adds middleware to protect synced entities on child tenants
 * - Sets up organization-based access control (when controlPlane is configured)
 * - Wraps adapters with runtime fallback from control plane
 *
 * @param config - Multi-tenant configuration
 * @returns The configured app and control plane tenant ID
 *
 * @example Basic setup
 * ```typescript
 * import { initMultiTenant } from "@authhero/multi-tenancy";
 * import createAdapters from "@authhero/kysely-adapter";
 *
 * const dataAdapter = createAdapters(db);
 *
 * const { app } = initMultiTenant({
 *   dataAdapter,
 *   controlPlane: {
 *     tenantId: "main",
 *     clientId: "default",
 *   },
 * });
 *
 * export default app;
 * ```
 *
 * @example With customization
 * ```typescript
 * const { app } = initMultiTenant({
 *   dataAdapter,
 *   controlPlane: {
 *     tenantId: "main",
 *     clientId: "default",
 *   },
 *   sync: {
 *     resourceServers: true,
 *     roles: false, // Don't sync roles
 *   },
 *   defaultPermissions: ["tenant:admin", "tenant:read"],
 * });
 * ```
 *
 * @example Disable syncing entirely
 * ```typescript
 * const { app } = initMultiTenant({
 *   dataAdapter,
 *   controlPlane: {
 *     tenantId: "main",
 *     clientId: "default",
 *   },
 *   sync: false, // Each tenant manages their own entities
 * });
 * ```
 */
export function initMultiTenant(config: MultiTenantConfig): MultiTenantResult {
  const {
    dataAdapter: rawDataAdapter,
    controlPlane,
    controlPlane: {
      tenantId: controlPlaneTenantId = "control_plane",
      clientId: controlPlaneClientId,
    } = {},
    resolveControlPlane,
    databaseIsolation,
    deploymentTypes,
    tenantCreationLimits,
    tenantDefaults,
    tenantHostTemplate,
    managementApiRateLimitTiers,
    inheritanceShadow,
    syncDefaults,
    storedDataAdapter,
    recipientKeyId,
    detachTenant,
    tenantMemberRequests,
    rolloutExecutor,
    sync = { resourceServers: true, roles: true },
    defaultPermissions = ["tenant:admin"],
    requireOrganizationMatch = false,
    managementApiExtensions = [],
    entityHooks: customEntityHooks,
    selfServiceSignup,
    getChildTenantIds,
    getAdapters,
    ...restConfig
  } = config;

  if (resolveControlPlane && !controlPlane) {
    throw new Error(
      "initMultiTenant: `resolveControlPlane` requires `controlPlane` to be set. " +
        "The static `controlPlane.tenantId` is used for access control, sync direction, " +
        "and tenant management routing; the resolver only overrides per-tenant runtime " +
        "inheritance lookups on top of it.",
    );
  }

  // What builds and hashes config blocks: sync status, verify, fleet rollouts
  // and the in-process sync. It must read secrets the way the sync copies them
  // (as stored), which is not what `dataAdapter` does when it encrypts.
  const storedAdapter = storedDataAdapter ?? rawDataAdapter;

  // Wrap adapters with runtime fallback from control plane (only if controlPlane is configured)
  // - dataAdapter: Full fallback with secrets (for auth flows)
  // - managementDataAdapter: Raw adapter with multiTenancyConfig for access control (no fallback merging)
  let dataAdapter = rawDataAdapter;
  let managementDataAdapter = rawDataAdapter;
  let forgetConfigSyncMode: ((tenantId: string) => void) | undefined;

  if (controlPlane) {
    // One per-tenant `config_sync` resolver for the auth adapter, the
    // management adapter and the helpers that read `multiTenancyConfig`, so a
    // tenant in `synced` mode stops inheriting everywhere at once.
    const configSync = createConfigSyncResolver({
      base: buildResolver({
        controlPlaneTenantId,
        controlPlaneClientId,
        resolveControlPlane,
      }),
      getTenant: async (id) => (await rawDataAdapter.tenants.get(id)) ?? null,
      controlPlaneTenantId,
      ttlMs: config.configSyncCacheTtlMs,
    });

    forgetConfigSyncMode = (tenantId) => configSync.invalidate(tenantId);

    dataAdapter = withRuntimeFallback(rawDataAdapter, {
      controlPlaneTenantId,
      controlPlaneClientId,
      resolveControlPlane,
      inheritanceShadow,
      configSync,
    });

    // Management adapter gets is_system resource_server scope inheritance
    // but no connection/client/email-provider merging (no secret leakage)
    managementDataAdapter = {
      ...withSystemResourceServerInheritance(rawDataAdapter, {
        controlPlaneTenantId,
        resolveControlPlane: configSync.resolve,
      }),
      multiTenancyConfig: {
        controlPlaneTenantId,
        controlPlaneClientId,
        resolveControlPlane: configSync.resolve,
        ...createExecutorHookInheritance(rawDataAdapter, (tenant_id) =>
          configSync.resolve({ tenant_id }),
        ),
      },
    };
  }

  // Wire a default inline executor for tenant operations (issue #1026)
  // when the control plane carries the operations adapters and an upgrade
  // handler is configured. Downstream deployments can pass their own
  // `tenantOperationExecutor` (e.g. Cloudflare Workflows) to override.
  let tenantOperationExecutor = restConfig.tenantOperationExecutor;
  let inlineSyncExecutor: TenantOperationExecutor | undefined;
  let memberRequests: MultiTenantResult["memberRequests"];
  if (rawDataAdapter.tenantOperations && rawDataAdapter.tenantOperationEvents) {
    const stores = {
      tenantOperations: rawDataAdapter.tenantOperations,
      tenantOperationEvents: rawDataAdapter.tenantOperationEvents,
    };
    const tenantUpgrade = restConfig.tenantUpgrade;
    const recorder = createOperationRecorder(stores);
    // Tenants that share the control plane's database are synced in-process;
    // pass `syncDefaults` to reach tenants with their own database.
    const syncConfig =
      syncDefaults ??
      createInProcessSyncConfig(storedAdapter, {
        controlPlaneTenantId,
        resolveControlPlane,
      });
    const detach = detachTenant ?? createInProcessDetach(rawDataAdapter);
    const memberRequestStore: TenantMemberRequestStore | undefined =
      tenantMemberRequests
        ? (tenantMemberRequests.store ??
          createInProcessMemberRequestStore(rawDataAdapter))
        : undefined;
    const inlineExecutor = createInlineExecutor({
      stores,
      definitions: {
        detach: (operation) => [
          {
            name: "detach",
            run: () =>
              runDetachStep({
                operation,
                detachTenant: detach,
                recorder,
                // Another isolate notices within the mode cache time.
                onDetached: (id) => forgetConfigSyncMode?.(id),
              }),
          },
        ],
        ...(tenantUpgrade
          ? {
              upgrade: (operation) => [
                {
                  name: "upgrade",
                  async run() {
                    if (!operation.tenant_id) {
                      throw new Error("upgrade operations require a tenant_id");
                    }
                    await tenantUpgrade(operation.tenant_id);
                  },
                },
              ],
            }
          : {}),
        "sync-defaults": (operation) => [
          {
            name: "sync-defaults",
            run: () => runSyncDefaultsStep({ operation, syncConfig, recorder }),
          },
        ],
        ...(memberRequestStore && tenantMemberRequests
          ? {
              "tenant-members-request": (operation) => [
                {
                  name: "tenant-members-request",
                  run: () =>
                    runTenantMembersRequestStep({
                      operation,
                      store: memberRequestStore,
                      getBackend: tenantMemberRequests.getBackend,
                      recorder,
                      executeOptions: {
                        isRequesterAllowed:
                          tenantMemberRequests.isRequesterAllowed,
                      },
                    }),
                },
              ],
            }
          : {}),
      },
    });
    inlineSyncExecutor = inlineExecutor;
    if (memberRequestStore) {
      const deps = { stores, executor: inlineExecutor };
      memberRequests = {
        enqueue: (tenantId, requestId) =>
          enqueueTenantMemberRequest(deps, tenantId, requestId),
        reconcile: (options = {}) =>
          reconcileTenantMemberRequests({
            ...deps,
            store: memberRequestStore,
            tenantIds:
              options.tenantIds ??
              (async () =>
                (
                  await fetchAll<Tenant>(
                    (params) => rawDataAdapter.tenants.list(params),
                    "tenants",
                    { cursorField: "id", pageSize: 100, maxItems: -1 },
                  )
                )
                  .map((tenant) => tenant.id)
                  .filter((id) => id !== controlPlaneTenantId)),
            graceMs: options.graceMs,
            maxAttempts: options.maxAttempts,
          }),
      };
    }
    tenantOperationExecutor ??= {
      engine: inlineExecutor.engine,
      kinds: tenantUpgrade
        ? ["upgrade", "sync-defaults", "detach"]
        : ["sync-defaults", "detach"],
      enqueue: (params) =>
        enqueueTenantOperation(
          stores,
          inlineExecutor,
          { ...params, tenant_id: params.tenant_id },
          // A sync reports its outcome in the operation row, so a failed run
          // is returned (status "failed") rather than thrown.
          {
            returnFailed:
              params.kind === "sync-defaults" || params.kind === "detach",
          },
        ),
    };
  }

  // A configured feature that quietly does nothing is worse than a refusal to
  // start: the notify endpoint would then have nothing to hand requests to.
  if (tenantMemberRequests && !memberRequests) {
    throw new Error(
      "initMultiTenant: `tenantMemberRequests` requires the `tenantOperations` and " +
        "`tenantOperationEvents` adapters on the data adapter, which run the " +
        "`tenant-members-request` operation.",
    );
  }

  // Fleet rollouts of synced config (issue #1499): the controller behind
  // POST /rollouts, the deps a scheduled handler ticks, and the write trigger.
  const rolloutRunner = rolloutExecutor ?? inlineSyncExecutor;
  const rolloutDeps: RolloutDeps | undefined =
    rolloutRunner &&
    rawDataAdapter.rollouts &&
    rawDataAdapter.tenantOperations &&
    rawDataAdapter.tenantOperationEvents
      ? {
          adapters: storedAdapter,
          executor: rolloutRunner,
          controlPlaneTenantId,
          resolveControlPlane,
          recipientKeyId,
        }
      : undefined;
  const rolloutController = rolloutDeps
    ? createRolloutController(rolloutDeps)
    : undefined;
  const rolloutWriteHooks = rolloutDeps
    ? createRolloutWriteHooks(rolloutDeps, { logger: console })
    : undefined;

  // Determine sync settings
  const syncEnabled = sync !== false;
  const syncConfig = syncEnabled
    ? {
        resourceServers: sync.resourceServers ?? true,
        roles: sync.roles ?? true,
      }
    : { resourceServers: false, roles: false };

  // Create default getChildTenantIds if not provided
  const defaultGetChildTenantIds = async (): Promise<string[]> => {
    const allTenants = await fetchAll<Tenant>(
      (params) => dataAdapter.tenants.list(params),
      "tenants",
      { cursorField: "id", pageSize: 100, maxItems: -1 },
    );
    return allTenants
      .filter((t) => t.id !== controlPlaneTenantId)
      .map((t) => t.id);
  };

  // Create default getAdapters if not provided (single database for all tenants)
  const defaultGetAdapters = async (): Promise<DataAdapters> => dataAdapter;

  // Build sync hooks configuration
  const syncHooksConfig: EntitySyncConfig = {
    controlPlaneTenantId,
    getChildTenantIds: getChildTenantIds ?? defaultGetChildTenantIds,
    getAdapters: getAdapters ?? defaultGetAdapters,
    getControlPlaneAdapters: async () => dataAdapter,
    sync: syncConfig,
  };

  // Create sync hooks
  const { entityHooks: syncEntityHooks, tenantHooks } =
    createSyncHooks(syncHooksConfig);

  // Combine sync hooks with custom hooks using arrays
  // authhero will chain them with proper return value handling
  // Note: customEntityHooks already uses array format from AuthHeroConfig
  // Note: Connections are NOT synced - they use runtime fallback by strategy instead
  const entityHooks: AuthHeroConfig["entityHooks"] = {
    resourceServers: [
      syncEntityHooks.resourceServers,
      rolloutWriteHooks?.resourceServers,
      ...(customEntityHooks?.resourceServers ?? []),
    ],
    roles: [syncEntityHooks.roles, ...(customEntityHooks?.roles ?? [])],
    connections: [
      rolloutWriteHooks?.connections,
      ...(customEntityHooks?.connections ?? []),
    ],
    tenants: customEntityHooks?.tenants ?? [],
    rolePermissions: customEntityHooks?.rolePermissions ?? [],
    actions: [
      rolloutWriteHooks?.actions,
      ...(customEntityHooks?.actions ?? []),
    ],
    hooks: [rolloutWriteHooks?.hooks, ...(customEntityHooks?.hooks ?? [])],
    hookCode: [
      rolloutWriteHooks?.hookCode,
      ...(customEntityHooks?.hookCode ?? []),
    ],
  };

  // Create provisioning hooks for organization creation on tenant creation
  const provisioningHooks = createProvisioningHooks({
    accessControl: {
      controlPlaneTenantId,
      requireOrganizationMatch,
      defaultPermissions,
      provisionRoles: true,
    },
    databaseIsolation,
    tenantDefaults,
  });

  // Chain provisioning hooks (org creation) with sync hooks (entity syncing)
  const combinedTenantHooks: TenantEntityHooks = {
    async beforeCreate(
      ctx: TenantHookContext,
      params: CreateTenantParams,
    ): Promise<CreateTenantParams> {
      if (provisioningHooks.beforeCreate) {
        params = await provisioningHooks.beforeCreate(ctx, params);
      }
      if (tenantHooks.beforeCreate) {
        params = await tenantHooks.beforeCreate(ctx, params);
      }
      return params;
    },
    async afterCreate(ctx: TenantHookContext, tenant: Tenant): Promise<void> {
      await provisioningHooks.afterCreate?.(ctx, tenant);
      // A `wfp` tenant has its own database and is seeded through
      // `onProvision`. With the default `getAdapters`, this sync writes through
      // the control plane's adapters, so it would only leave resource servers
      // and roles in the control plane's database under the tenant's id, where
      // nothing reads them. A `shared` tenant lives in this database, so it
      // keeps the sync.
      const hasOwnDatabase =
        !!databaseIsolation?.onProvision && tenant.deployment_type === "wfp";
      if (!hasOwnDatabase) {
        await tenantHooks.afterCreate?.(ctx, tenant);
      }
    },
    async beforeDelete(
      ctx: TenantHookContext,
      tenantId: string,
    ): Promise<void> {
      await provisioningHooks.beforeDelete?.(ctx, tenantId);
      await tenantHooks.beforeDelete?.(ctx, tenantId);
    },
  };

  // Create tenants router
  const tenantsRouter = createTenantsOpenAPIRouter(
    {
      accessControl: {
        controlPlaneTenantId,
        requireOrganizationMatch,
        defaultPermissions,
      },
      deploymentTypes,
      tenantCreationLimits,
      tenantHostTemplate,
      managementApiRateLimitTiers,
      onConfigSyncChange: (tenantId) => forgetConfigSyncMode?.(tenantId),
      configSyncStatus: (tenantId) =>
        getConfigSyncStatus(
          {
            adapters: storedAdapter,
            controlPlaneTenantId,
            resolveControlPlane,
            recipientKeyId,
          },
          tenantId,
        ),
      // A synced tenant is checked with a sync dry run: the host's
      // `syncDefaults` reaches tenants with their own database, the in-process
      // sync the rest.
      verifyConfigSync: (tenantId) =>
        verifyTenantConfig(
          {
            adapters: storedAdapter,
            controlPlaneTenantId,
            resolveControlPlane,
            syncConfig:
              syncDefaults ??
              createInProcessSyncConfig(storedAdapter, {
                controlPlaneTenantId,
                resolveControlPlane,
              }),
          },
          tenantId,
        ),
    },
    { tenants: combinedTenantHooks },
  );

  if (selfServiceSignup && !controlPlane) {
    throw new Error(
      "initMultiTenant: `selfServiceSignup` requires `controlPlane` to be set. " +
        "Only sign-ups on the control plane get the tenant creator role.",
    );
  }
  const hooks = selfServiceSignup
    ? chainSelfServiceHooks(
        restConfig.hooks,
        createSelfServiceSignupHooks({
          controlPlaneTenantId,
          roleName:
            typeof selfServiceSignup === "object"
              ? selfServiceSignup.roleName
              : undefined,
        }),
      )
    : restConfig.hooks;

  // Initialize AuthHero
  const { app } = init({
    dataAdapter,
    managementDataAdapter,
    ...restConfig,
    ...(hooks ? { hooks } : {}),
    tenantOperationExecutor,
    ...(rolloutController ? { rolloutController } : {}),
    entityHooks,
    managementApiExtensions: [
      ...managementApiExtensions,
      { path: "/tenants", router: tenantsRouter, controlPlane: true },
    ],
    // Child tenants must not modify entities synced from the control plane.
    // This has to run inside the management API (after auth, before the
    // routes): middleware added to `app` after init() never runs for the
    // already-mounted management routes.
    managementApiMiddleware: [
      ...(restConfig.managementApiMiddleware ?? []),
      ...(syncEnabled
        ? [createProtectSyncedMiddleware({ controlPlaneTenantId })]
        : []),
    ],
  });

  return {
    app,
    controlPlaneTenantId,
    rollouts: rolloutDeps,
    memberRequests,
  };
}
