import {
  DataAdapters,
  ResourceServer,
  Role,
  escapeLuceneValue,
} from "@authhero/adapter-interfaces";
import { MANAGEMENT_API_SCOPES } from "../management-api-scopes";
import { MANAGEMENT_API_AUDIENCE } from "../middlewares/authentication";

/** Name of the role `seed()` creates for the admin user. */
export const DEFAULT_ADMIN_ROLE_NAME = "Tenant Admin";

/**
 * Management scopes that are never added to an admin role that already exists,
 * only reported as `withheld`. The role may be held by many people, also inside
 * a single tenant's organization, so a scope belongs here when it
 *
 * - reaches tenants or organizations the holder was not given access to, or
 * - exports credentials, or overwrites a whole tenant at once.
 *
 * Everything else only adds an operation on data the role already administers.
 * A test freezes both sides, so a new scope has to be placed on purpose.
 */
export const SENSITIVE_MANAGEMENT_SCOPES: readonly string[] = [
  // Get a token for every organization without being a member of it.
  "access:all_organizations",
  // The older form of the same bypass, which is also the global tenant admin.
  "admin:organizations",
  // Deletes other tenants, and marks the holder as an operator.
  "delete:tenants",
  // Start, follow and steer changes across every tenant.
  "create:tenant_operations",
  "read:rollouts",
  "create:rollouts",
  "update:rollouts",
  // Exports client secrets, signing keys and other stored credentials.
  "read:tenant_data_credentials",
  // Writes a whole tenant from a file: users, roles and their permissions.
  "create:tenant_data",
];

/**
 * Key in the resource server's `metadata` listing scopes that were added to it
 * while there was no admin role to offer them to. It tells the next sync that
 * a role without them never had them, as opposed to having lost them.
 */
const PENDING_KEY = "management_scopes_pending";

/** `resource_servers.metadata` is a `varchar(4096)` on MySQL. */
const MAX_METADATA_LENGTH = 4096;

const PAGE_SIZE = 100;
const PERMISSIONS_PAGE_SIZE = 1000;

export interface SyncManagementApiOptions {
  /** The tenant whose Management API is synced, usually the control plane. */
  tenantId: string;
  /**
   * Name of the role to top up.
   * @default "Tenant Admin"
   */
  adminRoleName?: string;
  /**
   * Scopes to grant to the admin role even though the sync would not: one it
   * reported as `withheld` or as `notGranted`. Meant for a single run: left in
   * a deploy script, it grants them again after an operator removes them.
   */
  grantScopes?: readonly string[];
  /** Report what would change without writing anything. */
  dryRun?: boolean;
}

export interface SyncManagementApiResult {
  tenantId: string;
  dryRun: boolean;
  /** The resource server exists and there was nothing to add or to grant. */
  upToDate: boolean;
  resourceServer: {
    /** `false`: nothing was synced. `seed()` creates the resource server. */
    found: boolean;
    /**
     * The tenant has a synced copy that reads its scopes from the control
     * plane, so there is nothing to sync here.
     */
    inherited: boolean;
    id?: string;
    /** Scopes added to the resource server. */
    added: string[];
  };
  adminRole: {
    /** `false`: there is no role with this name. It is not created. */
    found: boolean;
    name: string;
    id?: string;
    /** Scopes granted to the role. */
    granted: string[];
    /** Sensitive scopes the role lacks. See `SENSITIVE_MANAGEMENT_SCOPES`. */
    withheld: string[];
    /**
     * Scopes the role lacks although the resource server already had them. An
     * operator may have removed them, so they are left alone.
     */
    notGranted: string[];
    /**
     * Scopes the role already held that tokens left out until now, because the
     * resource server did not define them.
     */
    activated: string[];
  };
}

/** The Management API resource server of a tenant, whatever page it is on. */
export async function findManagementApi(
  adapters: DataAdapters,
  tenantId: string,
): Promise<ResourceServer | undefined> {
  for (let page = 0; ; page++) {
    const { resource_servers } = await adapters.resourceServers.list(tenantId, {
      // Matches substrings, so the exact identifier is checked below.
      q: `identifier:${escapeLuceneValue(MANAGEMENT_API_AUDIENCE)}`,
      page,
      per_page: PAGE_SIZE,
    });
    const match = resource_servers.find(
      (server) => server.identifier === MANAGEMENT_API_AUDIENCE,
    );
    if (match || resource_servers.length < PAGE_SIZE) return match;
  }
}

/**
 * Finds a role by name across every page of roles. With duplicates the lowest
 * id wins, so concurrent callers agree.
 */
export async function findRoleByName(
  adapters: DataAdapters,
  tenantId: string,
  name: string,
): Promise<Role | undefined> {
  const matches: Role[] = [];
  for (let page = 0; ; page++) {
    const { roles } = await adapters.roles.list(tenantId, {
      page,
      per_page: PAGE_SIZE,
    });
    matches.push(...roles.filter((role) => role.name === name));
    if (roles.length < PAGE_SIZE) break;
  }
  return matches.sort((a, b) => a.id.localeCompare(b.id))[0];
}

async function heldManagementScopes(
  adapters: DataAdapters,
  tenantId: string,
  roleId: string,
): Promise<Set<string>> {
  const held = new Set<string>();
  for (let page = 0; ; page++) {
    const permissions = await adapters.rolePermissions.list(tenantId, roleId, {
      page,
      per_page: PERMISSIONS_PAGE_SIZE,
    });
    for (const permission of permissions) {
      if (permission.resource_server_identifier === MANAGEMENT_API_AUDIENCE) {
        held.add(permission.permission_name);
      }
    }
    if (permissions.length < PERMISSIONS_PAGE_SIZE) return held;
  }
}

async function assignScopes(
  adapters: DataAdapters,
  tenantId: string,
  roleId: string,
  scopes: readonly string[],
): Promise<void> {
  if (!scopes.length) return;
  const assigned = await adapters.rolePermissions.assign(
    tenantId,
    roleId,
    scopes.map((scope) => ({
      role_id: roleId,
      resource_server_identifier: MANAGEMENT_API_AUDIENCE,
      permission_name: scope,
    })),
  );
  if (!assigned) {
    throw new Error(
      `Could not grant Management API scopes to role "${roleId}" in tenant "${tenantId}"`,
    );
  }
}

/**
 * Makes sure a role holds every scope in `scopes` on the Management API, also
 * ones that were removed from it. Other permissions are left alone. Returns
 * the scopes that were added.
 */
export async function ensureRoleManagementScopes(
  adapters: DataAdapters,
  tenantId: string,
  roleId: string,
  scopes: readonly string[],
): Promise<string[]> {
  const held = await heldManagementScopes(adapters, tenantId, roleId);
  const missing = scopes.filter((scope) => !held.has(scope));
  await assignScopes(adapters, tenantId, roleId, missing);
  return missing;
}

function pendingScopes(server: ResourceServer): string[] {
  const pending: unknown = server.metadata?.[PENDING_KEY];
  return Array.isArray(pending)
    ? pending.filter((scope): scope is string => typeof scope === "string")
    : [];
}

function undefinedScopes(server: ResourceServer) {
  const defined = new Set(server.scopes?.map((scope) => scope.value));
  return MANAGEMENT_API_SCOPES.filter((scope) => !defined.has(scope.value));
}

/** Appends `missing` to the resource server and records what is pending. */
async function updateManagementApi(
  adapters: DataAdapters,
  tenantId: string,
  server: ResourceServer,
  missing: { value: string; description: string }[],
  pending: string[],
): Promise<void> {
  const before = pendingScopes(server);
  const pendingChanged =
    before.length !== pending.length ||
    before.some((scope) => !pending.includes(scope));
  if (!missing.length && !pendingChanged) return;

  const { [PENDING_KEY]: _, ...metadata } = server.metadata ?? {};
  const withPending = { ...metadata, [PENDING_KEY]: pending };
  const fits = JSON.stringify(withPending).length <= MAX_METADATA_LENGTH;

  const updated = await adapters.resourceServers.update(tenantId, server.id!, {
    ...(missing.length
      ? { scopes: [...(server.scopes ?? []), ...missing] }
      : {}),
    // Without the marker the next sync reports these as `notGranted` instead
    // of granting them, so dropping it when it does not fit is safe.
    ...(pendingChanged
      ? { metadata: pending.length && fits ? withPending : metadata }
      : {}),
  });
  if (!updated) {
    throw new Error(
      `Could not update the Management API resource server of tenant "${tenantId}"`,
    );
  }
}

/**
 * Makes sure the Management API defines `scopes`, for code that needs a few of
 * them at runtime. Does nothing to the admin role, and remembers that, so the
 * next `syncManagementApi` still offers them to it.
 */
export async function ensureManagementApiScopes(
  adapters: DataAdapters,
  tenantId: string,
  scopes: readonly string[],
): Promise<void> {
  const server = await findManagementApi(adapters, tenantId);
  if (!server) return;
  const missing = undefinedScopes(server).filter((scope) =>
    scopes.includes(scope.value),
  );
  await updateManagementApi(adapters, tenantId, server, missing, [
    ...pendingScopes(server),
    ...missing.map((scope) => scope.value),
  ]);
}

/**
 * Brings the Management API of an existing installation up to date with the
 * scopes this version of AuthHero knows, and grants the new ones to the admin
 * role. Call it after the database migrations on every deploy: they bring the
 * schema up to date, not these rows. Running it again changes nothing.
 *
 * - The resource server gets every scope it lacks. Scopes it already has, also
 *   custom ones and edited descriptions, are kept as they are.
 * - The admin role gets a scope only when that scope is new to the resource
 *   server. A scope the resource server already had, but the role lacks, may
 *   have been removed on purpose: it is reported as `notGranted`.
 * - Sensitive scopes are reported as `withheld`, never granted on their own.
 *
 * Pass the adapters of the database itself, not ones wrapped with control
 * plane inheritance.
 *
 * @example
 * ```ts
 * await migrateToLatest(db);
 * await syncManagementApi(createAdapters(db), { tenantId: "control_plane" });
 * ```
 */
export async function syncManagementApi(
  adapters: DataAdapters,
  options: SyncManagementApiOptions,
): Promise<SyncManagementApiResult> {
  const {
    tenantId,
    adminRoleName = DEFAULT_ADMIN_ROLE_NAME,
    grantScopes = [],
    dryRun = false,
  } = options;

  const known = MANAGEMENT_API_SCOPES.map((scope) => scope.value);
  const unknown = grantScopes.filter((scope) => !known.includes(scope));
  if (unknown.length) {
    throw new Error(`Not a Management API scope: ${unknown.join(", ")}`);
  }

  const server = await findManagementApi(adapters, tenantId);
  const role = await findRoleByName(adapters, tenantId, adminRoleName);

  const result: SyncManagementApiResult = {
    tenantId,
    dryRun,
    upToDate: false,
    resourceServer: {
      found: !!server,
      // A synced copy carries no scopes of its own. The control plane's own
      // row can be `is_system` too, but it has scopes.
      inherited: !!server?.is_system && !server.scopes?.length,
      id: server?.id,
      added: [],
    },
    adminRole: {
      found: !!role,
      name: adminRoleName,
      id: role?.id,
      granted: [],
      withheld: [],
      notGranted: [],
      activated: [],
    },
  };
  if (!server) return result;
  if (result.resourceServer.inherited) return { ...result, upToDate: true };

  const missing = undefinedScopes(server);
  const added = missing.map((scope) => scope.value);
  result.resourceServer.added = added;

  // What the role has not been offered yet. Everything else it lacks was
  // within reach before, so its absence may be a decision.
  const unoffered = new Set([...added, ...pendingScopes(server)]);

  if (role) {
    const held = await heldManagementScopes(adapters, tenantId, role.id);
    for (const scope of known) {
      if (held.has(scope)) {
        if (added.includes(scope)) result.adminRole.activated.push(scope);
      } else if (grantScopes.includes(scope)) {
        result.adminRole.granted.push(scope);
      } else if (SENSITIVE_MANAGEMENT_SCOPES.includes(scope)) {
        result.adminRole.withheld.push(scope);
      } else if (unoffered.has(scope)) {
        result.adminRole.granted.push(scope);
      } else {
        result.adminRole.notGranted.push(scope);
      }
    }
  }
  result.upToDate = !added.length && !result.adminRole.granted.length;

  if (!dryRun) {
    // The role first: if this stops halfway, the scopes are still new to the
    // resource server and the next run picks them up.
    if (role) {
      await assignScopes(adapters, tenantId, role.id, result.adminRole.granted);
    }
    await updateManagementApi(
      adapters,
      tenantId,
      server,
      missing,
      role ? [] : [...unoffered],
    );
  }

  return result;
}

/** The result as lines for a deploy log. */
export function formatSyncManagementApiResult(
  result: SyncManagementApiResult,
): string {
  const { resourceServer, adminRole, dryRun } = result;
  if (!resourceServer.found) {
    return `Management API: no resource server in tenant "${result.tenantId}", nothing to sync. Run the seed to create it.`;
  }
  const role = `role "${adminRole.name}"`;
  const lines = [
    result.upToDate
      ? "Management API: up to date"
      : `Management API: ${dryRun ? "would be synced" : "synced"}`,
  ];
  const add = (label: string, scopes: string[]) => {
    if (scopes.length) lines.push(`  ${label}: ${scopes.join(", ")}`);
  };
  add("added to the resource server", resourceServer.added);
  if (!adminRole.found) lines.push(`  ${role} not found, nothing granted`);
  add(`granted to ${role}`, adminRole.granted);
  add(`already on ${role} and now effective`, adminRole.activated);
  add(
    `withheld from ${role} (sensitive, grant with grantScopes)`,
    adminRole.withheld,
  );
  add(
    `missing on ${role} but not new (removed by an operator, or never granted; grant with grantScopes)`,
    adminRole.notGranted,
  );
  return lines.join("\n");
}
