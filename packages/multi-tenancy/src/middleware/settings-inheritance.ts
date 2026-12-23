import {
  DataAdapters,
  Connection,
  Client,
  Hook,
  ResourceServer,
  ResourceServerScope,
  connectionSchema,
  connectionOptionsSchema,
  fetchAll,
} from "authhero";
import {
  InheritanceShadowOptions,
  createShadowReporter,
} from "../inheritance/report";
import { isInheritableHook } from "../inheritance/scope";
import { syncedRowId } from "../rollout/resolved-sync";
import {
  resolveInheritedBranding,
  resolveInheritedTheme,
  sharesBranding,
} from "authhero";
import {
  ConfigSyncResolver,
  createConfigSyncResolver,
} from "./config-sync-mode";

/**
 * The options a `google-apps` connection may get from a parent tenant when the
 * parent decides all options (`override` is `none` or `secrets`). An
 * administrator's tokens give access to the directory of the parent's own
 * customer, so they never go to another tenant.
 */
export function withoutDirectoryAccess({
  strategy,
  options,
}: Connection): Connection["options"] {
  if (strategy !== "google-apps" || !options) return options;
  const {
    api_enable_users: _apiEnableUsers,
    api_enable_groups: _apiEnableGroups,
    admin_access_token: _adminAccessToken,
    admin_access_token_expiresin: _adminAccessTokenExpiresin,
    admin_refresh_token: _adminRefreshToken,
    ...shared
  } = options;
  return shared;
}

/**
 * The options a connection falls back to when it doesn't set them itself. A
 * Google client can be shared, but the domains of a `google-apps` connection
 * say whose employees can sign in: inherited aliases would let the parent's
 * into every tenant. Enforcing a domain, and letting plus-addresses skip it in
 * home realm discovery, is each tenant's own choice as well.
 */
export function fallbackConnectionOptions(
  parent: Connection,
): Connection["options"] {
  const options = withoutDirectoryAccess(parent);
  if (parent.strategy !== "google-apps" || !options) return options;
  const {
    domain: _domain,
    tenant_domain: _tenantDomain,
    domain_aliases: _domainAliases,
    enforced_domains: _enforcedDomains,
    hrd_skip_plus_addresses: _hrdSkipPlusAddresses,
    ...shared
  } = options;
  return shared;
}

/**
 * Merges a connection with control plane fallback options.
 */
export function mergeConnectionWithFallback(
  connection: Connection,
  controlPlaneConnections: Connection[],
): Connection {
  // Match by strategy - allows tenants to use "google" strategy
  // and inherit OAuth credentials from control plane
  const controlPlaneConnection = controlPlaneConnections.find(
    (c) => c.strategy === connection.strategy,
  );

  if (!controlPlaneConnection?.options) {
    return connection;
  }

  const mergedConnection = connectionSchema.passthrough().parse({
    ...controlPlaneConnection,
    ...connection,
  });

  // Merge options with fallback - control plane options provide defaults,
  // tenant's own options override them
  mergedConnection.options = connectionOptionsSchema.passthrough().parse({
    ...fallbackConnectionOptions(controlPlaneConnection),
    ...connection.options,
  });

  return mergedConnection;
}

/**
 * Merges URL arrays from control plane client, deduplicating values.
 */
function mergeUrlArrays(
  tenantUrls: string[] | undefined,
  controlPlaneUrls: string[] | undefined,
): string[] {
  const combined = [...(controlPlaneUrls || []), ...(tenantUrls || [])];
  // Deduplicate while preserving order (tenant URLs take precedence)
  return [...new Set(combined)];
}

/**
 * Merges resource server scopes with control plane fallback.
 * Tenant-specific scopes override control plane scopes with the same value.
 */
export function mergeResourceServerScopes(
  tenantScopes: ResourceServerScope[] | undefined,
  controlPlaneScopes: ResourceServerScope[] | undefined,
): ResourceServerScope[] {
  if (!controlPlaneScopes?.length) {
    return tenantScopes || [];
  }
  if (!tenantScopes?.length) {
    return controlPlaneScopes;
  }

  // Create a map with control plane scopes as base
  const scopeMap = new Map<string, ResourceServerScope>();
  for (const scope of controlPlaneScopes) {
    scopeMap.set(scope.value, scope);
  }
  // Tenant scopes override control plane scopes with the same value
  for (const scope of tenantScopes) {
    scopeMap.set(scope.value, scope);
  }

  return Array.from(scopeMap.values());
}

/**
 * Merges a resource server with control plane fallback scopes.
 */
export function mergeResourceServerWithFallback(
  resourceServer: ResourceServer,
  controlPlaneResourceServer: ResourceServer | null,
): ResourceServer {
  if (!controlPlaneResourceServer) {
    return resourceServer;
  }

  return {
    ...resourceServer,
    scopes: mergeResourceServerScopes(
      resourceServer.scopes,
      controlPlaneResourceServer.scopes,
    ),
  };
}

/**
 * Merges a client with control plane fallback URLs.
 *
 * Returns a new Client whose callbacks, web_origins, allowed_logout_urls and
 * allowed_origins include both the tenant client's own values and the control
 * plane client's values (deduplicated, tenant values take precedence). Other
 * fields are taken verbatim from the tenant client.
 *
 * This is intended for runtime auth flows (e.g. `/authorize`, token issuance)
 * that need to accept the control plane's URLs. Storage reads (management API,
 * DCR) must NOT use this — the merged URLs would be written back on update.
 */
export function mergeClientWithFallback(
  client: Client,
  controlPlaneClient: Client | null,
): Client {
  if (!controlPlaneClient) {
    return client;
  }

  return {
    ...client,
    callbacks: mergeUrlArrays(client.callbacks, controlPlaneClient.callbacks),
    web_origins: mergeUrlArrays(
      client.web_origins,
      controlPlaneClient.web_origins,
    ),
    allowed_logout_urls: mergeUrlArrays(
      client.allowed_logout_urls,
      controlPlaneClient.allowed_logout_urls,
    ),
    allowed_origins: mergeUrlArrays(
      client.allowed_origins,
      controlPlaneClient.allowed_origins,
    ),
  };
}

/**
 * Resolved inheritance target for a single tenant. `undefined` means the
 * tenant opts out of inheritance entirely.
 */
export type ResolvedControlPlane =
  | { tenantId: string; clientId?: string }
  | undefined;

/**
 * Per-tenant resolver for the inheritance control plane. Receives the
 * tenant currently being read and returns which control plane it should
 * inherit from, or `undefined` to disable inheritance for that tenant.
 *
 * Mirrors the shape of `SigningKeyModeResolver` in authhero so callers can
 * write `({ tenant_id }) => DISABLED.has(tenant_id) ? undefined : {...}`.
 */
export type ControlPlaneResolver = (params: {
  tenant_id: string;
}) => ResolvedControlPlane | Promise<ResolvedControlPlane>;

/**
 * Builds a single resolver from either a static `{tenantId, clientId}` pair
 * or a user-supplied resolver. The user-supplied resolver, when present,
 * fully replaces the static fallback — that's the lever a caller uses to
 * disable inheritance for individual tenants by returning `undefined`.
 */
export function buildResolver(config: {
  controlPlaneTenantId?: string;
  controlPlaneClientId?: string;
  resolveControlPlane?: ControlPlaneResolver;
}): (tenantId: string) => Promise<ResolvedControlPlane> {
  const { controlPlaneTenantId, controlPlaneClientId, resolveControlPlane } =
    config;

  if (resolveControlPlane) {
    return async (tenantId) => resolveControlPlane({ tenant_id: tenantId });
  }

  if (!controlPlaneTenantId) {
    return async () => undefined;
  }

  const staticResult: ResolvedControlPlane = {
    tenantId: controlPlaneTenantId,
    clientId: controlPlaneClientId,
  };
  return async () => staticResult;
}

/**
 * Wraps resourceServers adapter methods with is_system-gated scope inheritance.
 * Only resource_servers with is_system === true get scopes merged from the
 * control plane counterpart (looked up by id, since sync preserves the id).
 */
function wrapResourceServersWithSystemInheritance(
  baseAdapters: DataAdapters,
  resolve: (tenantId: string) => Promise<ResolvedControlPlane>,
): DataAdapters["resourceServers"] {
  return {
    ...baseAdapters.resourceServers,

    get: async (
      tenantId: string,
      id: string,
    ): Promise<ResourceServer | null> => {
      const resourceServer = await baseAdapters.resourceServers.get(
        tenantId,
        id,
      );
      if (!resourceServer) {
        return resourceServer;
      }

      const cp = await resolve(tenantId);
      if (!cp || tenantId === cp.tenantId) {
        return resourceServer;
      }

      if (!resourceServer.is_system) {
        return resourceServer;
      }

      const controlPlaneResourceServer = await baseAdapters.resourceServers.get(
        cp.tenantId,
        id,
      );

      return mergeResourceServerWithFallback(
        resourceServer,
        controlPlaneResourceServer,
      );
    },

    list: async (tenantId: string, params?) => {
      const result = await baseAdapters.resourceServers.list(tenantId, params);

      const cp = await resolve(tenantId);
      if (!cp || tenantId === cp.tenantId) {
        return result;
      }

      const cpTenantId = cp.tenantId;
      const systemIds = result.resource_servers
        .filter((rs): rs is ResourceServer & { id: string } =>
          Boolean(rs.is_system && rs.id),
        )
        .map((rs) => rs.id);

      if (systemIds.length === 0) {
        return result;
      }

      const controlPlaneById = new Map<string, ResourceServer>();
      await Promise.all(
        systemIds.map(async (id) => {
          const cp = await baseAdapters.resourceServers.get(cpTenantId, id);
          if (cp) {
            controlPlaneById.set(id, cp);
          }
        }),
      );

      const mergedResourceServers = result.resource_servers.map((rs) =>
        rs.is_system && rs.id
          ? mergeResourceServerWithFallback(
              rs,
              controlPlaneById.get(rs.id) ?? null,
            )
          : rs,
      );

      return {
        ...result,
        resource_servers: mergedResourceServers,
      };
    },
  };
}

/**
 * Wraps data adapters with is_system-gated resource server scope inheritance
 * from a control plane tenant.
 *
 * This is a narrow wrapper intended for the management adapter: it only
 * overrides resourceServers.get and resourceServers.list so that
 * is_system resource servers show inherited scopes, without merging
 * connections, clients, or email providers.
 */
export function withSystemResourceServerInheritance(
  baseAdapters: DataAdapters,
  config: {
    controlPlaneTenantId?: string;
    resolveControlPlane?: ControlPlaneResolver;
  },
): DataAdapters {
  const resolve = buildResolver({
    controlPlaneTenantId: config.controlPlaneTenantId,
    resolveControlPlane: config.resolveControlPlane,
  });
  return {
    ...baseAdapters,
    resourceServers: wrapResourceServersWithSystemInheritance(
      baseAdapters,
      resolve,
    ),
  };
}

/**
 * Configuration for runtime settings fallback from a control plane tenant.
 *
 * Runtime fallback provides default values at query time without copying sensitive data.
 */
export interface RuntimeFallbackConfig {
  /**
   * The control plane tenant ID from which settings are inherited at runtime.
   * Child tenants will fall back to this tenant's configuration for
   * missing or default values (e.g., connection secrets, SMTP settings).
   */
  controlPlaneTenantId?: string;

  /**
   * The control plane client ID used for fallback client settings.
   * This client's configuration (web_origins, callbacks, etc.) will
   * be merged with child tenant clients at runtime.
   */
  controlPlaneClientId?: string;

  /**
   * Optional per-tenant resolver. When provided, replaces the static
   * `controlPlaneTenantId` / `controlPlaneClientId` fields for inheritance
   * lookups: every wrapped adapter read calls this with the tenant being
   * read, and the returned `{tenantId, clientId}` decides which tenant to
   * fall back to. Return `undefined` to opt a specific tenant out of
   * inheritance entirely.
   *
   * The static fields are still exposed via `multiTenancyConfig` on the
   * wrapped adapter for access-control checks that need a single global
   * control plane id.
   */
  resolveControlPlane?: ControlPlaneResolver;

  /**
   * Shadow mode for config inheritance. When set, reads also start a
   * background comparison of the parent chain resolver against the result of
   * this adapter and log differences with log type `cfgdiff`. The comparison
   * never changes what a request sees. `true` uses the defaults.
   *
   * @default false
   */
  inheritanceShadow?: boolean | InheritanceShadowOptions;

  /**
   * Per-tenant `config_sync` mode support. Tenants in `synced` mode read only
   * their own database. Pass a resolver to share its cache with other adapters
   * (the management adapter); omit it and one is created. Failed lookups fall
   * back to inheriting.
   */
  configSync?: ConfigSyncResolver;
}

/**
 * Creates a data adapter wrapper that provides runtime settings fallback from a control plane tenant.
 *
 * This adapter wraps the base adapters to provide fallback functionality where child tenants
 * can inherit default configurations from a control plane (main) tenant **at runtime**.
 * This is useful for:
 *
 * - **Default connection settings**: Inherit OAuth secrets, SMTP API keys, etc. without copying them
 * - **Client URL fallbacks**: Add control plane URLs to allowed origins, callbacks, etc.
 * - **Tenant property defaults**: Fall back to control plane values for missing tenant settings
 *
 * **Connection fallback by strategy:**
 * Connections are matched by **strategy** (e.g., "google", "facebook", "email") rather than by name.
 * This allows tenants to create a connection with a strategy like "google" and leave keys blank,
 * and the system will automatically merge in the OAuth credentials from the control plane's
 * google connection. This is the recommended approach for sharing social auth across tenants.
 *
 * @param baseAdapters - The base data adapters to wrap
 * @param config - Configuration for runtime settings fallback
 * @returns Wrapped data adapters with runtime fallback functionality
 *
 * @example
 * ```typescript
 * import { createRuntimeFallbackAdapter } from "@authhero/multi-tenancy";
 * import createAdapters from "@authhero/kysely";
 *
 * const db = // ... your database connection
 * const baseAdapters = createAdapters(db);
 *
 * const adapters = createRuntimeFallbackAdapter(baseAdapters, {
 *   controlPlaneTenantId: "main",
 *   controlPlaneClientId: "main-client"
 * });
 * ```
 */
export function createRuntimeFallbackAdapter(
  baseAdapters: DataAdapters,
  config: RuntimeFallbackConfig,
): DataAdapters {
  const {
    controlPlaneTenantId,
    controlPlaneClientId,
    resolveControlPlane,
    inheritanceShadow,
  } = config;
  const modes =
    config.configSync ??
    createConfigSyncResolver({
      base: buildResolver({
        controlPlaneTenantId,
        controlPlaneClientId,
        resolveControlPlane,
      }),
      getTenant: async (id) => (await baseAdapters.tenants.get(id)) ?? null,
      controlPlaneTenantId,
    });
  const resolveLegacy = (tenantId: string) =>
    modes.resolve({ tenant_id: tenantId });
  const shadow = inheritanceShadow
    ? createShadowReporter(
        baseAdapters,
        inheritanceShadow === true ? {} : inheritanceShadow,
      )
    : undefined;
  const resolve: typeof resolveLegacy = shadow
    ? async (tenantId) => {
        const resolved = await resolveLegacy(tenantId);
        // A synced tenant reads only its own database, so comparing it with
        // read-time inheritance would only report noise.
        if (!(await modes.isSynced(tenantId))) {
          shadow.schedule(tenantId, resolved?.tenantId);
        }
        return resolved;
      }
    : resolveLegacy;

  return {
    ...baseAdapters,

    // Store the static config for use by tenants route access control.
    // Per-tenant inheritance overrides do NOT affect access-control values —
    // those intentionally use a single global control plane id. The resolver
    // is exposed here so runtime helpers (e.g. `getEnrichedClient`) can
    // consult it before merging control-plane URLs.
    multiTenancyConfig: {
      controlPlaneTenantId,
      controlPlaneClientId,
      // Always exposed, even when the host passed none: the authhero helpers
      // that read it (client URLs, inherited actions, service tokens) must
      // respect a tenant's `synced` mode too.
      resolveControlPlane: modes.resolve,
      resolveInheritedHook: createInheritedHookResolver(
        baseAdapters,
        resolveLegacy,
      ),
      listInheritedHooks: createInheritedHookLister(
        baseAdapters,
        resolveLegacy,
      ),
    },

    connections: {
      ...baseAdapters.connections,

      get: async (
        tenantId: string,
        connectionId: string,
      ): Promise<Connection | null> => {
        const connection = await baseAdapters.connections.get(
          tenantId,
          connectionId,
        );
        if (!connection) {
          return connection;
        }

        const cp = await resolve(tenantId);
        if (!cp || tenantId === cp.tenantId) {
          return connection;
        }

        // Find control plane connection by strategy for fallback
        const controlPlaneResult = await baseAdapters.connections.list(
          cp.tenantId,
        );

        return mergeConnectionWithFallback(
          connection,
          controlPlaneResult.connections || [],
        );
      },

      list: async (tenantId: string, params?) => {
        const result = await baseAdapters.connections.list(tenantId, params);

        const cp = await resolve(tenantId);
        if (!cp || tenantId === cp.tenantId) {
          return result;
        }

        // Get control plane connections for fallback
        const controlPlaneResult = await baseAdapters.connections.list(
          cp.tenantId,
        );

        // Merge connections with control plane fallbacks (matched by strategy)
        const mergedConnections = result.connections.map((connection) =>
          mergeConnectionWithFallback(
            connection,
            controlPlaneResult.connections || [],
          ),
        );

        return {
          ...result,
          connections: mergedConnections,
        };
      },
    },

    clientConnections: {
      ...baseAdapters.clientConnections,

      listByClient: async (tenantId: string, clientId: string) => {
        let connections = await baseAdapters.clientConnections.listByClient(
          tenantId,
          clientId,
        );

        // If no connections are explicitly enabled for this client,
        // fall back to all connections from the tenant
        if (connections.length === 0) {
          const tenantConnections =
            await baseAdapters.connections.list(tenantId);
          connections = tenantConnections.connections || [];
        }

        const cp = await resolve(tenantId);
        if (!cp || tenantId === cp.tenantId) {
          return connections;
        }

        // Get control plane connections for fallback
        const controlPlaneResult = await baseAdapters.connections.list(
          cp.tenantId,
        );

        // Merge connections with control plane fallbacks (matched by strategy)
        return connections.map((connection) =>
          mergeConnectionWithFallback(
            connection,
            controlPlaneResult.connections || [],
          ),
        );
      },
    },

    // Note: clients.get / getByClientId are intentionally NOT wrapped here.
    // Storage reads must return the tenant's own stored URLs so that the
    // management API and DCR don't echo control-plane callbacks back on
    // update. Runtime URL merging for auth flows happens in
    // `getEnrichedClient` (packages/authhero/src/helpers/client.ts).

    emailProviders: {
      ...baseAdapters.emailProviders,

      get: async (tenantId: string) => {
        const emailProvider = await baseAdapters.emailProviders.get(tenantId);

        // Return tenant's email provider if found
        if (emailProvider) {
          return emailProvider;
        }

        const cp = await resolve(tenantId);
        if (!cp || tenantId === cp.tenantId) {
          return null;
        }

        // Fall back to control plane email provider
        return baseAdapters.emailProviders.get(cp.tenantId);
      },
    },

    resourceServers: wrapResourceServersWithSystemInheritance(
      baseAdapters,
      resolve,
    ),

    hooks: wrapHooksWithInheritance(baseAdapters, resolve),

    ...wrapBrandingWithInheritance(baseAdapters, resolve),

    // Note: Additional adapters can be extended here for runtime fallback:
    // - promptSettings: Fall back to control plane prompts
  };
}

/**
 * Wraps the branding, themes and universal login template reads so a child
 * tenant renders with the control plane's look wherever it has no value of its
 * own: child, then control plane, then the built-in default (which the callers
 * apply when the result is still `null`).
 *
 * Branding merges field by field (`resolveInheritedBranding`), so a child that
 * only sets its primary colour keeps the rest of the control plane's values.
 * A theme is inherited as a whole row, with the child's own branding written
 * over it (`resolveInheritedTheme`), so whatever the child set itself wins.
 * The universal login template is one body, so it is inherited whole.
 *
 * A control plane whose branding has `scope: "local"` shares none of the
 * three; its children render with their own values and the built-in default.
 *
 * Only reads are wrapped. Writes go to the child's own row, so overriding a
 * value never touches the control plane.
 */
export function wrapBrandingWithInheritance(
  baseAdapters: DataAdapters,
  resolve: (tenantId: string) => Promise<ResolvedControlPlane>,
): Pick<DataAdapters, "branding" | "themes" | "universalLoginTemplates"> {
  // The control plane to read from, or undefined when the tenant inherits
  // nothing (no control plane, opted out, synced, or it is the control plane).
  const parentOf = async (tenantId: string) => {
    const cp = await resolve(tenantId);
    return cp && cp.tenantId !== tenantId ? cp.tenantId : undefined;
  };
  // The control plane's branding, or undefined when it keeps its look to
  // itself (`scope: "local"`) and the theme and template stay unshared too.
  const sharedBrandingOf = async (parent: string) => {
    const branding = await baseAdapters.branding.get(parent);
    return sharesBranding(branding) ? { branding } : undefined;
  };

  return {
    branding: {
      ...baseAdapters.branding,
      get: async (tenantId: string) => {
        const [own, parent] = await Promise.all([
          baseAdapters.branding.get(tenantId),
          parentOf(tenantId),
        ]);
        if (!parent) return own;
        const shared = await sharedBrandingOf(parent);
        if (!shared) return own;
        return resolveInheritedBranding(shared.branding, own);
      },
    },

    themes: {
      ...baseAdapters.themes,
      get: async (tenantId: string, themeId: string) => {
        const [own, parent] = await Promise.all([
          baseAdapters.themes.get(tenantId, themeId),
          parentOf(tenantId),
        ]);
        if (!parent || own) return own;
        const [shared, inherited, ownBranding] = await Promise.all([
          sharedBrandingOf(parent),
          baseAdapters.themes.get(parent, themeId),
          baseAdapters.branding.get(tenantId),
        ]);
        if (!shared) return own;
        return resolveInheritedTheme(inherited, own, ownBranding);
      },
    },

    universalLoginTemplates: {
      ...baseAdapters.universalLoginTemplates,
      get: async (tenantId: string) => {
        const own = await baseAdapters.universalLoginTemplates.get(tenantId);
        if (own?.body) return own;
        const parent = await parentOf(tenantId);
        if (!parent || !(await sharedBrandingOf(parent))) return own;
        return (await baseAdapters.universalLoginTemplates.get(parent)) ?? own;
      },
    },
  };
}

/**
 * Wraps the hooks adapter so child tenants see the hooks the control plane
 * shares (`isInheritableHook`: `scope` shared or platform, or the older
 * `metadata.inheritable` when no scope is set) merged into their own list/get
 * results. Inherited hooks are read-only from a sub-tenant's
 * perspective: writes go through the base adapter's `tenant_id` clause and
 * therefore can't touch a row owned by the control plane.
 *
 * Filter (`q`) and pagination params are applied to each side independently
 * by the base adapter, then concatenated. For the `q` shapes the runtime
 * uses (`trigger_id:foo`) this gives correct results because both sides
 * filter consistently. The combined `length` for `include_totals: true`
 * is the sum of both sides.
 */
function wrapHooksWithInheritance(
  baseAdapters: DataAdapters,
  resolve: (tenantId: string) => Promise<ResolvedControlPlane>,
  include: (hook: Hook) => boolean = isInheritableHook,
): DataAdapters["hooks"] {
  return {
    ...baseAdapters.hooks,

    list: async (tenantId: string, params?) => {
      const result = await baseAdapters.hooks.list(tenantId, params);

      const cp = await resolve(tenantId);
      if (!cp || tenantId === cp.tenantId) {
        return result;
      }

      const controlPlaneResult = await baseAdapters.hooks.list(
        cp.tenantId,
        params,
      );

      const inherited = (controlPlaneResult.hooks || []).filter(include);

      if (inherited.length === 0) {
        return result;
      }

      // Sub-tenant rows take precedence — if both sides somehow share the
      // same hook_id (vanishingly unlikely with random ids) keep the local.
      const localIds = new Set((result.hooks || []).map((h) => h.hook_id));
      // A tenant that has been synced holds its own copy of the hook under a
      // deterministic id; inheriting the original as well would run it twice
      // (for instance after flipping back to inherit-on-read).
      const additions: typeof inherited = [];
      for (const hook of inherited) {
        if (localIds.has(hook.hook_id)) continue;
        if (
          hook.hook_id &&
          localIds.has(await syncedRowId("hook", tenantId, hook.hook_id))
        ) {
          continue;
        }
        additions.push(hook);
      }

      return {
        ...result,
        hooks: [...(result.hooks || []), ...additions],
        length:
          typeof result.length === "number"
            ? result.length + additions.length
            : result.length,
      };
    },

    get: async (tenantId: string, hookId: string) => {
      const local = await baseAdapters.hooks.get(tenantId, hookId);
      if (local) return local;

      const cp = await resolve(tenantId);
      if (!cp || tenantId === cp.tenantId) {
        return local;
      }

      const controlPlaneHook = await baseAdapters.hooks.get(
        cp.tenantId,
        hookId,
      );
      return controlPlaneHook && include(controlPlaneHook)
        ? controlPlaneHook
        : null;
    },
  };
}

/**
 * Answers `multiTenancyConfig.resolveInheritedHook`: does this tenant get the
 * hook from its control plane, so that the hook's code must be loaded there?
 *
 * Both sides are read from storage. The hook must not exist in the tenant (its
 * own hook runs its own code, whatever `code_id` it carries) and must exist on
 * the control plane as an inheritable hook with the same code and trigger.
 */
function createInheritedHookResolver(
  baseAdapters: DataAdapters,
  resolve: (tenantId: string) => Promise<ResolvedControlPlane>,
): NonNullable<
  NonNullable<DataAdapters["multiTenancyConfig"]>["resolveInheritedHook"]
> {
  return async ({ tenant_id, hook_id, code_id, trigger_id }) => {
    const cp = await resolve(tenant_id);
    if (!cp || cp.tenantId === tenant_id) return undefined;

    if (await baseAdapters.hooks.get(tenant_id, hook_id)) return undefined;

    const hook = await baseAdapters.hooks.get(cp.tenantId, hook_id);
    return hook &&
      isInheritableHook(hook) &&
      "code_id" in hook &&
      hook.code_id === code_id &&
      hook.trigger_id === trigger_id
      ? { tenantId: cp.tenantId }
      : undefined;
  };
}

/** Answers `multiTenancyConfig.listInheritedHooks`. */
function createInheritedHookLister(
  baseAdapters: DataAdapters,
  resolve: (tenantId: string) => Promise<ResolvedControlPlane>,
): NonNullable<
  NonNullable<DataAdapters["multiTenancyConfig"]>["listInheritedHooks"]
> {
  return async (tenant_id) => {
    const cp = await resolve(tenant_id);
    if (!cp || cp.tenantId === tenant_id) return [];

    const hooks = await fetchAll<Hook>(
      (params) => baseAdapters.hooks.list(cp.tenantId, params),
      "hooks",
      { cursorField: "hook_id" },
    );
    return hooks.filter((hook) => isInheritableHook(hook) && "code_id" in hook);
  };
}

/**
 * What a management adapter needs on its `multiTenancyConfig` to run inherited
 * code hooks for user writes made through the management API. Its own `hooks`
 * keep returning only the tenant's rows, so nothing inherited is exposed.
 */
export function createExecutorHookInheritance(
  baseAdapters: DataAdapters,
  resolve: (tenantId: string) => Promise<ResolvedControlPlane>,
): Pick<
  NonNullable<DataAdapters["multiTenancyConfig"]>,
  "resolveInheritedHook" | "executorHooks" | "listInheritedHooks"
> {
  const { list } = wrapHooksWithInheritance(
    baseAdapters,
    resolve,
    (hook) => isInheritableHook(hook) && "code_id" in hook,
  );
  return {
    resolveInheritedHook: createInheritedHookResolver(baseAdapters, resolve),
    executorHooks: { list },
    listInheritedHooks: createInheritedHookLister(baseAdapters, resolve),
  };
}

/**
 * For a management API served from an adapter that merges inherited hooks into
 * its own (a tenant worker with its own database): leaves out the inherited
 * hooks with `scope: "platform"`, which run in the tenant but are not shown to
 * it. The full list stays available to run hooks from.
 *
 * `ownHooks` is the adapter before the merge. A platform-scoped hook the tenant
 * stores itself is not inherited, and stays visible.
 */
export function withInheritedPlatformHooksHidden(
  data: DataAdapters,
  ownHooks: DataAdapters["hooks"],
): DataAdapters {
  const isHidden = async (tenantId: string, hook: Hook) =>
    hook.scope === "platform" && !(await ownHooks.get(tenantId, hook.hook_id));

  return {
    ...data,
    hooks: {
      ...data.hooks,
      list: async (tenantId, params) => {
        const result = await data.hooks.list(tenantId, params);
        const hidden = await Promise.all(
          result.hooks.map((hook) => isHidden(tenantId, hook)),
        );
        const hooks = result.hooks.filter((_, index) => !hidden[index]);
        return {
          ...result,
          hooks,
          length:
            typeof result.length === "number"
              ? result.length - (result.hooks.length - hooks.length)
              : result.length,
        };
      },
      get: async (tenantId, hookId) => {
        const hook = await data.hooks.get(tenantId, hookId);
        return hook && !(await isHidden(tenantId, hook)) ? hook : null;
      },
    },
    multiTenancyConfig: {
      ...data.multiTenancyConfig,
      executorHooks: { list: data.hooks.list },
    },
  };
}

/**
 * Helper function to wrap data adapters with runtime fallback from control plane.
 *
 * This is a convenience wrapper around `createRuntimeFallbackAdapter`.
 *
 * @param baseAdapters - The base data adapters to wrap
 * @param config - Configuration for runtime fallback
 * @returns Wrapped data adapters with runtime fallback functionality
 *
 * @example
 * ```typescript
 * import { withRuntimeFallback } from "@authhero/multi-tenancy";
 *
 * const adapters = withRuntimeFallback(baseAdapters, {
 *   controlPlaneTenantId: "main",
 *   controlPlaneClientId: "main-client"
 * });
 * ```
 */
export function withRuntimeFallback(
  baseAdapters: DataAdapters,
  config: RuntimeFallbackConfig,
): DataAdapters {
  return createRuntimeFallbackAdapter(baseAdapters, config);
}
