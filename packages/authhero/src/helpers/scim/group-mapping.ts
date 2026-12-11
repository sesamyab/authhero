import { Group, groupNameError } from "@authhero/adapter-interfaces";
import { ScimError } from "./responses";

export const SCIM_GROUP_SCHEMA_URN =
  "urn:ietf:params:scim:schemas:core:2.0:Group";

export interface ScimGroupMember {
  value: string;
  $ref: string;
  type: "User";
}

export interface ScimGroupResource {
  schemas: string[];
  id: string;
  externalId?: string;
  displayName: string;
  members?: ScimGroupMember[];
  meta: {
    resourceType: "Group";
    created: string;
    lastModified: string;
    location: string;
  };
}

/**
 * Render a connection group as a SCIM Group (RFC 7643 §4.2). `members` is
 * left out when the caller asked for `excludedAttributes=members` (Entra does
 * this on every lookup), which also spares the membership read.
 */
export function groupToScimResource(
  group: Group,
  baseUrl: string,
  memberIds: string[] | undefined,
): ScimGroupResource {
  return {
    schemas: [SCIM_GROUP_SCHEMA_URN],
    id: group.id,
    ...(group.external_id ? { externalId: group.external_id } : {}),
    displayName: group.name,
    ...(memberIds
      ? {
          members: memberIds.map((user_id) => ({
            value: user_id,
            $ref: `${baseUrl}/Users/${encodeURIComponent(user_id)}`,
            type: "User" as const,
          })),
        }
      : {}),
    meta: {
      resourceType: "Group",
      created: group.created_at,
      lastModified: group.updated_at,
      location: `${baseUrl}/Groups/${group.id}`,
    },
  };
}

/** Attributes a `/Groups` filter can address. */
export function groupToFilterAttributes(
  group: Group,
): Record<string, string | undefined> {
  return {
    id: group.id,
    displayName: group.name,
    externalId: group.external_id,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Look up an attribute case-insensitively, as SCIM attribute names are. */
export function scimAttr(
  resource: Record<string, unknown>,
  name: string,
): unknown {
  const wanted = name.toLowerCase();
  const key = Object.keys(resource).find((k) => k.toLowerCase() === wanted);
  return key === undefined ? undefined : resource[key];
}

/**
 * A SCIM `displayName`, checked with the shared group-name rule and returned
 * exactly as sent: never trimmed or normalized, since the client compares the
 * value it reads back with the one it sent.
 */
export function parseDisplayName(value: unknown): string {
  if (typeof value !== "string") {
    throw new ScimError(400, "displayName must be a string", "invalidValue");
  }
  const error = groupNameError(value);
  if (error) {
    throw new ScimError(400, `displayName ${error}`, "invalidValue");
  }
  return value;
}

export function parseExternalId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > 256) {
    throw new ScimError(
      400,
      "externalId must be a string of 1–256 characters",
      "invalidValue",
    );
  }
  return value;
}

/**
 * The user ids in a SCIM `members` value. Only user members are supported:
 * a member typed as anything other than `User` (a nested group) is rejected
 * rather than silently dropped.
 */
export function parseMemberIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const items = Array.isArray(value) ? value : [value];
  const ids: string[] = [];
  for (const item of items) {
    if (!isRecord(item)) {
      throw new ScimError(400, "Invalid member", "invalidValue");
    }
    const type = scimAttr(item, "type");
    if (type !== undefined && String(type).toLowerCase() !== "user") {
      throw new ScimError(
        400,
        "Only User members are supported",
        "invalidValue",
      );
    }
    const id = scimAttr(item, "value");
    if (typeof id !== "string" || id.length === 0) {
      throw new ScimError(400, "Member value is required", "invalidValue");
    }
    ids.push(id);
  }
  return ids;
}
