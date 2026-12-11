/**
 * Minimal SCIM 2.0 PATCH support (RFC 7644 §3.5.2), scoped to what Okta and
 * Microsoft Entra send when provisioning users: `add` / `replace` / `remove`
 * with either no path (a value object merged into the resource), a simple
 * dotted path (`active`, `name.givenName`, `displayName`), or a single
 * value-filtered multi-valued path (`emails[type eq "work"].value`).
 *
 * Operates on and returns a plain SCIM resource object; the route layer maps
 * the patched resource back to AuthHero user fields. Anything outside the
 * supported shape throws, which the route turns into a SCIM 400/501.
 */

export class InvalidPatchError extends Error {}
export class UnsupportedPatchError extends Error {}

export interface ScimPatchOperation {
  op: string;
  path?: string;
  value?: unknown;
}

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Parse a path into segments, recognising at most one value-filter segment of
// the form `attr[sub eq "val"]` optionally followed by `.subAttr`.
interface PathSegmentPlain {
  kind: "plain";
  key: string;
}
interface PathSegmentFiltered {
  kind: "filtered";
  key: string; // the multi-valued attribute, e.g. "emails"
  filterAttr: string; // e.g. "type"
  filterValue: string | boolean;
  // A sub-attribute (`…].value`) arrives as the next plain segment, so it is
  // read from `rest[0]` in applyToTarget rather than stored here.
}

const CORE_USER_URN = "urn:ietf:params:scim:schemas:core:2.0:User";
const EXTENSION_URNS = [
  "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User",
];

/**
 * Split a schema URN off a fully qualified path (RFC 7644 §3.10). The URN
 * contains dots ("2.0"), so it has to come off before the path is split on
 * them. The core schema prefix is dropped; an extension URN becomes the first
 * segment, matching how the extension sits in the resource as a nested object.
 */
function splitSchemaUrn(path: string): { urn?: string; rest: string } {
  const lower = path.toLowerCase();
  if (lower.startsWith(`${CORE_USER_URN.toLowerCase()}:`)) {
    return { rest: path.slice(CORE_USER_URN.length + 1) };
  }
  for (const urn of EXTENSION_URNS) {
    if (lower === urn.toLowerCase()) return { urn, rest: "" };
    if (lower.startsWith(`${urn.toLowerCase()}:`)) {
      return { urn, rest: path.slice(urn.length + 1) };
    }
  }
  return { rest: path };
}

function isSchemaQualified(key: string): boolean {
  const lower = key.toLowerCase();
  return [CORE_USER_URN, ...EXTENSION_URNS].some((urn) =>
    lower.startsWith(`${urn.toLowerCase()}:`),
  );
}

export function parsePath(
  fullPath: string,
): (PathSegmentPlain | PathSegmentFiltered)[] {
  const segments: (PathSegmentPlain | PathSegmentFiltered)[] = [];
  const { urn, rest: path } = splitSchemaUrn(fullPath);
  if (urn) segments.push({ kind: "plain", key: urn });
  // Split on dots that are not inside [...].
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of path) {
    if (ch === "[") depth++;
    if (ch === "]") depth--;
    if (ch === "." && depth === 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur) parts.push(cur);

  for (const part of parts) {
    const filterMatch = part.match(
      /^([^[\]]+)\[\s*([^\s]+)\s+eq\s+(?:"([^"]*)"|(true|false))\s*\]$/i,
    );
    if (filterMatch) {
      const key = filterMatch[1]!;
      const filterAttr = filterMatch[2]!;
      const strVal = filterMatch[3];
      const boolVal = filterMatch[4];
      segments.push({
        kind: "filtered",
        key,
        filterAttr,
        filterValue:
          boolVal !== undefined ? boolVal.toLowerCase() === "true" : strVal!,
      });
    } else if (/[[\]]/.test(part)) {
      throw new UnsupportedPatchError(`Unsupported path segment "${part}"`);
    } else {
      segments.push({ kind: "plain", key: part });
    }
  }
  return segments;
}

/**
 * The key `object` already uses for `name`: SCIM attribute names are
 * case-insensitive, so `Department` must replace an existing `department`
 * rather than sit beside it while readers keep seeing the old value.
 */
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function keyIn(object: Json, name: string): string {
  if (UNSAFE_KEYS.has(name)) {
    throw new InvalidPatchError(`Invalid attribute name "${name}"`);
  }
  if (Object.prototype.hasOwnProperty.call(object, name)) return name;
  const lower = name.toLowerCase();
  return Object.keys(object).find((key) => key.toLowerCase() === lower) ?? name;
}

/** Merge `value` into `target`, matching existing keys case-insensitively. */
function mergeInto(target: Json, value: Json): void {
  for (const [name, item] of Object.entries(value)) {
    const key = keyIn(target, name);
    const current = target[key];
    if (isObject(item) && isObject(current)) {
      const merged: Json = { ...current };
      mergeInto(merged, item);
      target[key] = merged;
    } else {
      target[key] = item;
    }
  }
}

function matchesFilter(element: Json, seg: PathSegmentFiltered): boolean {
  const actual = element[keyIn(element, seg.filterAttr)];
  if (typeof actual === "string" && typeof seg.filterValue === "string") {
    return actual.toLowerCase() === seg.filterValue.toLowerCase();
  }
  return actual === seg.filterValue;
}

function applyToTarget(
  resource: Json,
  segments: (PathSegmentPlain | PathSegmentFiltered)[],
  op: "add" | "replace" | "remove",
  value: unknown,
): void {
  const seg = segments[0];
  if (!seg) return;
  const rest = segments.slice(1);
  const key = keyIn(resource, seg.key);

  if (seg.kind === "plain" && rest.length === 0) {
    if (op === "remove") {
      delete resource[key];
    } else {
      resource[key] = value;
    }
    return;
  }

  if (seg.kind === "plain") {
    const child = resource[key];
    const target: Json = isObject(child) ? child : {};
    resource[key] = target;
    applyToTarget(target, rest, op, value);
    return;
  }

  // filtered segment (multi-valued attribute)
  const current = resource[key];
  const arr: Json[] = Array.isArray(current) ? current.filter(isObject) : [];
  let element = arr.find((e) => matchesFilter(e, seg));
  if (!element) {
    if (op === "remove") return; // nothing to remove
    element = { [seg.filterAttr]: seg.filterValue };
    arr.push(element);
  }
  if (rest.length === 0) {
    if (op === "remove") {
      const idx = arr.indexOf(element);
      if (idx >= 0) arr.splice(idx, 1);
    } else if (isObject(value)) {
      mergeInto(element, value);
    }
  } else {
    if (rest.length > 1) {
      // e.g. `emails[type eq "work"].value.deep` — nothing in our resource
      // shape nests that far, so reject rather than silently drop segments.
      throw new UnsupportedPatchError(
        "Unsupported nested value-path in patch operation",
      );
    }
    const subKey = (rest[0] as PathSegmentPlain)?.key;
    if (!subKey) throw new InvalidPatchError("Invalid value-path target");
    const existing = keyIn(element, subKey);
    if (op === "remove") {
      delete element[existing];
    } else {
      element[existing] = value;
    }
  }
  resource[key] = arr;
}

export function applyScimPatch(
  resource: Json,
  operations: ScimPatchOperation[],
): Json {
  const result: Json = structuredClone(resource);

  for (const rawOp of operations) {
    const op = String(rawOp.op || "").toLowerCase();
    if (op !== "add" && op !== "replace" && op !== "remove") {
      throw new UnsupportedPatchError(`Unsupported patch op "${rawOp.op}"`);
    }

    if (!rawOp.path) {
      // No path: `value` is a partial resource to merge (add/replace). SCIM
      // does not define pathless remove.
      if (op === "remove") {
        throw new InvalidPatchError("remove requires a path");
      }
      if (!isObject(rawOp.value)) {
        throw new InvalidPatchError(
          "add/replace without a path requires an object value",
        );
      }
      for (const [k, v] of Object.entries(rawOp.value)) {
        // `{"urn:…:enterprise:2.0:User:department": "…"}` addresses one
        // attribute rather than naming a top-level key.
        if (isSchemaQualified(k)) {
          applyToTarget(result, parsePath(k), op, v);
          continue;
        }
        mergeInto(result, { [k]: v });
      }
      continue;
    }

    const segments = parsePath(rawOp.path);
    applyToTarget(result, segments, op, rawOp.value);
  }

  return result;
}
