import { DataAdapters } from "@authhero/adapter-interfaces";

/**
 * Cleans up after a deleted connection: its directory provisioning with the
 * selected groups, and the map from external ids to users.
 */
export async function removeDirectoryProvisioning(
  data: Pick<DataAdapters, "directoryProvisionings" | "scimExternalIds">,
  tenantId: string,
  connectionId: string,
): Promise<void> {
  await data.directoryProvisionings?.remove(tenantId, connectionId);
  await data.scimExternalIds?.removeByConnection?.(tenantId, connectionId);
}
