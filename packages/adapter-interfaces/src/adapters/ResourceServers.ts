import { ListParams } from "../types/ListParams";
import { ResourceServer, ResourceServerInsert, Totals } from "../types";
import { CreateOptions } from "../types/ImportMetadata";

export interface ListResourceServersResponse extends Totals {
  resource_servers: ResourceServer[];
}

export interface UpdateResourceServerOptions {
  /**
   * Write only when the stored row still has this `updated_at`, and return
   * `false` otherwise. For a change that is based on what was read, such as
   * adding to `scopes`, which an update replaces as a whole.
   */
  expected_updated_at?: string;
}

export interface ResourceServersAdapter {
  create(
    tenant_id: string,
    params: ResourceServerInsert,
    options?: CreateOptions,
  ): Promise<ResourceServer>;
  get(tenant_id: string, id: string): Promise<ResourceServer | null>;
  list(
    tenant_id: string,
    params?: ListParams,
  ): Promise<ListResourceServersResponse>;
  update(
    tenant_id: string,
    id: string,
    resourceServer: Partial<ResourceServerInsert>,
    options?: UpdateResourceServerOptions,
  ): Promise<boolean>;
  remove(tenant_id: string, id: string): Promise<boolean>;
}
