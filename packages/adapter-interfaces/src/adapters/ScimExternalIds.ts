import { ScimExternalId, ScimExternalIdInsert } from "../types/ScimExternalId";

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
