import {
  ExternalIdStatus,
  ScimExternalId,
  ScimExternalIdInsert,
} from "../types/ScimExternalId";

export interface ScimExternalIdsAdapter {
  create: (
    tenant_id: string,
    externalId: ScimExternalIdInsert,
  ) => Promise<ScimExternalId>;
  getByExternalId: (
    tenant_id: string,
    connection_id: string,
    external_id: string,
  ) => Promise<ScimExternalId | null>;
  getByUserId: (
    tenant_id: string,
    connection_id: string,
    user_id: string,
  ) => Promise<ScimExternalId | null>;
  remove: (
    tenant_id: string,
    connection_id: string,
    user_id: string,
  ) => Promise<boolean>;
  /**
   * The mappings of these external ids, in any order; ids without one are
   * left out. Needed by directory sync.
   */
  listByExternalIds?: (
    tenant_id: string,
    connection_id: string,
    external_ids: string[],
  ) => Promise<ScimExternalId[]>;
  /**
   * The mappings of these user ids, in any order; ids without one are left
   * out. Optional: directory sync reads a page's claims with it in one query
   * instead of one per user, and falls back to `getByUserId` without it.
   */
  listByUserIds?: (
    tenant_id: string,
    connection_id: string,
    user_ids: string[],
  ) => Promise<ScimExternalId[]>;
  /**
   * The connection's mappings ordered by user id, after `after_user_id`.
   * Needed by directory sync.
   */
  listByConnection?: (
    tenant_id: string,
    connection_id: string,
    params: { after_user_id?: string; take: number },
  ) => Promise<ScimExternalId[]>;
  /** Needed by directory sync. */
  setStatus?: (
    tenant_id: string,
    connection_id: string,
    user_id: string,
    status: ExternalIdStatus,
  ) => Promise<boolean>;
  /** Remove every mapping of the connection. Needed by directory sync. */
  removeByConnection?: (
    tenant_id: string,
    connection_id: string,
  ) => Promise<void>;
  /**
   * Remove the mapping of a user that no longer exists. Answers false, and
   * removes nothing, while `user_id` exists in the tenant. The check and the
   * removal must be one atomic operation: a user created concurrently must
   * never lose its mapping.
   */
  removeOrphaned: (
    tenant_id: string,
    connection_id: string,
    user_id: string,
  ) => Promise<boolean>;
}
