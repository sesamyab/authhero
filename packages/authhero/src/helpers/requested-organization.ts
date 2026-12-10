import type { DataAdapters } from "@authhero/adapter-interfaces";

/** An organization a login or token request asked for, resolved. */
export interface RequestedOrganization {
  id: string;
  name: string;
}

/**
 * Resolve the `organization` parameter of an authorization request (an id or
 * a name) once, so token issuance and the post-login Actions of the same
 * login use the same organization.
 *
 * An organization that doesn't exist still yields its requested value as the
 * id, so the membership check that follows refuses it instead of silently
 * issuing tokens without an organization.
 */
export async function resolveRequestedOrganization(
  data: DataAdapters,
  tenantId: string,
  requested: string | undefined,
): Promise<RequestedOrganization | undefined> {
  if (!requested) {
    return undefined;
  }
  const organization = await data.organizations.get(tenantId, requested);
  if (organization) {
    return { id: organization.id, name: organization.name };
  }
  return { id: requested, name: "Unknown" };
}
