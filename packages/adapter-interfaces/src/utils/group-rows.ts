import { customAlphabet } from "nanoid";
import {
  DEFAULT_GROUP_MAX_DEPTH,
  Group,
  GROUP_ID_PREFIX,
  groupTypeSchema,
} from "../types/Group";

/**
 * Row mapping shared by the SQL adapters (drizzle, kysely) for the `groups`
 * table (#1883).
 */

// Base58 (no 0, O, I, l), the alphabet of Auth0's `grp_` ids.
const base58 = customAlphabet(
  "123456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ",
  18,
);

/** A new group id matching Auth0's `^grp_[1-9a-km-zA-HJ-NP-Z]{14,22}$`. */
export function generateGroupId(): string {
  return `${GROUP_ID_PREFIX}${base58()}`;
}

/**
 * A connection group names its connection; any other group has none. Returns
 * the problem with `group`, or undefined when it is consistent. `type`
 * defaults to `tenant`, as on create.
 */
export function groupScopeError(group: {
  type?: string;
  connection_id?: string;
}): string | undefined {
  const type = group.type ?? "tenant";
  const connectionId = group.connection_id ?? "";
  if (type === "connection" && !connectionId) {
    return "A connection group requires a connection_id";
  }
  if (type !== "connection" && connectionId) {
    return `A ${type} group cannot have a connection_id`;
  }
  return undefined;
}

export type GroupRow = {
  tenant_id: string;
  id: string;
  type: string;
  connection_id: string;
  external_id: string | null;
  name: string;
  description: string | null;
  metadata: string | null;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
};

function parseMetadata(
  raw: string | null,
): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed));
    }
  } catch {
    // fall through
  }
  return undefined;
}

export function groupFromRow(row: GroupRow): Group {
  const type = groupTypeSchema.safeParse(row.type);
  const group: Group = {
    id: row.id,
    type: type.success ? type.data : "tenant",
    name: row.name,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.connection_id) group.connection_id = row.connection_id;
  if (row.parent_id) group.parent_id = row.parent_id;
  if (row.external_id !== null) group.external_id = row.external_id;
  if (row.description !== null) group.description = row.description;
  const metadata = parseMetadata(row.metadata);
  if (metadata) group.metadata = metadata;
  return group;
}

/** Serialise group metadata for storage; absent or null stores NULL. */
export function groupMetadataToRow(value: unknown): string | null {
  return value === undefined || value === null ? null : JSON.stringify(value);
}

/** Escape character for {@link likeContains}; plain on MySQL and SQLite. */
export const LIKE_ESCAPE = "!";

/**
 * A lowercase `LIKE` pattern matching `search` as a literal substring. `%`,
 * `_` and {@link LIKE_ESCAPE} are escaped, so the query must add
 * `ESCAPE '!'`.
 */
export function likeContains(search: string): string {
  const escaped = search
    .toLowerCase()
    .replace(/[!%_]/g, (char) => `${LIKE_ESCAPE}${char}`);
  return `%${escaped}%`;
}

/**
 * Messages of the errors the SQL adapters raise when maintaining the group
 * tree (#1883 phase 2), so drizzle and kysely answer alike.
 */
export const groupTreeMessages = {
  groupNotFound: "The group does not exist.",
  parentNotFound: "The parent group does not exist.",
  cycle:
    "A group can't be nested inside itself or inside a group nested below it.",
  maxDepth: (maxDepth: number) =>
    `Groups can be nested at most ${maxDepth} levels deep.`,
  hasParent:
    "The group is already nested in another group. Remove it from that group first.",
  hasChildren:
    "The group has child groups. Remove them first, or delete it with recursive=true.",
  concurrentChange:
    "The group tree changed while it was being updated. Retry the request.",
} as const;

/**
 * The depth limit a tree change applies: `maxDepth`, or
 * `DEFAULT_GROUP_MAX_DEPTH` when it is not set. Throws a RangeError unless
 * the limit is a non-negative integer, so a value such as NaN cannot turn
 * the check off.
 */
export function resolveGroupMaxDepth(maxDepth: number | undefined): number {
  const limit = maxDepth ?? DEFAULT_GROUP_MAX_DEPTH;
  if (!Number.isInteger(limit) || limit < 0) {
    throw new RangeError(
      `maxDepth must be a non-negative integer, got ${limit}`,
    );
  }
  return limit;
}

/**
 * Whether nesting a group of height `groupHeight` (0 for a group with no
 * children) under a parent that has `parentAncestors` ancestors would give
 * some group more than `maxDepth` ancestors.
 */
export function exceedsGroupMaxDepth(
  parentAncestors: number,
  groupHeight: number,
  maxDepth: number,
): boolean {
  return parentAncestors + 1 + groupHeight > maxDepth;
}
