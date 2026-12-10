import { ScimError } from "./responses";
import {
  SCIM_GROUP_SCHEMA_URN,
  parseDisplayName,
  parseExternalId,
  parseMemberIds,
} from "./group-mapping";

/**
 * SCIM 2.0 PATCH (RFC 7644 §3.5.2) for Groups, covering what Okta and
 * Microsoft Entra send:
 *
 * - `add` / `replace` with path `members` and a member list
 * - `remove` with path `members[value eq "<id>"]` (Okta)
 * - `remove` with path `members` and a member list in `value` (Entra)
 * - `remove` with path `members` and no value: remove every member
 * - `replace` / `add` with path `displayName` or `externalId`
 * - `replace` / `add` without a path and an object value (`displayName`,
 *   `externalId`, `members`)
 *
 * `op` and attribute names are case-insensitive (Entra capitalises them).
 */

export type MemberStep =
  | { kind: "add"; ids: string[] }
  | { kind: "remove"; ids: string[] }
  | { kind: "replace"; ids: string[] }
  | { kind: "removeAll" };

export interface GroupPatch {
  displayName?: string;
  externalId?: string;
  memberSteps: MemberStep[];
}

const MEMBER_FILTER_PATH =
  /^members\[\s*value\s+eq\s+"((?:[^"\\]|\\.)*)"\s*\]$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripSchema(path: string): string {
  const prefix = `${SCIM_GROUP_SCHEMA_URN}:`;
  return path.toLowerCase().startsWith(prefix.toLowerCase())
    ? path.slice(prefix.length)
    : path;
}

function invalidPath(detail: string): ScimError {
  return new ScimError(400, detail, "invalidPath");
}

function applyAttribute(
  patch: GroupPatch,
  op: "add" | "replace",
  attribute: string,
  value: unknown,
): void {
  switch (attribute.toLowerCase()) {
    case "displayname":
      patch.displayName = parseDisplayName(value);
      return;
    case "externalid": {
      const externalId = parseExternalId(value);
      if (externalId === undefined) {
        throw new ScimError(400, "externalId cannot be empty", "invalidValue");
      }
      patch.externalId = externalId;
      return;
    }
    case "members":
      // A replace without a value would clear the group; only an explicit
      // `[]` may do that.
      if (op === "replace" && value === undefined) {
        throw new ScimError(
          400,
          'A replace of "members" requires a value',
          "invalidValue",
        );
      }
      patch.memberSteps.push(
        op === "add"
          ? { kind: "add", ids: parseMemberIds(value) }
          : { kind: "replace", ids: parseMemberIds(value) },
      );
      return;
    // Echoed back by some clients in a pathless replace; read-only.
    case "id":
    case "schemas":
    case "meta":
      return;
    default:
      throw invalidPath(`Unsupported attribute "${attribute}"`);
  }
}

export function parseGroupPatch(operations: unknown): GroupPatch {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new ScimError(400, "PATCH requires Operations", "invalidValue");
  }
  const patch: GroupPatch = { memberSteps: [] };

  for (const raw of operations) {
    if (!isRecord(raw)) {
      throw new ScimError(400, "Invalid PATCH operation", "invalidValue");
    }
    const op = String(raw.op ?? "").toLowerCase();
    if (op !== "add" && op !== "replace" && op !== "remove") {
      throw new ScimError(
        400,
        `Unsupported patch op "${String(raw.op)}"`,
        "invalidValue",
      );
    }
    const path =
      typeof raw.path === "string" && raw.path.trim() !== ""
        ? stripSchema(raw.path.trim())
        : undefined;

    if (!path) {
      if (op === "remove") throw invalidPath("remove requires a path");
      if (!isRecord(raw.value)) {
        throw new ScimError(
          400,
          "add/replace without a path requires an object value",
          "invalidValue",
        );
      }
      for (const [attribute, value] of Object.entries(raw.value)) {
        applyAttribute(patch, op, attribute, value);
      }
      continue;
    }

    const filtered = path.match(MEMBER_FILTER_PATH);
    if (filtered) {
      if (op !== "remove") {
        throw invalidPath("A member filter path is only supported for remove");
      }
      let id: unknown;
      try {
        id = JSON.parse(`"${filtered[1]}"`);
      } catch {
        throw invalidPath(`Invalid member filter "${path}"`);
      }
      if (typeof id !== "string" || id === "") {
        throw invalidPath(`Invalid member filter "${path}"`);
      }
      patch.memberSteps.push({ kind: "remove", ids: [id] });
      continue;
    }

    if (op === "remove") {
      switch (path.toLowerCase()) {
        case "members": {
          const ids = parseMemberIds(raw.value);
          patch.memberSteps.push(
            raw.value === undefined || raw.value === null
              ? { kind: "removeAll" }
              : { kind: "remove", ids },
          );
          continue;
        }
        case "displayname":
          throw new ScimError(
            400,
            "displayName is required and cannot be removed",
            "mutability",
          );
        case "externalid":
          throw new ScimError(
            400,
            "externalId cannot be removed; replace it instead",
            "mutability",
          );
        default:
          throw invalidPath(`Unsupported path "${path}"`);
      }
    }

    applyAttribute(patch, op, path, raw.value);
  }

  return patch;
}
