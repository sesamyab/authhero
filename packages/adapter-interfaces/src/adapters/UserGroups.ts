import { Group, UserGroup } from "../types/Group";
import { ListParams } from "../types/ListParams";
import { Totals } from "../types";

export interface ListGroupMembersResponse extends Totals {
  /** Memberships of the group, ordered by user_id ascending. */
  members: UserGroup[];
}

export interface UserGroupWithMembership extends Group {
  /** When the user was added to the group. */
  membership_created_at: string;
}

export interface ListUserGroupsResponse extends Totals {
  groups: UserGroupWithMembership[];
}

/** One membership, as `listMembersOfGroups` reads it. */
export type GroupMembership = Pick<UserGroup, "group_id" | "user_id">;

/**
 * A role that applies to a user in a token: assigned directly (`user_roles`)
 * or inherited from one of the user's groups (`group_roles`).
 */
export interface EffectiveRole {
  role_id: string;
  /** Name of the role. */
  name: string;
  /** `""` for a tenant-level assignment, `"<id>"` for an organization one. */
  organization_id: string;
  /**
   * The group the role is assigned to, when it is inherited: one of the
   * user's groups or a group they are nested in. Absent for a direct
   * assignment.
   */
  group_id?: string;
  /**
   * How far `group_id` is above the user's own group: 0 when the role is
   * assigned to a group the user is a member of, 1 for its parent, and so on.
   * Absent for a direct assignment.
   */
  depth?: number;
}

/** A permission that applies to a user in a token, with where it came from. */
export interface EffectivePermission {
  resource_server_identifier: string;
  permission_name: string;
  /** The role it comes through; absent for a direct `user_permissions` row. */
  role_id?: string;
  /** The group the role is assigned to, when it is inherited. */
  group_id?: string;
  /** Distance of `group_id` above the user's own group (see EffectiveRole). */
  depth?: number;
}

export interface EffectivePermissionsParams {
  /**
   * Resource server identifier the permissions are for. Compared exactly:
   * rows stored under an identifier that differs only by case must not be
   * returned. When omitted, permissions for every resource server are
   * returned (`GET /users/{id}/effective-permissions`); token issuance always
   * sets it.
   */
  audience?: string;
  /**
   * The token's organization. Assignments are read for `""` (tenant-level)
   * and, when this is set, for this organization too.
   */
  organizationId?: string;
}

/**
 * Group memberships (#1883). Optional on `DataAdapters`, together with
 * `groups` and `groupRoles`.
 */
export interface UserGroupsAdapter {
  /**
   * Add users to a group. Idempotent: users that are already members are
   * left as they are. Large lists are written in chunks; each chunk is
   * atomic.
   */
  assign(
    tenantId: string,
    groupId: string,
    userIds: string[],
  ): Promise<boolean>;
  /** Remove users from a group. Users that are not members are ignored. */
  remove(
    tenantId: string,
    groupId: string,
    userIds: string[],
  ): Promise<boolean>;
  /**
   * Members of a group, ordered by user_id. Offset (`page`/`per_page`) or
   * checkpoint (`from`/`take`) pagination.
   */
  listMembers(
    tenantId: string,
    groupId: string,
    params?: ListParams,
  ): Promise<ListGroupMembersResponse>;
  /**
   * Every membership of the given groups, ordered by group_id and then
   * user_id, so each group's members come in `listMembers` order. Not
   * paginated: the adapter splits the work into as many queries as its
   * backend needs.
   *
   * Optional: without it, callers read one group at a time with
   * `listMembers`.
   */
  listMembersOfGroups?(
    tenantId: string,
    groupIds: string[],
  ): Promise<GroupMembership[]>;
  /**
   * Groups a user is a direct member of, ordered by group id. Offset or
   * checkpoint pagination. Memberships of groups that no longer exist are
   * skipped.
   */
  listGroups(
    tenantId: string,
    userId: string,
    params?: ListParams,
  ): Promise<ListUserGroupsResponse>;
  /**
   * The roles that apply to a user in a token, in one read: direct
   * `user_roles` plus the `group_roles` of the user's groups and of every
   * group those are nested in (through `group_closure`). Assignments are
   * read for `""` (tenant-level) and, when `organizationId` is set, for that
   * organization too. One row per assignment, so a role reached through two
   * paths appears twice. Assignments to deleted roles are skipped.
   *
   * Optional: without it, token issuance falls back to listing roles per
   * scope.
   */
  listEffectiveRoles?(
    tenantId: string,
    userId: string,
    organizationId?: string,
  ): Promise<EffectiveRole[]>;
  /**
   * The permissions that apply to a user in a token for one audience, in one
   * read: direct `user_permissions` plus the permissions of the effective
   * roles (see `listEffectiveRoles`). The same scope rule applies to every
   * source. One row per source, so a permission can appear more than once.
   *
   * Lives on `userGroups` rather than `userPermissions` because the auth API
   * caches `userPermissions` reads; this read has to see role and group
   * changes as soon as they are written, as the per-role path does.
   *
   * Optional: without it, token issuance falls back to one
   * `rolePermissions.list` per role.
   */
  listEffectivePermissions?(
    tenantId: string,
    userId: string,
    params: EffectivePermissionsParams,
  ): Promise<EffectivePermission[]>;
}
