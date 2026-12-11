import { User } from "@authhero/adapter-interfaces";
import { ScimFilterValue } from "./filter";
import {
  CompiledScimMapping,
  mappedFilterAttributes,
  mappedSchemas,
  mappedUserAttributes,
  scimBoolean,
} from "./mapping";

export const SCIM_USER_SCHEMA_URN =
  "urn:ietf:params:scim:schemas:core:2.0:User";

export interface ScimEmail {
  value: string;
  primary?: boolean;
  type?: string;
}

export interface ScimUserResource {
  schemas: string[];
  id: string;
  externalId?: string;
  userName?: string;
  name?: { givenName?: string; familyName?: string };
  displayName?: string;
  emails?: ScimEmail[];
  active: boolean;
  meta: {
    resourceType: "User";
    created?: string;
    lastModified?: string;
    location: string;
  };
  /** Attributes a custom mapping adds, e.g. the enterprise extension. */
  [attribute: string]: unknown;
}

/**
 * The subset of user fields SCIM writes. `blocked` carries the inverse of the
 * SCIM `active` attribute (active:false → blocked:true); `externalId` is
 * persisted out-of-band in the scim_external_ids table by the route, not on
 * the user row.
 */
export interface MappedUserFields {
  email?: string;
  username?: string;
  given_name?: string;
  family_name?: string;
  name?: string;
  blocked?: boolean;
  externalId?: string;
}

function primaryEmail(emails: ScimEmail[] | undefined): string | undefined {
  if (!emails || emails.length === 0) return undefined;
  const chosen = emails.find((e) => e.primary) ?? emails[0];
  return chosen?.value;
}

/**
 * Project an AuthHero user to a SCIM User resource. Mirrors Auth0's default
 * mapping: SCIM `id` is the AuthHero `user_id`, `active` is the inverse of
 * `blocked`, and `externalId` comes from the connection's external-id table.
 */
export function userToScimResource(
  user: User,
  externalId: string | undefined,
  location: string,
  mapping?: CompiledScimMapping | null,
): ScimUserResource {
  if (mapping) {
    const attributes = mappedUserAttributes(mapping, user, externalId);
    return {
      ...attributes,
      schemas: mappedSchemas(attributes),
      id: user.user_id,
      active: !user.blocked,
      meta: {
        resourceType: "User",
        created: user.created_at,
        lastModified: user.updated_at,
        location,
      },
    };
  }

  const emails: ScimEmail[] | undefined = user.email
    ? [{ value: user.email, primary: true, type: "work" }]
    : undefined;

  const name =
    user.given_name || user.family_name
      ? { givenName: user.given_name, familyName: user.family_name }
      : undefined;

  return {
    schemas: [SCIM_USER_SCHEMA_URN],
    id: user.user_id,
    externalId,
    userName: user.email ?? user.username,
    name,
    displayName: user.name,
    emails,
    active: !user.blocked,
    meta: {
      resourceType: "User",
      created: user.created_at,
      lastModified: user.updated_at,
      location,
    },
  };
}

/**
 * Map a SCIM User resource (as sent on create/replace, or the result of
 * applying a PATCH) to AuthHero user fields. `userName` becomes `email` when it
 * looks like an address, otherwise `username`. `active` maps to the inverse of
 * `blocked`.
 *
 * Attributes the resource does not carry are **omitted from the result**, not
 * set to `undefined`: the callers spread this straight into `users.update`, and
 * an explicit key would be indistinguishable from "clear this field". Absent
 * therefore means "leave unchanged" — a partial PATCH never unblocks a user or
 * wipes their name.
 */
const USER_ATTRIBUTES = [
  "userName",
  "externalId",
  "name",
  "displayName",
  "emails",
  "active",
];
const NAME_ATTRIBUTES = ["givenName", "familyName"];
const EMAIL_ATTRIBUTES = ["value", "type", "primary"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withCanonicalKeys(
  record: Record<string, unknown>,
  names: string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    // Not a SCIM attribute; assigning it would replace out's prototype.
    if (key === "__proto__") continue;
    const lower = key.toLowerCase();
    out[names.find((name) => name.toLowerCase() === lower) ?? key] = value;
  }
  return out;
}

/**
 * The user attributes AuthHero reads, renamed to their canonical spelling.
 * SCIM attribute names are case-insensitive (RFC 7643, section 2.1), so
 * `EXTERNALID` is `externalId`. Values are left unchanged.
 */
export function canonicalizeScimUserResource(
  resource: Record<string, unknown>,
): Record<string, unknown> {
  const out = withCanonicalKeys(resource, USER_ATTRIBUTES);
  if (isRecord(out.name)) {
    out.name = withCanonicalKeys(out.name, NAME_ATTRIBUTES);
  }
  if (Array.isArray(out.emails)) {
    out.emails = out.emails.map((email: unknown) =>
      isRecord(email) ? withCanonicalKeys(email, EMAIL_ATTRIBUTES) : email,
    );
  }
  return out;
}

export function scimResourceToUserFields(resource: {
  userName?: string;
  externalId?: string;
  name?: { givenName?: string; familyName?: string };
  displayName?: string;
  emails?: ScimEmail[];
  active?: unknown;
}): MappedUserFields {
  const userName = resource.userName;
  const isEmailUserName = !!userName && userName.includes("@");
  const email =
    primaryEmail(resource.emails) ?? (isEmailUserName ? userName : undefined);

  const fields: MappedUserFields = {};
  if (email !== undefined) fields.email = email;
  if (userName !== undefined && !isEmailUserName) fields.username = userName;
  if (resource.name?.givenName !== undefined)
    fields.given_name = resource.name.givenName;
  if (resource.name?.familyName !== undefined)
    fields.family_name = resource.name.familyName;
  if (resource.displayName !== undefined) fields.name = resource.displayName;
  // Some IdPs send `"False"` as a string; `!"False"` would unblock the user.
  const active = scimBoolean(resource.active);
  if (active !== undefined) fields.blocked = !active;
  if (resource.externalId !== undefined)
    fields.externalId = resource.externalId;
  return fields;
}

/**
 * Flatten a user (+ its externalId) to the attribute map the filter evaluator
 * expects. Keys mirror the SCIM attribute names real IdPs filter on.
 */
export function userToFilterAttributes(
  user: User,
  externalId: string | undefined,
  mapping?: CompiledScimMapping | null,
): Record<string, ScimFilterValue | ScimFilterValue[] | undefined> {
  if (mapping) {
    return mappedFilterAttributes(
      mapping,
      mappedUserAttributes(mapping, user, externalId),
    );
  }
  return {
    userName: user.email ?? user.username,
    externalId,
    active: !user.blocked,
    email: user.email,
    "emails.value": user.email,
  };
}
