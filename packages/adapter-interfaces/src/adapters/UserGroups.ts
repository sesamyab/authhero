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
   * Groups a user is a direct member of, ordered by group id. Offset or
   * checkpoint pagination. Memberships of groups that no longer exist are
   * skipped.
   */
  listGroups(
    tenantId: string,
    userId: string,
    params?: ListParams,
  ): Promise<ListUserGroupsResponse>;
}
