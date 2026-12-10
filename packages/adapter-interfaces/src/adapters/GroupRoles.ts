import { Group, Role } from "../types";
import { ListParams } from "../types/ListParams";

export interface ListGroupRolesResponse {
  /** Distinct roles, ordered by role id. */
  roles: Role[];
  /** Opaque checkpoint cursor for the next page; absent on the last page. */
  next?: string;
}

export interface ListRoleGroupsResponse {
  /** Distinct groups, ordered by group id. */
  groups: Group[];
  /** Opaque checkpoint cursor for the next page; absent on the last page. */
  next?: string;
}

/**
 * Roles assigned to groups (#1883). Same shape as `user_roles`: an
 * assignment's `organizationId` is `""` for a tenant-level role and `"<id>"`
 * for a role that only applies in that organization.
 *
 * The `organizationId` filter on the list methods follows the rule of
 * `UserRolesAdapter.list`: `undefined` = every scope, `""` = tenant-level
 * only, `"<id>"` = that organization only. On writes, `undefined` means `""`.
 *
 * Lists use checkpoint (`from`/`take`) pagination; `take` defaults to 50.
 * Assignments that point at a deleted role or group are skipped.
 */
export interface GroupRolesAdapter {
  /** Assign roles to a group. Idempotent. */
  assign(
    tenantId: string,
    groupId: string,
    roleIds: string[],
    organizationId?: string,
  ): Promise<boolean>;
  /** Remove role assignments. Assignments that do not exist are ignored. */
  remove(
    tenantId: string,
    groupId: string,
    roleIds: string[],
    organizationId?: string,
  ): Promise<boolean>;
  /** Roles assigned to a group, in the given scope. */
  listRoles(
    tenantId: string,
    groupId: string,
    params?: ListParams,
    organizationId?: string,
  ): Promise<ListGroupRolesResponse>;
  /** Groups a role is assigned to, in the given scope. */
  listGroups(
    tenantId: string,
    roleId: string,
    params?: ListParams,
    organizationId?: string,
  ): Promise<ListRoleGroupsResponse>;
  /**
   * Groups with at least one role assigned in the organization, ordered by
   * group id. Like the other id-ordered checkpoint lists, `from` also accepts
   * `encodeCursor({ i: <group id> })` to start after that id, so callers can
   * merge several sources from one checkpoint.
   */
  listOrganizationGroups(
    tenantId: string,
    organizationId: string,
    params?: ListParams,
  ): Promise<ListRoleGroupsResponse>;
}
