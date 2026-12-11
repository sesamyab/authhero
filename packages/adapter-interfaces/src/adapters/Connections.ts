import {
  Connection,
  ConnectionInsert,
  ConnectionInternalFields,
  CreateOptions,
  Totals,
} from "../types";
import { ListParams } from "../types/ListParams";

export interface ListConnectionsResponse extends Totals {
  connections: Connection[];
}

/** A connection as it was read: its `updated_at`. */
export interface ConnectionWriteCondition {
  updated_at: string;
}

export interface ConnectionsAdapter {
  create(
    tenant_id: string,
    params: ConnectionInsert & ConnectionInternalFields,
    options?: CreateOptions,
  ): Promise<Connection>;
  remove(tenant_id: string, connection_id: string): Promise<boolean>;
  get(tenant_id: string, connection_id: string): Promise<Connection | null>;
  /**
   * With `condition`, the update is applied only while the connection is
   * unchanged since it was read, and resolves whether it was.
   */
  update(
    tenant_id: string,
    connection_id: string,
    params: Partial<ConnectionInsert> & ConnectionInternalFields,
    condition?: ConnectionWriteCondition,
  ): Promise<boolean>;
  list(
    tenant_id: string,
    params?: ListParams,
  ): Promise<ListConnectionsResponse>;
}
