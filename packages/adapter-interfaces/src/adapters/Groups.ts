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

export interface RemoveGroupOptions {
  /**
   * Also remove every group nested below it, with their memberships and role
   * assignments. Without it, removing a group that has child groups throws an
   * HTTPException 409.
   */
  recursive?: boolean;
}

export interface SetGroupParentOptions {
  /**
   * Most ancestors any group may have after the change. Defaults to
   * `DEFAULT_GROUP_MAX_DEPTH`.
   */
  maxDepth?: number;
  /**
   * Only attach the group when it has no parent yet. When it already has one,
   * throws an HTTPException 409 and changes nothing. Used when a group is
   * added as a member of another group.
   */
  requireNoParent?: boolean;
  /**
   * Only change the group when its current parent is this group. When it is
   * not, resolves false and changes nothing. Used when a group is removed
   * from another group's members.
   */
  ifParentId?: string;
  /**
   * Attribute changes written in the same atomic write as the move. A name
   * or external id conflict throws an HTTPException 409, as `update` does,
   * and leaves the group where it was.
   */
  updates?: GroupUpdate;
}

export interface ListChildGroupsResponse {
  /** Direct child groups, ordered by id. */
  groups: Group[];
  /** Opaque checkpoint cursor for the next page; absent on the last page. */
  next?: string;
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

/**
 * The lease of a directory sync run: a write with it is applied only while
 * the connection's directory provisioning is still held with this token, so
 * a run that another run has taken over changes nothing.
 */
export interface GroupWriteLease {
  connection_id: string;
  token: string;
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
   * atomic write. Resolves false when it did not exist. Throws an
   * HTTPException 409 when it has child groups, unless `recursive` is set.
   */
  remove(
    tenantId: string,
    groupId: string,
    options?: RemoveGroupOptions,
  ): Promise<boolean>;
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
   * exist when the write runs, no longer matches `condition`, or `lease` is
   * no longer held. The lease is checked in the same atomic write. Errors as
   * {@link update}.
   */
  updateWithMembers(
    tenantId: string,
    groupId: string,
    updates: GroupUpdate,
    members: GroupMemberChanges,
    condition?: GroupWriteCondition,
    lease?: GroupWriteLease,
  ): Promise<boolean>;
  /**
   * Nesting (#1883 phase 2, an AuthHero extension). Groups form a forest:
   * `parent_id` is the source of truth and each group has at most one parent.
   * A member of a group is a member of every ancestor group and inherits
   * their role assignments.
   *
   * Move `groupId` (with everything nested below it) under `parentId`, or to
   * the top level when `parentId` is null. One atomic write that re-checks
   * every rule against the current state, so concurrent moves can't create a
   * cycle or exceed the depth limit. Throws an HTTPException:
   *
   * - 404 when the group or the parent does not exist,
   * - 400 when the parent is the group itself or nested below it (a cycle),
   * - 400 when a group would end up with more than `maxDepth` ancestors,
   * - 409 with `requireNoParent` when the group already has a parent.
   *
   * Resolves false (no change) when `ifParentId` is set and does not match,
   * true otherwise. Optional: the nesting routes answer 501 without it.
   */
  setParent?(
    tenantId: string,
    groupId: string,
    parentId: string | null,
    options?: SetGroupParentOptions,
  ): Promise<boolean>;
  /**
   * Groups whose parent is `groupId`, with checkpoint (`from`/`take`)
   * pagination ordered by id. `take` defaults to 50.
   */
  listChildren?(
    tenantId: string,
    groupId: string,
    params?: ListParams,
  ): Promise<ListChildGroupsResponse>;
}
