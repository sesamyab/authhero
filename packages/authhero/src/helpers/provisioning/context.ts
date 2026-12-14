import { Context } from "hono";
import { Connection, DataAdapters } from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../../types";

export type ProvisioningCtx = Context<{
  Bindings: Bindings;
  Variables: Variables;
}>;

/**
 * The connection whose users and groups are provisioned by its identity
 * provider, whichever way they arrive (SCIM or directory sync).
 */
export interface ProvisioningContext {
  tenant_id: string;
  connection_id: string;
  connection: Connection;
  data: DataAdapters & {
    scimExternalIds: NonNullable<DataAdapters["scimExternalIds"]>;
  };
}
