import {
  Address,
  DirectoryMappingEntry,
  addressSchema,
} from "@authhero/adapter-interfaces";

/**
 * Auth0's default mapping for `google-apps`, in Auth0's order. Several
 * attributes are stored under two names, as Auth0 does.
 */
export const GOOGLE_DEFAULT_MAPPING: readonly DirectoryMappingEntry[] = [
  { auth0: "app_metadata.external_id", idp: "id" },
  { auth0: "email", idp: "primaryEmail" },
  { auth0: "primaryEmail", idp: "primaryEmail" },
  { auth0: "name", idp: "name.fullName" },
  { auth0: "given_name", idp: "name.givenName" },
  { auth0: "family_name", idp: "name.familyName" },
  { auth0: "isAdmin", idp: "isAdmin" },
  { auth0: "is_admin", idp: "isAdmin" },
  { auth0: "isDelegatedAdmin", idp: "isDelegatedAdmin" },
  { auth0: "agreedToTerms", idp: "agreedToTerms" },
  { auth0: "tou_accepted", idp: "agreedToTerms" },
  { auth0: "suspended", idp: "suspended" },
  { auth0: "is_suspended", idp: "suspended" },
  { auth0: "blocked", idp: "suspended" },
  { auth0: "suspensionReason", idp: "suspensionReason" },
  { auth0: "archived", idp: "archived" },
  { auth0: "ipWhitelisted", idp: "ipWhitelisted" },
  { auth0: "is_ipWhitelisted", idp: "ipWhitelisted" },
  ...[
    "kind",
    "etag",
    "customerId",
    "orgUnitPath",
    "emails",
    "phones",
    "externalIds",
    "aliases",
    "addresses",
    "organizations",
    "nonEditableAliases",
    "relations",
    "languages",
    "posixAccounts",
    "notes",
    "websites",
    "locations",
    "keywords",
    "gender",
    "ims",
    "creationTime",
    "lastLoginTime",
    "changePasswordAtNextLogin",
    "isMailboxSetup",
    "includeInGlobalAddressList",
    "thumbnailPhotoUrl",
    "thumbnailPhotoEtag",
    "isEnrolledIn2Sv",
    "isEnforcedIn2Sv",
    "recoveryEmail",
    "recoveryPhone",
    "sshPublicKeys",
    "customSchemas",
  ].map((attribute) => ({ auth0: attribute, idp: attribute })),
];

/** Fields of the AuthHero user that hold a string. */
const STRING_FIELDS = [
  "name",
  "given_name",
  "family_name",
  "middle_name",
  "nickname",
  "preferred_username",
  "username",
  "picture",
  "profile",
  "website",
  "gender",
  "birthdate",
  "zoneinfo",
  "locale",
  "phone_number",
] as const;
type StringField = (typeof STRING_FIELDS)[number];

const isStringField = (field: string): field is StringField =>
  STRING_FIELDS.some((it) => it === field);

/** Not for an identity provider to decide. */
const RESERVED_FIELDS: ReadonlySet<string> = new Set([
  "user_id",
  "tenant_id",
  "provider",
  "connection",
  "identities",
  "is_social",
  "linked_to",
  "profileData",
  "password",
  "email_verified",
  "phone_verified",
  "verify_email",
  "multifactor",
  "created_at",
  "updated_at",
  "last_login",
  "last_ip",
  "login_count",
  "registration_completed_at",
]);

const UNSAFE_SEGMENTS: ReadonlySet<string> = new Set([
  "",
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Directory attributes that change without anything about the user having
 * changed. They are stored, but never the reason for a write.
 */
const VOLATILE_ATTRIBUTES: ReadonlySet<string> = new Set([
  "etag",
  "lastLoginTime",
  "thumbnailPhotoEtag",
]);

/**
 * Whether a mapping can be used. `email` has to be the primary email: it is
 * the one the directory vouches for, and it is stored as verified, which lets
 * the user be linked to other accounts with that address.
 */
export function isValidMapping(
  mapping: readonly DirectoryMappingEntry[],
): boolean {
  const targets = new Set<string>();
  return mapping.every(({ auth0, idp }) => {
    const [root = "", ...rest] = auth0.split(".");
    if (targets.has(auth0)) return false;
    targets.add(auth0);
    if (
      [...auth0.split("."), ...idp.split(".")].some((it) =>
        UNSAFE_SEGMENTS.has(it),
      )
    ) {
      return false;
    }
    if (root === "app_metadata" || root === "user_metadata") {
      return rest.length > 0;
    }
    if (RESERVED_FIELDS.has(root)) return false;
    if (auth0 === "email") return idp === "primaryEmail";
    return (
      rest.length === 0 ||
      !(
        isStringField(root) ||
        root === "email" ||
        root === "blocked" ||
        root === "address"
      )
    );
  });
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPath(source: JsonObject, path: string): unknown {
  let value: unknown = source;
  for (const segment of path.split(".")) {
    if (Array.isArray(value)) {
      value = value[Number(segment)];
    } else if (isObject(value) && Object.hasOwn(value, segment)) {
      value = value[segment];
    } else {
      return undefined;
    }
  }
  return value;
}

/** A copy of `target` with one value set, or removed when undefined. */
function withPath(
  target: JsonObject,
  [segment = "", ...rest]: string[],
  value: unknown,
): JsonObject {
  const copy = { ...target };
  const child = copy[segment];
  const next =
    rest.length > 0
      ? withPath(isObject(child) ? child : {}, rest, value)
      : value;
  if (next === undefined) delete copy[segment];
  else copy[segment] = next;
  return copy;
}

interface Placed {
  path: string[];
  value: unknown;
  volatile: boolean;
}

/** What the directory says about a user, as AuthHero fields. */
export interface MappedUser {
  fields: Partial<Record<StringField, string>> & { address?: Address };
  app_metadata: Placed[];
  user_metadata: Placed[];
  /** Everything that is not an AuthHero field. */
  profile: Placed[];
  blocked: boolean;
}

export function mapDirectoryUser(
  mapping: readonly DirectoryMappingEntry[],
  user: { attributes: JsonObject; suspended: boolean },
): MappedUser {
  const result: MappedUser = {
    fields: {},
    app_metadata: [],
    user_metadata: [],
    profile: [],
    blocked: user.suspended,
  };
  for (const { auth0, idp } of mapping) {
    const value = readPath(user.attributes, idp);
    const [root = "", ...rest] = auth0.split(".");
    const volatile = VOLATILE_ATTRIBUTES.has(idp);
    if (root === "app_metadata" || root === "user_metadata") {
      result[root].push({ path: rest, value, volatile });
    } else if (auth0 === "blocked") {
      result.blocked ||= value === true;
    } else if (auth0 === "email") {
      // Set from the directory's primary email, see isValidMapping.
    } else if (isStringField(auth0) && typeof value === "string") {
      if (value.trim() !== "") result.fields[auth0] = value;
    } else if (auth0 === "address" && isObject(value)) {
      const address = addressSchema.safeParse(value);
      if (address.success) result.fields.address = address.data;
    } else if (!isStringField(auth0) || value !== undefined) {
      // Also values that don't fit the field, such as Google's `gender`,
      // which is an object.
      result.profile.push({ path: auth0.split("."), value, volatile });
    }
  }
  return result;
}

/**
 * `current` with the mapped values in place, or undefined when nothing but
 * volatile values would change. Other keys are left alone.
 */
export function mergePlaced(
  current: unknown,
  placed: Placed[],
): JsonObject | undefined {
  const base = isObject(current) ? current : {};
  const changed = placed.some(
    ({ path, value, volatile }) =>
      !volatile && !sameJson(readPath(base, path.join(".")), value),
  );
  if (!changed) return undefined;
  return placed.reduce(
    (merged, { path, value }) => withPath(merged, path, value),
    base,
  );
}

/** Deep equality of JSON values; the order of keys does not matter. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((it, i) => sameJson(it, b[i]));
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
  );
}

/** The user's `profileData`, which is stored as a JSON string. */
export function parseProfileData(value: string | undefined): JsonObject {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
