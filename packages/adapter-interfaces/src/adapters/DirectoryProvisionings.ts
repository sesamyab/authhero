import {
  DirectoryProvisioning,
  DirectoryProvisioningInsert,
  DirectoryProvisioningUpdate,
  DirectorySyncStatus,
  SynchronizedGroup,
} from "../types/DirectoryProvisioning";

export interface DirectoryCheckpointParams {
  /** Opaque cursor from a previous page's `next`. */
  from?: string;
  /** Page size. Defaults to 50. */
  take?: number;
}

export interface ListDirectoryProvisioningsResponse {
  directory_provisionings: DirectoryProvisioning[];
  /** Absent on the last page. */
  next?: string;
}

export interface ListSynchronizedGroupsParams extends DirectoryCheckpointParams {
  /** Case-insensitive prefixes; a group has to match each one given. */
  name_prefix?: string;
  email_prefix?: string;
}

export interface ListSynchronizedGroupsResponse {
  /** Ordered by id. */
  groups: SynchronizedGroup[];
  /** Absent on the last page. */
  next?: string;
}

/** Progress of a sync. Owned by the sync engine; adapters store it as is. */
export type DirectorySyncState = Record<string, unknown>;

/** A connection whose sync this process holds the lease for. */
export interface DirectorySyncClaim {
  provisioning: DirectoryProvisioning;
  /** Absent when the claim is for an automatic sync that has not begun. */
  state?: DirectorySyncState;
}

/**
 * Storage for directory sync: one configuration per connection with the
 * progress of its sync, and the groups picked for `selected`.
 *
 * At most one sync per connection is active. That is decided by conditional
 * updates of the configuration row, which are atomic on every database
 * without a transaction. All timestamps are ISO 8601 in UTC, so they compare
 * as strings.
 */
export interface DirectoryProvisioningsAdapter {
  /**
   * Resolves null, writing nothing, when the connection already has a
   * configuration.
   */
  create(
    tenant_id: string,
    provisioning: DirectoryProvisioningInsert,
  ): Promise<DirectoryProvisioning | null>;
  get(
    tenant_id: string,
    connection_id: string,
  ): Promise<DirectoryProvisioning | null>;
  /** Ordered by connection id. */
  list(
    tenant_id: string,
    params?: DirectoryCheckpointParams,
  ): Promise<ListDirectoryProvisioningsResponse>;
  update(
    tenant_id: string,
    connection_id: string,
    updates: DirectoryProvisioningUpdate,
  ): Promise<boolean>;
  /** Also removes the picked groups. A running sync notices and stops. */
  remove(tenant_id: string, connection_id: string): Promise<boolean>;

  listGroups(
    tenant_id: string,
    connection_id: string,
    params?: ListSynchronizedGroupsParams,
  ): Promise<ListSynchronizedGroupsResponse>;
  /** Replace all picked groups. */
  replaceGroups(
    tenant_id: string,
    connection_id: string,
    groups: SynchronizedGroup[],
  ): Promise<void>;
  /** Add groups; one that is already picked gets the new name, email, … */
  addGroups(
    tenant_id: string,
    connection_id: string,
    groups: SynchronizedGroup[],
  ): Promise<void>;
  /** Ids that are not picked are ignored. */
  removeGroups(
    tenant_id: string,
    connection_id: string,
    group_ids: string[],
  ): Promise<void>;

  /**
   * Queue a sync. Resolves false when one is already waiting or running,
   * unless it has made no progress since `stale_before`; then it is replaced.
   */
  requestSync(
    tenant_id: string,
    connection_id: string,
    request: {
      synchronization_id: string;
      state: DirectorySyncState;
      now: string;
      stale_before: string;
    },
  ): Promise<boolean>;
  /**
   * Connections with something to do and no valid lease: a sync that is
   * queued or was paused, or an automatic sync that is due. Longest waiting
   * first.
   */
  listDue(params: {
    now: string;
    limit: number;
    tenant_id?: string;
  }): Promise<{ tenant_id: string; connection_id: string }[]>;
  /**
   * Take the lease if the connection still is due (see {@link listDue}).
   * Resolves null when it is not, or somebody else holds the lease.
   */
  claim(
    tenant_id: string,
    connection_id: string,
    lease: { token: string; now: string; expires_at: string },
  ): Promise<DirectorySyncClaim | null>;
  /**
   * Save progress and extend the lease (an `expires_at` that has passed gives
   * it up). Resolves false, writing nothing, when the lease is lost.
   */
  checkpoint(
    tenant_id: string,
    connection_id: string,
    token: string,
    progress: {
      synchronization_id: string;
      state: DirectorySyncState;
      expires_at: string;
    },
  ): Promise<boolean>;
  /** Record the result and end the sync. Resolves false when the lease is lost. */
  finish(
    tenant_id: string,
    connection_id: string,
    token: string,
    result: {
      status: DirectorySyncStatus;
      error?: string;
      finished_at: string;
      next_synchronization_at: string;
    },
  ): Promise<boolean>;
}
