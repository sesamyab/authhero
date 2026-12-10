import type { DataAdapters } from "@authhero/adapter-interfaces";
import { JSONHTTPException } from "../errors/json-http-exception";

/** An organization a login or token request asked for, resolved. */
export interface RequestedOrganization {
  id: string;
  name: string;
}

/**
 * Resolve the `organization` parameter of an authorization request (an id or
 * a name) once, so the tokens and the post-login Actions of the same login
 * use the same organization.
 *
 * An organization that doesn't exist is refused with the error refresh-token
 * and token-exchange grants give: its requested value must never be signed
 * into `org_id`, which a user allowed into every organization would otherwise
 * get past the membership check.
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
  if (!organization) {
    throw new JSONHTTPException(400, {
      error: "invalid_request",
      error_description: `Organization '${requested}' not found`,
    });
  }
  return { id: organization.id, name: organization.name };
}
