import type {
  DataAdapters,
  EffectivePermission,
  Group,
  GroupRolesAdapter,
  RolePermissionList,
  UserGroupsAdapter,
} from "@authhero/adapter-interfaces";
import type { RoleAssignment } from "../types/Hooks";

/**
 * Effective roles and permissions of a user at token issuance (#1883).
 *
 * A user holds a role directly (`user_roles`) or through one of their groups
 * or a group those are nested in (`group_roles`, #1883 phase 2). Every
 * assignment carries an organization scope: `""` for
 * tenant-level, `"<id>"` for one organization. A token reads the tenant-level
 * scope always, plus its own organization when it has one, so an
 * organization assignment never reaches a token for another organization or
 * for none.
 *
 * The adapters resolve this in one statement (`userGroups.listEffectiveRoles`
 * / `listEffectivePermissions`). Adapters without those methods fall back to
 * one read per scope and per role, which gives the same result.
 *
 * Groups count only when all three group adapters (`groups`, `userGroups`,
 * `groupRoles`) are configured, the same rule the management API applies.
 * Otherwise only direct roles and permissions are resolved.
 */

export interface EffectiveRoleSummary {
  id: string;
  name: string;
  /** `""` for a tenant-level assignment, `"<id>"` for an organization one. */
  organization_id: string;
  /**
   * The group the role is assigned to, when it is inherited: one of the
   * user's groups or a group they are nested in. Absent for a direct
   * assignment.
   */
  group_id?: string;
  /** How far `group_id` is above the user's own group (0 = that group). */
  depth?: number;
}

interface ResolveParams {
  tenantId: string;
  userId: string;
  /** The token's organization, if any. */
  organizationId?: string;
}

function tokenScopes(organizationId: string | undefined): string[] {
  return organizationId ? ["", organizationId] : [""];
}

// Upper bound on pages read per list in the fallback path, so a broken
// cursor can't loop forever.
const MAX_PAGES = 1000;

async function collectPages<T>(
  fetchPage: (from: string | undefined) => Promise<{
    items: T[];
    next?: string;
  }>,
): Promise<T[]> {
  const out: T[] = [];
  let from: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await fetchPage(from);
    out.push(...result.items);
    if (!result.next) break;
    from = result.next;
  }
  return out;
}

/** The group adapters, or undefined unless all three are configured. */
function groupAdapters(
  data: DataAdapters,
):
  | { userGroups: UserGroupsAdapter; groupRoles: GroupRolesAdapter }
  | undefined {
  const { groups, userGroups, groupRoles } = data;
  return groups && userGroups && groupRoles
    ? { userGroups, groupRoles }
    : undefined;
}

// Page size for reading a role's permissions in the fallback path.
const ROLE_PERMISSION_PAGE = 1000;

/** Every permission of a role, across as many pages as it takes. */
async function listAllRolePermissions(
  data: DataAdapters,
  tenantId: string,
  roleId: string,
): Promise<RolePermissionList> {
  const { rolePermissions } = data;
  if (rolePermissions.listCheckpoint) {
    const listCheckpoint = rolePermissions.listCheckpoint.bind(rolePermissions);
    return collectPages(async (from) => {
      const result = await listCheckpoint(tenantId, roleId, {
        from,
        take: ROLE_PERMISSION_PAGE,
      });
      return { items: result.permissions, next: result.next };
    });
  }
  const out: RolePermissionList = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const permissions = await rolePermissions.list(tenantId, roleId, {
      page,
      per_page: ROLE_PERMISSION_PAGE,
    });
    out.push(...permissions);
    if (permissions.length < ROLE_PERMISSION_PAGE) break;
  }
  return out;
}

export interface GroupWithDepth {
  group: Group;
  /** 0 for a group the user is a member of, 1 for its parent, and so on. */
  depth: number;
}

/**
 * The groups a user belongs to, each followed by the groups it is nested in
 * (#1883 phase 2), read through `userGroups.listGroups` and `groups.get`. One
 * entry per (membership, ancestor) path, so an ancestor shared by two of the
 * user's groups appears twice.
 */
export async function listUserGroupsWithAncestors(
  data: DataAdapters,
  tenantId: string,
  userId: string,
): Promise<GroupWithDepth[]> {
  const { userGroups, groups } = data;
  if (!userGroups) return [];
  const direct = await collectPages(async (from) => {
    const result = await userGroups.listGroups(tenantId, userId, {
      from,
      take: 100,
    });
    return { items: result.groups, next: result.next };
  });

  const byId = new Map<string, Promise<Group | null>>();
  const load = (id: string) => {
    let group = byId.get(id);
    if (!group) {
      group = groups ? groups.get(tenantId, id) : Promise.resolve(null);
      byId.set(id, group);
    }
    return group;
  };

  const chains = await Promise.all(
    direct.map(async (membership) => {
      const chain: GroupWithDepth[] = [{ group: membership, depth: 0 }];
      // No hop limit, so any depth the nesting API allows (`groupsMaxDepth`)
      // resolves in full; a repeated id ends the walk, so corrupt data (a
      // parent_id cycle) can't loop forever.
      const seen = new Set([membership.id]);
      let parentId = membership.parent_id;
      for (let hop = 1; parentId; hop++) {
        if (seen.has(parentId)) break;
        seen.add(parentId);
        const parent = await load(parentId);
        if (!parent) break;
        chain.push({ group: parent, depth: hop });
        parentId = parent.parent_id;
      }
      return chain;
    }),
  );
  return chains.flat();
}

/** Fallback: the group-derived roles of a user, read group by group. */
async function listGroupRoles(
  data: DataAdapters,
  { tenantId, userId, organizationId }: ResolveParams,
): Promise<EffectiveRoleSummary[]> {
  const adapters = groupAdapters(data);
  if (!adapters) {
    return [];
  }
  const { groupRoles } = adapters;
  const groups = await listUserGroupsWithAncestors(data, tenantId, userId);
  const scopes = tokenScopes(organizationId);
  const perGroup = await Promise.all(
    groups.flatMap(({ group, depth }) =>
      scopes.map(async (scope) => {
        const roles = await collectPages(async (from) => {
          const result = await groupRoles.listRoles(
            tenantId,
            group.id,
            { from, take: 100 },
            scope,
          );
          return { items: result.roles, next: result.next };
        });
        return roles.map((role) => ({
          id: role.id,
          name: role.name,
          organization_id: scope,
          group_id: group.id,
          depth,
        }));
      }),
    ),
  );
  return perGroup.flat();
}

/**
 * The roles that apply to a user in a token, direct and inherited from
 * groups. One entry per assignment: a role held through two paths appears
 * twice.
 */
export async function resolveUserRoles(
  data: DataAdapters,
  params: ResolveParams,
): Promise<EffectiveRoleSummary[]> {
  const { tenantId, userId, organizationId } = params;
  const userGroups = groupAdapters(data)?.userGroups;
  if (userGroups?.listEffectiveRoles) {
    const roles = await userGroups.listEffectiveRoles(
      tenantId,
      userId,
      organizationId,
    );
    return roles.map((role) => ({
      id: role.role_id,
      name: role.name,
      organization_id: role.organization_id,
      ...(role.group_id ? { group_id: role.group_id } : {}),
      ...(role.depth !== undefined ? { depth: role.depth } : {}),
    }));
  }

  const [direct, inherited] = await Promise.all([
    Promise.all(
      tokenScopes(organizationId).map(async (scope) =>
        (await data.userRoles.list(tenantId, userId, undefined, scope)).map(
          (role) => ({ id: role.id, name: role.name, organization_id: scope }),
        ),
      ),
    ),
    listGroupRoles(data, params),
  ]);
  return [...direct.flat(), ...inherited];
}

/** `event.authorization` for a post-login action. */
export interface LoginAuthorization {
  /**
   * Names of the user's roles in the login's scope (Auth0's shape): the
   * roles token issuance draws permissions from. Audience-independent; the
   * token only gets the permissions for its audience. Deduplicated, sorted by
   * name.
   */
  roles: string[];
  /**
   * AuthHero extension: one entry per assignment behind `roles`, so a role
   * reached two ways appears twice. A role inherited from a group the user is
   * nested under names the group that holds it and its `depth` above the
   * user's own group. Sorted by organization, name, role id, source (direct
   * first) and group id.
   */
  role_assignments: RoleAssignment[];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assignmentKey(assignment: RoleAssignment): string {
  return JSON.stringify([
    assignment.organization_id,
    assignment.id,
    assignment.group_id ?? "",
  ]);
}

/**
 * Shape resolved roles (see `resolveUserRoles`) as `event.authorization`.
 * Pure, so the order and deduplication rules are fixed in one place.
 */
export function toLoginAuthorization(
  roles: EffectiveRoleSummary[],
): LoginAuthorization {
  const byKey = new Map<string, RoleAssignment>();
  for (const role of roles) {
    const base = {
      id: role.id,
      name: role.name || role.id,
      organization_id: role.organization_id,
    };
    const assignment: RoleAssignment = role.group_id
      ? {
          ...base,
          source: "group",
          group_id: role.group_id,
          ...(role.depth !== undefined ? { depth: role.depth } : {}),
        }
      : { ...base, source: "direct" };
    const key = assignmentKey(assignment);
    // The same group's role reached through two memberships (the user is in
    // a group and in one nested below it) is one assignment: keep the
    // nearest depth.
    const seen = byKey.get(key);
    if (
      seen?.depth !== undefined &&
      (assignment.depth === undefined || seen.depth <= assignment.depth)
    ) {
      continue;
    }
    byKey.set(key, assignment);
  }
  const role_assignments = [...byKey.values()].sort(
    (a, b) =>
      compareStrings(a.organization_id, b.organization_id) ||
      compareStrings(a.name, b.name) ||
      compareStrings(a.id, b.id) ||
      compareStrings(a.source, b.source) ||
      compareStrings(a.group_id ?? "", b.group_id ?? ""),
  );
  const names = [...new Set(role_assignments.map((a) => a.name))].sort(
    compareStrings,
  );
  return { roles: names, role_assignments };
}

/**
 * `event.authorization` for a login: the roles of `resolveUserRoles` under
 * the login's organization, the same resolution token issuance uses for the
 * permissions of the login's tokens. Pass `organizationId` only when the user
 * may get tokens for that organization (see `userCanAccessOrganization`).
 */
export async function resolveLoginAuthorization(
  data: DataAdapters,
  params: ResolveParams,
): Promise<LoginAuthorization> {
  return toLoginAuthorization(await resolveUserRoles(data, params));
}

/**
 * What the fallback path (adapters without `listEffectivePermissions`) reads:
 * the direct permissions under the token's scopes, the roles that apply, and
 * each distinct role's permissions, read once however many groups hold it.
 */
interface PermissionSources {
  direct: EffectivePermission[];
  roles: EffectiveRoleSummary[];
  permissionsByRole: Map<string, RolePermissionList>;
}

async function readPermissionSources(
  data: DataAdapters,
  params: ResolveParams,
): Promise<PermissionSources> {
  const { tenantId, userId, organizationId } = params;
  const [directPermissions, roles] = await Promise.all([
    Promise.all(
      tokenScopes(organizationId).map((scope) =>
        data.userPermissions.list(tenantId, userId, undefined, scope),
      ),
    ),
    resolveUserRoles(data, params),
  ]);
  // One parallel batch over the distinct roles, not a round-trip per role.
  const roleIds = [...new Set(roles.map((role) => role.id))];
  const rolePermissionLists = await Promise.all(
    roleIds.map((roleId) => listAllRolePermissions(data, tenantId, roleId)),
  );
  return {
    direct: directPermissions.flat().map((permission) => ({
      resource_server_identifier: permission.resource_server_identifier,
      permission_name: permission.permission_name,
    })),
    roles,
    permissionsByRole: new Map(
      roleIds.map((roleId, i) => [roleId, rolePermissionLists[i] ?? []]),
    ),
  };
}

/**
 * The permissions that apply to a user, one row per source: a direct
 * `user_permissions` row (no `role_id`), or a permission of a direct or
 * group role. All under the token's scopes (`""` plus the organization).
 * When `audience` is set, only rows for that resource server, compared
 * exactly. Not deduplicated.
 */
export async function resolveEffectivePermissions(
  data: DataAdapters,
  params: ResolveParams & { audience?: string },
): Promise<EffectivePermission[]> {
  const { tenantId, userId, organizationId, audience } = params;
  const matches = (identifier: string) =>
    audience === undefined || identifier === audience;

  const userGroups = groupAdapters(data)?.userGroups;
  if (userGroups?.listEffectivePermissions) {
    const permissions = await userGroups.listEffectivePermissions(
      tenantId,
      userId,
      { audience, organizationId },
    );
    // Audiences compare exactly. An adapter on a case-insensitive collation
    // may also return rows stored under another spelling; drop them so this
    // path grants exactly what the per-role path below does.
    return permissions.filter((p) => matches(p.resource_server_identifier));
  }

  const { direct, roles, permissionsByRole } = await readPermissionSources(
    data,
    params,
  );
  const out = direct.filter((p) => matches(p.resource_server_identifier));
  // One row per (role assignment x permission): the provenance the effective
  // permissions endpoints show.
  for (const role of roles) {
    for (const permission of permissionsByRole.get(role.id) ?? []) {
      if (!matches(permission.resource_server_identifier)) continue;
      out.push({
        resource_server_identifier: permission.resource_server_identifier,
        permission_name: permission.permission_name,
        role_id: role.id,
        ...(role.group_id ? { group_id: role.group_id } : {}),
        ...(role.depth !== undefined ? { depth: role.depth } : {}),
      });
    }
  }
  return out;
}

/**
 * The permission names a user holds for `audience` in a token: direct
 * `user_permissions` plus the permissions of direct and group roles, all
 * under the token's scopes. Deduplicated. The fallback path reads each
 * distinct role's permissions once and never expands them per group that
 * holds the role.
 */
export async function resolveUserPermissionNames(
  data: DataAdapters,
  params: ResolveParams & { audience: string },
): Promise<string[]> {
  const { audience } = params;
  if (groupAdapters(data)?.userGroups?.listEffectivePermissions) {
    const permissions = await resolveEffectivePermissions(data, params);
    return [...new Set(permissions.map((p) => p.permission_name))];
  }

  const { direct, permissionsByRole } = await readPermissionSources(
    data,
    params,
  );
  const names = new Set<string>();
  for (const permission of [direct, ...permissionsByRole.values()].flat()) {
    if (permission.resource_server_identifier === audience) {
      names.add(permission.permission_name);
    }
  }
  return [...names];
}

function ordinalSort(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The `groups` claim (RFC 9068 §2.2.3.1): names of the user's groups and of
 * every group they are nested in, deduplicated, in ordinal order. Groups are
 * tenant-wide, so the claim is the same for every organization. Empty unless
 * all three group adapters are configured, as for group roles.
 */
export async function resolveGroupsClaim(
  data: DataAdapters,
  tenantId: string,
  userId: string,
): Promise<string[]> {
  if (!groupAdapters(data)) return [];
  const groups = await listUserGroupsWithAncestors(data, tenantId, userId);
  return ordinalSort(groups.map(({ group }) => group.name));
}

/**
 * The `roles` claim that replaces `permissions` above a resource server's
 * cap: names of the user's roles that grant at least one of `allowed` on
 * `audience`, deduplicated, in ordinal order. Only built over the cap; the
 * fallback path reads each distinct role's permissions once, as
 * `resolveUserPermissionNames` does, without expanding provenance rows.
 */
export async function resolveRolesClaim(
  data: DataAdapters,
  params: ResolveParams & { audience: string },
  allowed: ReadonlySet<string>,
): Promise<string[]> {
  let roles: EffectiveRoleSummary[];
  const roleIds = new Set<string>();
  if (groupAdapters(data)?.userGroups?.listEffectivePermissions) {
    for (const p of await resolveEffectivePermissions(data, params)) {
      if (p.role_id && allowed.has(p.permission_name)) roleIds.add(p.role_id);
    }
    if (roleIds.size === 0) return [];
    roles = await resolveUserRoles(data, params);
  } else {
    const sources = await readPermissionSources(data, params);
    for (const [roleId, permissions] of sources.permissionsByRole) {
      if (
        permissions.some(
          (p) =>
            p.resource_server_identifier === params.audience &&
            allowed.has(p.permission_name),
        )
      ) {
        roleIds.add(roleId);
      }
    }
    roles = sources.roles;
  }
  return ordinalSort(
    roles.filter((role) => roleIds.has(role.id)).map((role) => role.name),
  );
}
