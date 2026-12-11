import { ScimMappingEntry, User } from "@authhero/adapter-interfaces";
import { DEFAULT_SCIM_MAPPING } from "./default-mapping";
import { ScimFilterNode, ScimFilterValue } from "./filter";
import { ScimError } from "./responses";

/**
 * A connection's SCIM attribute mapping (`{ scim, auth0 }` entries, the shape
 * Auth0 uses), compiled into something the SCIM routes can apply in both
 * directions. Everything here is a pure function of the mapping, the SCIM
 * resource and the user; the routes do the reads and writes.
 *
 * Rules, following Auth0's inbound SCIM:
 * - SCIM side: core User attributes (RFC 7643 §4.1) and the enterprise
 *   extension (§4.3). Sub-attributes of multi-valued attributes are addressed
 *   with an `eq` filter, e.g. `emails[type eq "work"].value`. Extension
 *   attributes use the RFC 7644 form
 *   `urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department`.
 *   `id`, `meta`, `schemas`, `password` and `groups` cannot be mapped.
 * - User side: a fixed set of root profile fields, or a path inside
 *   `app_metadata` / `user_metadata`. Identity and internal fields are never
 *   writable.
 * - Each SCIM attribute appears once. Several SCIM attributes may fill the same
 *   user field (the default maps `userName` and the primary email to `email`);
 *   when more than one carries a value, the later entry wins.
 * - Unmapped attributes are ignored in requests and left out of responses.
 *
 * AuthHero-specific rules, kept from the default behaviour:
 * - `active` ↔ `blocked` (inverted) always applies, mapped or not, so a
 *   deactivation can never be lost to a mapping that leaves it out.
 * - `externalId` is always stored as the user's SCIM external id. Mapping it
 *   additionally copies the value into the target field.
 * - `userName` mapped to `email` stores a value that is not an address in
 *   `username` instead, and reads `username` back when there is no email.
 * - `emails[primary eq true].value` falls back to the first email when no
 *   email is flagged primary.
 */

export const SCIM_CORE_USER_URN = "urn:ietf:params:scim:schemas:core:2.0:User";
export const SCIM_ENTERPRISE_USER_URN =
  "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";

const MAX_MAPPING_ENTRIES = 100;
const MAX_METADATA_DEPTH = 5;

// ---------------------------------------------------------------------------
// SCIM attribute catalogue
// ---------------------------------------------------------------------------

type AttributeShape =
  | { kind: "simple" }
  | { kind: "complex"; subs: readonly string[] }
  | { kind: "multi"; subs: readonly string[] };

const MULTI_SUBS = ["value", "display", "type", "primary"] as const;
const ADDRESS_SUBS = [
  "formatted",
  "streetAddress",
  "locality",
  "region",
  "postalCode",
  "country",
  "type",
  "primary",
] as const;

const CORE_ATTRIBUTES: Record<string, AttributeShape> = {
  userName: { kind: "simple" },
  externalId: { kind: "simple" },
  displayName: { kind: "simple" },
  nickName: { kind: "simple" },
  profileUrl: { kind: "simple" },
  title: { kind: "simple" },
  userType: { kind: "simple" },
  preferredLanguage: { kind: "simple" },
  locale: { kind: "simple" },
  timezone: { kind: "simple" },
  active: { kind: "simple" },
  name: {
    kind: "complex",
    subs: [
      "formatted",
      "familyName",
      "givenName",
      "middleName",
      "honorificPrefix",
      "honorificSuffix",
    ],
  },
  emails: { kind: "multi", subs: MULTI_SUBS },
  phoneNumbers: { kind: "multi", subs: MULTI_SUBS },
  ims: { kind: "multi", subs: MULTI_SUBS },
  photos: { kind: "multi", subs: MULTI_SUBS },
  addresses: { kind: "multi", subs: ADDRESS_SUBS },
  entitlements: { kind: "multi", subs: MULTI_SUBS },
  roles: { kind: "multi", subs: MULTI_SUBS },
  x509Certificates: { kind: "multi", subs: MULTI_SUBS },
};

const ENTERPRISE_ATTRIBUTES: Record<string, AttributeShape> = {
  employeeNumber: { kind: "simple" },
  costCenter: { kind: "simple" },
  organization: { kind: "simple" },
  division: { kind: "simple" },
  department: { kind: "simple" },
  manager: { kind: "complex", subs: ["value", "$ref", "displayName"] },
};

/** Sent only by the server, or managed elsewhere (Groups). */
const UNMAPPABLE_ATTRIBUTES = new Set([
  "id",
  "meta",
  "schemas",
  "password",
  "groups",
]);

function canonical(
  names: Iterable<string>,
  wanted: string,
): string | undefined {
  const lower = wanted.toLowerCase();
  for (const name of names) {
    if (name.toLowerCase() === lower) return name;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// User-side targets
// ---------------------------------------------------------------------------

/** Root profile fields a mapping may fill (all strings, except `blocked`). */
const ROOT_STRING_FIELDS = [
  "email",
  "username",
  "phone_number",
  "given_name",
  "family_name",
  "middle_name",
  "name",
  "nickname",
  "preferred_username",
  "picture",
  "profile",
  "website",
  "gender",
  "birthdate",
  "zoneinfo",
  "locale",
] as const;

type RootStringField = (typeof ROOT_STRING_FIELDS)[number];

function isRootStringField(value: string): value is RootStringField {
  return ROOT_STRING_FIELDS.some((field) => field === value);
}

/** Identity fields: removing them through SCIM would strand the user. */
const UNCLEARABLE_FIELDS = new Set<RootStringField>(["email", "username"]);

const METADATA_BAGS = ["app_metadata", "user_metadata"] as const;
type MetadataBag = (typeof METADATA_BAGS)[number];

const SAFE_KEY = /^[A-Za-z0-9_-]+$/;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

type Target =
  | { kind: "root"; field: RootStringField }
  | { kind: "blocked" }
  | { kind: "metadata"; bag: MetadataBag; path: string[] };

// ---------------------------------------------------------------------------
// SCIM paths
// ---------------------------------------------------------------------------

/**
 * A parsed SCIM attribute path.
 * - `core`: `userName`, `name.givenName`, `emails` (whole value)
 * - `filtered`: `emails[type eq "work"].value`
 * - `enterprise`: `urn:…:enterprise:2.0:User:department`, `…:manager.value`
 */
type ScimPath =
  | { kind: "core"; attr: string; sub?: string; shape: AttributeShape }
  | {
      kind: "filtered";
      attr: string;
      filterAttr: string;
      filterValue: string | boolean;
      sub: string;
    }
  | { kind: "enterprise"; attr: string; sub?: string; shape: AttributeShape };

/** True when the path yields a single value rather than an object or array. */
function isScalarPath(path: ScimPath): boolean {
  if (path.kind === "filtered") return true;
  return path.sub !== undefined || path.shape.kind === "simple";
}

function pathKey(path: ScimPath): string {
  switch (path.kind) {
    case "core":
      return path.sub ? `${path.attr}.${path.sub}` : path.attr;
    case "filtered": {
      const value =
        typeof path.filterValue === "boolean"
          ? String(path.filterValue)
          : `"${path.filterValue.toLowerCase()}"`;
      return `${path.attr}[${path.filterAttr} eq ${value}].${path.sub}`;
    }
    case "enterprise":
      return `${SCIM_ENTERPRISE_USER_URN}:${path.sub ? `${path.attr}.${path.sub}` : path.attr}`;
  }
}

class MappingError extends Error {
  constructor(
    message: string,
    /** The offending property of the request body, e.g. `mapping[2].auth0`. */
    readonly property = "mapping",
  ) {
    super(message);
  }
}

function parseSimplePath(
  raw: string,
  catalogue: Record<string, AttributeShape>,
  kind: "core" | "enterprise",
): ScimPath {
  const [attrName, subName, ...rest] = raw.split(".");
  if (!attrName || rest.length > 0) {
    throw new MappingError(`"${raw}" is not a supported SCIM attribute path`);
  }
  if (UNMAPPABLE_ATTRIBUTES.has(attrName.toLowerCase())) {
    throw new MappingError(`The SCIM attribute "${attrName}" cannot be mapped`);
  }
  const attr = canonical(Object.keys(catalogue), attrName);
  const shape = attr ? catalogue[attr] : undefined;
  if (!attr || !shape) {
    throw new MappingError(`Unknown SCIM attribute "${attrName}"`);
  }
  if (subName === undefined) {
    return { kind, attr, shape };
  }
  if (shape.kind === "simple") {
    throw new MappingError(
      `The SCIM attribute "${attr}" has no sub-attributes`,
    );
  }
  if (shape.kind === "multi") {
    throw new MappingError(
      `"${raw}" is ambiguous: select an element of "${attr}" with a filter, e.g. ${attr}[primary eq true].${subName}`,
    );
  }
  const sub = canonical(shape.subs, subName);
  if (!sub) {
    throw new MappingError(`Unknown sub-attribute "${subName}" of "${attr}"`);
  }
  return { kind, attr, sub, shape };
}

const FILTERED_PATH =
  /^([A-Za-z0-9]+)\[\s*([A-Za-z0-9]+)\s+eq\s+(?:"([^"]*)"|(true|false))\s*\]\.([A-Za-z0-9$]+)$/i;

function parseScimPath(raw: string): ScimPath {
  const path = raw.trim();
  if (!path) throw new MappingError("The SCIM attribute is empty");

  const lower = path.toLowerCase();
  const enterprisePrefix = `${SCIM_ENTERPRISE_USER_URN.toLowerCase()}:`;
  if (lower.startsWith(enterprisePrefix)) {
    return parseSimplePath(
      path.slice(enterprisePrefix.length),
      ENTERPRISE_ATTRIBUTES,
      "enterprise",
    );
  }
  if (lower.startsWith("urn:")) {
    throw new MappingError(
      `"${path}" is not a supported SCIM attribute path (only the core User schema and the enterprise extension are supported)`,
    );
  }

  const filtered = path.match(FILTERED_PATH);
  if (filtered) {
    const [
      ,
      attrName = "",
      filterName = "",
      strValue,
      boolValue,
      subName = "",
    ] = filtered;
    const attr = canonical(Object.keys(CORE_ATTRIBUTES), attrName);
    const shape = attr ? CORE_ATTRIBUTES[attr] : undefined;
    if (!attr || !shape) {
      throw new MappingError(`Unknown SCIM attribute "${attrName}"`);
    }
    if (shape.kind !== "multi") {
      throw new MappingError(
        `The SCIM attribute "${attr}" is not multi-valued and cannot be filtered`,
      );
    }
    const filterAttr = canonical(shape.subs, filterName);
    const sub = canonical(shape.subs, subName);
    if (!filterAttr) {
      throw new MappingError(
        `Unknown sub-attribute "${filterName}" of "${attr}"`,
      );
    }
    if (!sub) {
      throw new MappingError(`Unknown sub-attribute "${subName}" of "${attr}"`);
    }
    return {
      kind: "filtered",
      attr,
      filterAttr,
      filterValue:
        boolValue !== undefined
          ? boolValue.toLowerCase() === "true"
          : (strValue ?? ""),
      sub,
    };
  }
  if (/[[\]]/.test(path)) {
    throw new MappingError(
      `"${path}" is not a supported SCIM attribute path (filters must have the form attr[sub eq "value"].sub)`,
    );
  }
  return parseSimplePath(path, CORE_ATTRIBUTES, "core");
}

function parseTarget(raw: string): Target {
  const target = raw.trim();
  if (target === "blocked") return { kind: "blocked" };
  if (isRootStringField(target)) return { kind: "root", field: target };

  const [head, ...rest] = target.split(".");
  const bag = METADATA_BAGS.find((name) => name === head);
  if (bag) {
    if (rest.length === 0) {
      throw new MappingError(
        `"${target}" must name a field inside ${bag}, e.g. ${bag}.department`,
      );
    }
    if (rest.length > MAX_METADATA_DEPTH) {
      throw new MappingError(
        `"${target}" is nested deeper than ${MAX_METADATA_DEPTH} levels`,
      );
    }
    for (const key of rest) {
      if (!SAFE_KEY.test(key) || UNSAFE_KEYS.has(key)) {
        throw new MappingError(
          `"${target}" is not a valid field path (use letters, digits, "_" and "-")`,
        );
      }
    }
    return { kind: "metadata", bag, path: rest };
  }
  throw new MappingError(`"${target}" is not a user field a mapping can write`);
}

// ---------------------------------------------------------------------------
// Compile / validate
// ---------------------------------------------------------------------------

interface CompiledEntry {
  scim: string;
  path: ScimPath;
  target: Target;
}

export interface CompiledScimMapping {
  entries: CompiledEntry[];
  /** The entry that maps `userName`. Always present. */
  userName: CompiledEntry;
}

function isUserName(path: ScimPath): boolean {
  return path.kind === "core" && path.attr === "userName";
}

function isActive(path: ScimPath): boolean {
  return path.kind === "core" && path.attr === "active";
}

function isExternalId(path: ScimPath): boolean {
  return path.kind === "core" && path.attr === "externalId";
}

/** Run a parser, attributing its error to `property`. */
function attributedTo<T>(property: string, parse: () => T): T {
  try {
    return parse();
  } catch (err) {
    if (err instanceof MappingError)
      throw new MappingError(err.message, property);
    throw err;
  }
}

function compileEntries(mapping: ScimMappingEntry[]): CompiledScimMapping {
  if (mapping.length > MAX_MAPPING_ENTRIES) {
    throw new MappingError(
      `A mapping can have at most ${MAX_MAPPING_ENTRIES} entries`,
    );
  }
  const seen = new Map<string, number>();
  const entries: CompiledEntry[] = mapping.map((entry, index) => {
    const at = `mapping[${index}]`;
    const path = attributedTo(`${at}.scim`, () => parseScimPath(entry.scim));
    const target = attributedTo(`${at}.auth0`, () => parseTarget(entry.auth0));

    const key = pathKey(path).toLowerCase();
    const previous = seen.get(key);
    if (previous !== undefined) {
      throw new MappingError(
        `The SCIM attribute "${entry.scim}" is already mapped by mapping[${previous}]`,
        `${at}.scim`,
      );
    }
    seen.set(key, index);

    if (isActive(path) !== (target.kind === "blocked")) {
      throw new MappingError(
        `The SCIM attribute "active" can only be mapped to "blocked", and "blocked" only from "active"`,
        at,
      );
    }
    if (!isScalarPath(path) && target.kind !== "metadata") {
      throw new MappingError(
        `"${entry.scim}" is a complex or multi-valued attribute and can only be mapped into app_metadata or user_metadata`,
        `${at}.auth0`,
      );
    }
    return { scim: entry.scim, path, target };
  });

  const userName = entries.find((entry) => isUserName(entry.path));
  if (!userName) {
    throw new MappingError(
      'The mapping must map the SCIM attribute "userName"',
    );
  }
  return { entries, userName };
}

export interface ScimMappingProblem {
  message: string;
  /** The offending property of the request body, e.g. `mapping[2].auth0`. */
  property: string;
}

/**
 * Validate a mapping as it is written through the management API. Returns why
 * it is refused, or null when it is valid. An empty mapping is valid and
 * means the default behaviour.
 */
export function validateScimMapping(
  mapping: ScimMappingEntry[],
): ScimMappingProblem | null {
  if (mapping.length === 0) return null;
  try {
    compileEntries(mapping);
    return null;
  } catch (err) {
    if (err instanceof MappingError) {
      return { message: err.message, property: err.property };
    }
    throw err;
  }
}

function sameAsDefault(mapping: ScimMappingEntry[]): boolean {
  if (mapping.length !== DEFAULT_SCIM_MAPPING.length) return false;
  const key = (entry: ScimMappingEntry) =>
    `${entry.scim.trim()}\u0000${entry.auth0.trim()}`;
  const defaults = new Set(DEFAULT_SCIM_MAPPING.map(key));
  // Distinct entries only: repeating one default entry is not the default.
  const entries = new Set(mapping.map(key));
  return (
    entries.size === defaults.size &&
    [...entries].every((entry) => defaults.has(entry))
  );
}

/**
 * Compile a connection's stored mapping. Returns null for no mapping and for
 * the default mapping, which the routes serve with the built-in behaviour.
 * A stored mapping that is invalid (saved before mappings were validated) is
 * refused rather than half-applied.
 */
export function compileScimMapping(
  mapping: ScimMappingEntry[] | undefined,
): CompiledScimMapping | null {
  if (!mapping || mapping.length === 0 || sameAsDefault(mapping)) return null;
  try {
    return compileEntries(mapping);
  } catch (err) {
    if (err instanceof MappingError) {
      throw new ScimError(
        500,
        `The SCIM attribute mapping of this connection is invalid (${err.property}): ${err.message}`,
      );
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Reading values out of a SCIM resource
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Case-insensitive key lookup: SCIM attribute names are case-insensitive. */
function lookup(object: Json, name: string): unknown {
  if (Object.prototype.hasOwnProperty.call(object, name)) return object[name];
  const key = canonical(Object.keys(object), name);
  return key === undefined ? undefined : object[key];
}

function matchesFilter(element: Json, path: ScimPath & { kind: "filtered" }) {
  const actual = lookup(element, path.filterAttr);
  if (typeof path.filterValue === "boolean") {
    return scimBoolean(actual) === path.filterValue;
  }
  return (
    typeof actual === "string" &&
    actual.toLowerCase() === path.filterValue.toLowerCase()
  );
}

/**
 * SCIM booleans as identity providers send them: `true`/`false`, and also the
 * strings `"True"`/`"False"` some send in PATCH values.
 */
export function scimBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
  }
  return undefined;
}

/**
 * The value at a SCIM path: `undefined` when the resource does not carry it,
 * `null` when it carries an explicit null.
 */
function readScimPath(resource: Json, path: ScimPath): unknown {
  switch (path.kind) {
    case "core": {
      const value = lookup(resource, path.attr);
      if (path.sub === undefined) return value;
      if (value === null) return null;
      return isObject(value) ? lookup(value, path.sub) : undefined;
    }
    case "enterprise": {
      const extension = lookup(resource, SCIM_ENTERPRISE_USER_URN);
      if (!isObject(extension)) return undefined;
      const value = lookup(extension, path.attr);
      if (path.sub === undefined) return value;
      if (value === null) return null;
      return isObject(value) ? lookup(value, path.sub) : undefined;
    }
    case "filtered": {
      const list = lookup(resource, path.attr);
      if (list === null) return null;
      if (!Array.isArray(list)) return undefined;
      const elements = list.filter(isObject);
      let element = elements.find((candidate) =>
        matchesFilter(candidate, path),
      );
      if (
        !element &&
        path.filterAttr === "primary" &&
        path.filterValue === true &&
        !elements.some(
          (candidate) => lookup(candidate, "primary") !== undefined,
        )
      ) {
        // Nothing is flagged primary at all: the only email is the primary one.
        element = elements[0];
      }
      return element ? lookup(element, path.sub) : undefined;
    }
  }
}

function writeScimPath(resource: Json, path: ScimPath, value: unknown): void {
  switch (path.kind) {
    case "core": {
      if (path.sub === undefined) {
        resource[path.attr] = value;
        return;
      }
      const parent = isObject(resource[path.attr]) ? resource[path.attr] : {};
      resource[path.attr] = {
        ...(isObject(parent) ? parent : {}),
        [path.sub]: value,
      };
      return;
    }
    case "enterprise": {
      const current = resource[SCIM_ENTERPRISE_USER_URN];
      const extension: Json = isObject(current) ? current : {};
      if (path.sub === undefined) {
        extension[path.attr] = value;
      } else {
        const parent = extension[path.attr];
        extension[path.attr] = {
          ...(isObject(parent) ? parent : {}),
          [path.sub]: value,
        };
      }
      resource[SCIM_ENTERPRISE_USER_URN] = extension;
      return;
    }
    case "filtered": {
      const current = resource[path.attr];
      const list: Json[] = Array.isArray(current)
        ? current.filter(isObject)
        : [];
      let element = list.find((candidate) => matchesFilter(candidate, path));
      if (!element) {
        element = { [path.filterAttr]: path.filterValue };
        list.push(element);
      }
      element[path.sub] = value;
      resource[path.attr] = list;
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// User → SCIM resource
// ---------------------------------------------------------------------------

function readMetadata(
  user: Partial<User>,
  bag: MetadataBag,
  path: string[],
): unknown {
  return readNested(user[bag], path);
}

function readNested(root: unknown, path: string[]): unknown {
  let current: unknown = root;
  for (const key of path) {
    if (
      !isObject(current) ||
      !Object.prototype.hasOwnProperty.call(current, key)
    ) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

function readTarget(user: Partial<User>, entry: CompiledEntry): unknown {
  const { target } = entry;
  switch (target.kind) {
    case "blocked":
      return undefined;
    case "metadata":
      return readMetadata(user, target.bag, target.path);
    case "root": {
      const value = user[target.field];
      if (
        target.field === "email" &&
        !value &&
        isUserName(entry.path) &&
        user.username
      ) {
        return user.username;
      }
      // A cleared field is stored as "" (see `clearValue`).
      return value === "" ? undefined : value;
    }
  }
}

/**
 * The SCIM attributes of `user` under a custom mapping, without `id`, `meta`
 * and `schemas`. `active` and `externalId` are always present when known.
 */
export function mappedUserAttributes(
  mapping: CompiledScimMapping,
  user: User,
  externalId: string | undefined,
): Json {
  const attributes: Json = {};
  if (externalId !== undefined) attributes.externalId = externalId;
  for (const entry of mapping.entries) {
    if (isActive(entry.path) || isExternalId(entry.path)) continue;
    const value = readTarget(user, entry);
    if (value === undefined || value === null) continue;
    writeScimPath(attributes, entry.path, structuredClone(value));
  }
  attributes.active = !user.blocked;
  return attributes;
}

/** `schemas` for a resource with these attributes. */
export function mappedSchemas(attributes: Json): string[] {
  return SCIM_ENTERPRISE_USER_URN in attributes
    ? [SCIM_CORE_USER_URN, SCIM_ENTERPRISE_USER_URN]
    : [SCIM_CORE_USER_URN];
}

// ---------------------------------------------------------------------------
// SCIM resource → user update
// ---------------------------------------------------------------------------

/** The user fields a SCIM write sets. Spread straight into users.update. */
export interface MappedUserUpdate {
  email?: string;
  username?: string;
  phone_number?: string;
  given_name?: string;
  family_name?: string;
  middle_name?: string;
  name?: string;
  nickname?: string;
  preferred_username?: string;
  picture?: string;
  profile?: string;
  website?: string;
  gender?: string;
  birthdate?: string;
  zoneinfo?: string;
  locale?: string;
  blocked?: boolean;
  app_metadata?: Json;
  user_metadata?: Json;
}

export interface MappedWrite {
  fields: MappedUserUpdate;
  /** The SCIM externalId, stored by the route in the external-id table. */
  externalId?: string;
  /** The `userName` the resource carries after the write, if any. */
  userName?: string;
}

/** `null` clears the target; anything else sets it. */
type Change = { entry: CompiledEntry; value: unknown };

function invalidValue(message: string): ScimError {
  return new ScimError(400, message, "invalidValue");
}

function setMetadata(bag: Json, path: string[], value: unknown): void {
  let current = bag;
  for (const [index, key] of path.entries()) {
    if (index === path.length - 1) {
      if (value === null) delete current[key];
      else current[key] = structuredClone(value);
      return;
    }
    const next = current[key];
    if (isObject(next)) {
      current = next;
    } else {
      // Nothing to clear below a parent that does not exist.
      if (value === null) return;
      const created: Json = {};
      current[key] = created;
      current = created;
    }
  }
}

function sameTarget(a: Target, b: Target): boolean {
  if (a.kind === "root" && b.kind === "root") return a.field === b.field;
  if (a.kind === "metadata" && b.kind === "metadata") {
    return a.bag === b.bag && a.path.join(".") === b.path.join(".");
  }
  return a.kind === b.kind;
}

/**
 * Apply changes in mapping order. A value set by any entry beats a clear by
 * another entry for the same field; between two values, the later entry wins.
 */
function applyChanges(
  changes: Change[],
  current: User | undefined,
): MappedWrite {
  const fields: MappedUserUpdate = {};
  const roots = new Map<RootStringField, string | null>();
  const metadata: Partial<Record<MetadataBag, Json>> = {};

  for (const { entry, value } of changes) {
    const { target, scim } = entry;
    if (target.kind === "blocked") continue;

    if (target.kind === "metadata") {
      const bag =
        metadata[target.bag] ??
        (metadata[target.bag] = isObject(current?.[target.bag])
          ? structuredClone(current[target.bag])
          : {});
      setMetadata(bag, target.path, value);
      continue;
    }

    let field = target.field;
    if (value === null) {
      if (!roots.has(field)) roots.set(field, null);
      continue;
    }
    if (typeof value !== "string") {
      throw invalidValue(`The SCIM attribute "${scim}" must be a string`);
    }
    // userName → email keeps the default rule: a userName that is not an
    // address is the user's username.
    if (field === "email" && isUserName(entry.path) && !value.includes("@")) {
      field = "username";
    } else if (field === "email" && !value.includes("@")) {
      throw invalidValue(
        `The SCIM attribute "${scim}" must be an email address`,
      );
    }
    if (field === "username" && value.includes("@")) {
      throw invalidValue(
        `The SCIM attribute "${scim}" is mapped to username, which cannot contain "@"`,
      );
    }
    roots.set(field, value);
  }

  for (const [field, value] of roots) {
    if (value !== null) {
      fields[field] = value;
      continue;
    }
    if (UNCLEARABLE_FIELDS.has(field)) {
      throw new ScimError(
        400,
        `The user's ${field} cannot be removed through SCIM`,
        "mutability",
      );
    }
    // The adapters skip undefined on update, so a removed attribute clears
    // the field by storing an empty string; reads treat "" as absent.
    if (current?.[field]) fields[field] = "";
  }

  if (metadata.app_metadata) fields.app_metadata = metadata.app_metadata;
  if (metadata.user_metadata) fields.user_metadata = metadata.user_metadata;
  return { fields };
}

function activeAndExternalId(resource: Json, write: MappedWrite): MappedWrite {
  const active = lookup(resource, "active");
  if (active !== undefined && active !== null) {
    const parsed = scimBoolean(active);
    if (parsed === undefined) {
      throw invalidValue('The SCIM attribute "active" must be a boolean');
    }
    write.fields.blocked = !parsed;
  }
  const externalId = lookup(resource, "externalId");
  if (typeof externalId === "string" && externalId) {
    write.externalId = externalId;
  }
  return write;
}

/**
 * The userName the user has once `write` is stored: what a read of the
 * stored user exposes, which is not the sent value when another attribute
 * filled the same field, or when the field keeps a value the write did not
 * replace (a userName mapped to `email` that is not an address is stored as
 * `username`, but the existing email is still what reads expose).
 *
 * A write that leaves a user without the userName they had is refused. On a
 * create, an empty result is the route's "userName is required".
 */
function writtenUserName(
  mapping: CompiledScimMapping,
  write: MappedWrite,
  current: User | undefined,
): string | undefined {
  const stored: Partial<User> = { ...current, ...write.fields };
  const value = readTarget(stored, mapping.userName);
  if (typeof value === "string" && value) return value;
  const previous = current ? readTarget(current, mapping.userName) : undefined;
  // A value the user already had, unchanged by this write, is not validated
  // again: an unrelated write (a deactivation) must not fail on it.
  if (current && sameValue(value ?? null, previous ?? null)) return undefined;
  if (value !== undefined && value !== null && value !== "") {
    throw invalidValue('The SCIM attribute "userName" must be a string');
  }
  if (typeof previous === "string" && previous) {
    throw new ScimError(
      400,
      "The user's userName cannot be removed through SCIM",
      "mutability",
    );
  }
  return undefined;
}

/**
 * User fields for a create (POST) or replace (PUT). Attributes the resource
 * does not carry leave their field unchanged; an explicit null clears it.
 */
export function mappedResourceToUser(
  mapping: CompiledScimMapping,
  resource: Json,
  current?: User,
): MappedWrite {
  const changes: Change[] = [];
  for (const entry of mapping.entries) {
    const value = readScimPath(resource, entry.path);
    // Nothing to clear on a user that does not exist yet.
    if (value === undefined || (value === null && !current)) continue;
    changes.push({ entry, value });
  }
  const write = activeAndExternalId(resource, applyChanges(changes, current));
  write.userName = writtenUserName(mapping, write, current);
  return write;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * User fields for a PATCH: `before` is the user's current resource, `after`
 * the same resource with the operations applied. Only attributes whose value
 * changed are written; an attribute the operations removed clears its field.
 */
export function mappedPatchToUser(
  mapping: CompiledScimMapping,
  before: Json,
  after: Json,
  current: User,
): MappedWrite {
  const diff: Change[] = [];
  for (const entry of mapping.entries) {
    const previous = readScimPath(before, entry.path);
    const next = readScimPath(after, entry.path);
    if (sameValue(previous ?? null, next ?? null)) continue;
    diff.push({ entry, value: next === undefined ? null : next });
  }
  // A removed attribute clears its field only when nothing else supplies it:
  // not a value this PATCH writes to the same field, and not another
  // attribute mapped there that still shows a value (that value is already
  // the stored one, so there is nothing to write). The remaining changes keep
  // mapping order, so overlapping metadata paths apply as a PUT would.
  const supplied = (entry: CompiledEntry) =>
    diff.some(
      (change) =>
        change.value !== null && sameTarget(change.entry.target, entry.target),
    ) ||
    mapping.entries.some((other) => {
      if (other === entry || !sameTarget(other.target, entry.target)) {
        return false;
      }
      const value = readScimPath(after, other.path);
      return value !== undefined && value !== null;
    });
  const changes = diff.filter(
    (change) => change.value !== null || !supplied(change.entry),
  );
  const write = applyChanges(changes, current);
  if (!sameValue(lookup(before, "active"), lookup(after, "active"))) {
    activeAndExternalId({ active: lookup(after, "active") }, write);
  }
  const externalId = lookup(after, "externalId");
  if (typeof externalId === "string" && externalId) {
    write.externalId = externalId;
  }
  write.userName = writtenUserName(mapping, write, current);
  return write;
}

// ---------------------------------------------------------------------------
// Filters and lookups
// ---------------------------------------------------------------------------

/**
 * Flatten a mapped resource to the attribute names filters use:
 * `userName`, `name.givenName`, `emails.value` (the primary element),
 * `emails[type eq "work"].value`, `urn:…:User:department`.
 */
export function mappedFilterAttributes(
  mapping: CompiledScimMapping,
  attributes: Json,
): Record<string, ScimFilterValue | ScimFilterValue[] | undefined> {
  const flat: Record<string, ScimFilterValue | ScimFilterValue[] | undefined> =
    {};
  const scalar = (value: unknown): ScimFilterValue | undefined =>
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
      ? value
      : undefined;

  flat.externalId = scalar(attributes.externalId);
  flat.active = scalar(attributes.active);
  for (const entry of mapping.entries) {
    const value = scalar(readScimPath(attributes, entry.path));
    flat[pathKey(entry.path)] = value;
    if (entry.path.kind === "filtered") {
      // `emails.value eq "…"` matches any element the resource exposes.
      const { attr, sub } = entry.path;
      const list = attributes[attr];
      const values = (Array.isArray(list) ? list : [])
        .map((element) =>
          isObject(element) ? scalar(lookup(element, sub)) : undefined,
        )
        .filter((item): item is ScimFilterValue => item !== undefined);
      flat[`${attr}.${sub}`] = values;
    }
    if (entry.path.kind === "enterprise") {
      // RFC 7644 also allows the dotted form of an extension attribute.
      const sub = entry.path.sub ? `.${entry.path.sub}` : "";
      flat[`${SCIM_ENTERPRISE_USER_URN}.${entry.path.attr}${sub}`] = value;
    }
  }
  return flat;
}

function filterAttributeNames(node: ScimFilterNode, into: string[]): string[] {
  if (node.type === "eq") into.push(node.attribute);
  else {
    filterAttributeNames(node.left, into);
    filterAttributeNames(node.right, into);
  }
  return into;
}

/**
 * Refuse a filter on an attribute the mapping does not expose: evaluating it
 * would report "no match" for users that do have the value elsewhere, and a
 * provisioning client reads that as "create a duplicate".
 */
export function assertMappedFilterSupported(
  mapping: CompiledScimMapping,
  filter: ScimFilterNode,
): void {
  const known = new Set(
    Object.keys(mappedFilterAttributes(mapping, {})).map((name) =>
      name.toLowerCase(),
    ),
  );
  for (const name of filterAttributeNames(filter, [])) {
    if (!known.has(name.toLowerCase())) {
      throw new ScimError(
        400,
        `Filtering on "${name}" is not supported: it is not in this connection's attribute mapping`,
        "invalidFilter",
      );
    }
  }
}

/**
 * Where `userName` is stored, for targeted lookups: `email` (with the
 * username fallback for values that are not addresses), `username`, or
 * `null` when it lives elsewhere and has to be compared in memory.
 */
export function userNameField(
  mapping: CompiledScimMapping,
): "email" | "username" | null {
  const { target } = mapping.userName;
  if (target.kind !== "root") return null;
  if (target.field === "email" || target.field === "username") {
    return target.field;
  }
  return null;
}

/** The userName a user has under the mapping. */
export function mappedUserName(
  mapping: CompiledScimMapping,
  user: User,
): string | undefined {
  const value = readTarget(user, mapping.userName);
  return typeof value === "string" ? value : undefined;
}
