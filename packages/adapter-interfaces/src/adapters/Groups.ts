import { Group, GroupInsert, GroupType, GroupUpdate } from "../types/Group";
import { ListParams } from "../types/ListParams";
import { Totals } from "../types";

export interface ListGroupsParams extends ListParams {
  /** Exact match on the connection; `""` selects groups without one. */
  connection_id?: string;
  /** Exact (case- and accent-sensitive) match on the name. */
  name?: string;
  /** Exact (case- and accent-sensitive) match on the external id. */
  external_id?: string;
  type?: GroupType;
  /** Case-insensitive substring match on name or external id. */
  search?: string;
}

export interface ListGroupsResponse extends Totals {
  groups: Group[];
}

/** Membership changes written together with a group. */
/**
 * The attributes a conditional group write expects to find: the write is
 * applied only while the group still has exactly this name and external id
 * (`undefined` = none), so a concurrent rename makes it resolve false.
 */
export interface GroupWriteCondition {
  name: string;
  external_id?: string;
}

export interface GroupMemberChanges {
  /** User ids to add; existing members are left as they are. */
  add?: string[];
  /** User ids to remove; ids that are not members are ignored. */
  remove?: string[];
}

/**
 * User groups (#1883). Optional on `DataAdapters`; the group routes answer
 * 501 when it is missing.
 *
 * List methods support offset (`page`/`per_page`, ordered by name, then id)
 * and checkpoint (`from`/`take`, ordered by id) pagination. On checkpoint
 * lists `from` also accepts `encodeCursor({ i: <group id> })` to start after
 * that id.
 */
export interface GroupsAdapter {
  /**
   * Create a group. The id is generated (`grp_…`) when omitted and `type`
   * defaults to `tenant`. Throws an HTTPException 409 when the name, or the
   * external id, is already used by another group of the same connection
   * (tenant groups count as connection `""`). Names and external ids
   * compare exactly: values differing only by case are different groups.
   * Throws an HTTPException 400 when `type` and `connection_id` disagree: a
   * connection group needs a `connection_id`, any other group must not have
   * one.
   */
  create(tenantId: string, group: GroupInsert): Promise<Group>;
  get(tenantId: string, groupId: string): Promise<Group | null>;
  list(
    tenantId: string,
    params?: ListGroupsParams,
  ): Promise<ListGroupsResponse>;
  /**
   * Update a group. Resolves false when it does not exist, or no longer
   * matches `condition`. Throws an HTTPException 409 on a name or external id
   * conflict, as `create` does.
   */
  update(
    tenantId: string,
    groupId: string,
    updates: GroupUpdate,
    condition?: GroupWriteCondition,
  ): Promise<boolean>;
  /**
   * Remove a group together with its memberships and role assignments, in one
   * atomic write. Resolves false when it did not exist.
   */
  remove(tenantId: string, groupId: string): Promise<boolean>;
  /**
   * Create a group with its first members in one atomic write (one batch on
   * D1): the group and its memberships are stored together or not at all.
   * Errors as {@link create}.
   */
  createWithMembers(
    tenantId: string,
    group: GroupInsert,
    userIds: string[],
  ): Promise<Group>;
  /**
   * Update a group's attributes and change its members in one atomic write
   * (one batch on D1): all of it is stored or none of it. Always bumps
   * `updated_at`. Resolves false, writing nothing, when the group does not
   * exist when the write runs, or no longer matches `condition`. Errors as
   * {@link update}.
   */
  updateWithMembers(
    tenantId: string,
    groupId: string,
    updates: GroupUpdate,
    members: GroupMemberChanges,
    condition?: GroupWriteCondition,
  ): Promise<boolean>;
}
