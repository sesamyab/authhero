import { and, eq, sql, type SQL } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import {
  exceedsGroupMaxDepth,
  groupTreeMessages,
  resolveGroupMaxDepth,
  type SetGroupParentOptions,
} from "@authhero/adapter-interfaces";
import { groupClosure, groupRoles, groups, userGroups } from "../schema/sqlite";
import {
  runAtomicWrites,
  type AtomicWrite,
  type WriteStatement,
} from "./atomic";
import type { DrizzleDb } from "./types";

/**
 * Group nesting (#1883 phase 2) on SQLite/D1.
 *
 * `groups.parent_id` is the source of truth; `group_closure` holds every
 * (ancestor, descendant) pair with its distance, including a depth-0
 * self-row per group. Every change is one atomic call (a D1 `batch()`;
 * moves and removals go through `runAtomicWrites`, so on better-sqlite3 their
 * transaction never yields and a failed one can't roll back another
 * request's write),
 * and every statement in it reads the current state rather than values read
 * earlier, so the batch is correct however requests interleave.
 *
 * The rules (group exists, no cycle, depth limit, ...) are checked by guard
 * statements at the start of the batch. A guard inserts a row of NULLs into
 * `group_closure` when its rule is broken; the NOT NULL constraint then fails
 * the batch, which rolls everything back. D1 runs batches one at a time, so
 * a guard sees the result of any move that finished before it, and two
 * concurrent moves can't together create a cycle. After a failed batch,
 * `diagnoseMove` reads the state to report which rule was broken.
 *
 * The primary key is a second line of defence against cycles: nesting a
 * group under one of its own descendants would link the group to itself a
 * second time, which collides with its self-row.
 */

/** A statement that fails the batch when `violation` is true. */
function guard(db: DrizzleDb, violation: SQL) {
  return db
    .insert(groupClosure)
    .select(sql`SELECT NULL, NULL, NULL, NULL WHERE ${violation}`);
}

function groupExists(tenantId: string, groupId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM "groups" g WHERE g.tenant_id = ${tenantId} AND g.id = ${groupId})`;
}

/** Number of ancestors of a group (the depth of its deepest closure row). */
function ancestorCount(tenantId: string, groupId: string): SQL {
  return sql`(SELECT COALESCE(MAX(c.depth), 0) FROM group_closure c WHERE c.tenant_id = ${tenantId} AND c.descendant_id = ${groupId})`;
}

/** Height of a group: 0 without children, else its deepest descendant. */
function height(tenantId: string, groupId: string): SQL {
  return sql`(SELECT COALESCE(MAX(c.depth), 0) FROM group_closure c WHERE c.tenant_id = ${tenantId} AND c.ancestor_id = ${groupId})`;
}

/** Ids of a group and every group nested below it. */
function subtree(tenantId: string, groupId: string): SQL {
  return sql`(SELECT s.descendant_id FROM group_closure s WHERE s.tenant_id = ${tenantId} AND s.ancestor_id = ${groupId})`;
}

/** The depth-0 row every group has. Idempotent. */
export function insertSelfRow(
  db: DrizzleDb,
  tenantId: string,
  groupId: string,
) {
  return db
    .insert(groupClosure)
    .values({
      tenant_id: tenantId,
      ancestor_id: groupId,
      descendant_id: groupId,
      depth: 0,
    })
    .onConflictDoNothing();
}

function isNotNullViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth++) {
    if (typeof current !== "object" || current === null) return false;
    if ("code" in current && current.code === "SQLITE_CONSTRAINT_NOTNULL") {
      return true;
    }
    if (
      "message" in current &&
      typeof current.message === "string" &&
      !current.message.startsWith("Failed query:") &&
      current.message.includes("NOT NULL constraint failed")
    ) {
      return true;
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

async function readGroup(db: DrizzleDb, tenantId: string, groupId: string) {
  return db
    .select({ id: groups.id, parent_id: groups.parent_id })
    .from(groups)
    .where(and(eq(groups.tenant_id, tenantId), eq(groups.id, groupId)))
    .get();
}

async function readNumber(db: DrizzleDb, query: SQL): Promise<number> {
  const row = await db.get<{ value: number | null }>(
    sql`SELECT ${query} AS value`,
  );
  return Number(row?.value ?? 0);
}

type ParentOutcome = "applied" | "skipped";

/**
 * Work out which rule a failed move broke, from the current state. Throws
 * the matching HTTPException, resolves "skipped" when `ifParentId` did not
 * match, and rethrows `error` when no rule is broken and it was not a guard.
 */
async function diagnoseMove(
  db: DrizzleDb,
  tenantId: string,
  groupId: string,
  parentId: string | null,
  options: SetGroupParentOptions,
  maxDepth: number,
  error: unknown,
): Promise<ParentOutcome> {
  const group = await readGroup(db, tenantId, groupId);
  if (!group) {
    throw new HTTPException(404, { message: groupTreeMessages.groupNotFound });
  }
  if (
    options.ifParentId !== undefined &&
    group.parent_id !== options.ifParentId
  ) {
    return "skipped";
  }
  if (options.requireNoParent && group.parent_id !== null) {
    throw new HTTPException(409, { message: groupTreeMessages.hasParent });
  }
  if (parentId !== null) {
    if (!(await readGroup(db, tenantId, parentId))) {
      throw new HTTPException(404, {
        message: groupTreeMessages.parentNotFound,
      });
    }
    const cycle = await readNumber(
      db,
      sql`EXISTS (SELECT 1 FROM group_closure c WHERE c.tenant_id = ${tenantId} AND c.ancestor_id = ${groupId} AND c.descendant_id = ${parentId})`,
    );
    if (cycle || parentId === groupId) {
      throw new HTTPException(400, { message: groupTreeMessages.cycle });
    }
    const [parentAncestors, groupHeight] = await Promise.all([
      readNumber(db, ancestorCount(tenantId, parentId)),
      readNumber(db, height(tenantId, groupId)),
    ]);
    if (exceedsGroupMaxDepth(parentAncestors, groupHeight, maxDepth)) {
      throw new HTTPException(400, {
        message: groupTreeMessages.maxDepth(maxDepth),
      });
    }
  }
  if (isNotNullViolation(error)) {
    // A guard failed, but the state read just now passes every rule: another
    // request changed the tree in between.
    throw new HTTPException(409, {
      message: groupTreeMessages.concurrentChange,
    });
  }
  throw error;
}

/** See `GroupsAdapter.setParent`. */
export async function setGroupParent(
  db: DrizzleDb,
  tenantId: string,
  groupId: string,
  parentId: string | null,
  options: SetGroupParentOptions = {},
  /** Column values of `options.updates`, written with the move. */
  fieldValues: Partial<typeof groups.$inferInsert> = {},
): Promise<boolean> {
  const maxDepth = resolveGroupMaxDepth(options.maxDepth);
  const now = new Date().toISOString();

  const statements: [WriteStatement, ...WriteStatement[]] = [
    guard(db, sql`NOT ${groupExists(tenantId, groupId)}`),
  ];
  if (options.ifParentId !== undefined) {
    statements.push(
      guard(
        db,
        sql`NOT EXISTS (SELECT 1 FROM "groups" g WHERE g.tenant_id = ${tenantId} AND g.id = ${groupId} AND g.parent_id = ${options.ifParentId})`,
      ),
    );
  }
  if (options.requireNoParent) {
    statements.push(
      guard(
        db,
        sql`EXISTS (SELECT 1 FROM "groups" g WHERE g.tenant_id = ${tenantId} AND g.id = ${groupId} AND g.parent_id IS NOT NULL)`,
      ),
    );
  }
  if (parentId !== null) {
    statements.push(
      guard(db, sql`NOT ${groupExists(tenantId, parentId)}`),
      // The parent is the group itself or below it. Checked against the
      // self-row too, and by id in case that row is missing.
      guard(
        db,
        sql`${groupId} = ${parentId} OR EXISTS (SELECT 1 FROM group_closure c WHERE c.tenant_id = ${tenantId} AND c.ancestor_id = ${groupId} AND c.descendant_id = ${parentId})`,
      ),
      guard(
        db,
        sql`${ancestorCount(tenantId, parentId)} + 1 + ${height(tenantId, groupId)} > ${maxDepth}`,
      ),
    );
  }

  statements.push(
    insertSelfRow(db, tenantId, groupId),
    // Unlink the subtree from its current ancestors. Links inside the
    // subtree (between the group and its descendants) stay.
    db
      .delete(groupClosure)
      .where(
        sql`${groupClosure.tenant_id} = ${tenantId} AND ${groupClosure.descendant_id} IN ${subtree(tenantId, groupId)} AND ${groupClosure.ancestor_id} IN (SELECT a.ancestor_id FROM group_closure a WHERE a.tenant_id = ${tenantId} AND a.descendant_id = ${groupId} AND a.depth > 0)`,
      ),
  );
  if (parentId !== null) {
    statements.push(
      insertSelfRow(db, tenantId, parentId),
      // Link every ancestor of the new parent (itself included) to every
      // group of the subtree.
      db
        .insert(groupClosure)
        .select(
          sql`SELECT ${tenantId}, a.ancestor_id, d.descendant_id, a.depth + d.depth + 1 FROM group_closure a JOIN group_closure d ON d.tenant_id = a.tenant_id WHERE a.tenant_id = ${tenantId} AND a.descendant_id = ${parentId} AND d.ancestor_id = ${groupId}`,
        ),
    );
  }
  statements.push(
    db
      .update(groups)
      .set({ ...fieldValues, parent_id: parentId, updated_at: now })
      .where(and(eq(groups.tenant_id, tenantId), eq(groups.id, groupId))),
  );

  try {
    await runAtomicWrites(db, statements);
  } catch (error) {
    const outcome = await diagnoseMove(
      db,
      tenantId,
      groupId,
      parentId,
      options,
      maxDepth,
      error,
    );
    return outcome === "applied";
  }
  return true;
}

/** See `GroupsAdapter.remove`. */
export async function removeGroup(
  db: DrizzleDb,
  tenantId: string,
  groupId: string,
  recursive: boolean,
): Promise<boolean> {
  // The group itself is matched by id as well, in case its self-row is
  // missing.
  const inSubtree = (column: SQL) =>
    recursive
      ? sql`(${column} = ${groupId} OR ${column} IN ${subtree(tenantId, groupId)})`
      : sql`${column} = ${groupId}`;

  const statements: [AtomicWrite, ...AtomicWrite[]] = [
    db
      .delete(userGroups)
      .where(
        sql`${userGroups.tenant_id} = ${tenantId} AND ${inSubtree(sql`${userGroups.group_id}`)}`,
      ),
    db
      .delete(groupRoles)
      .where(
        sql`${groupRoles.tenant_id} = ${tenantId} AND ${inSubtree(sql`${groupRoles.group_id}`)}`,
      ),
    {
      rows: db
        .delete(groups)
        .where(
          sql`${groups.tenant_id} = ${tenantId} AND ${inSubtree(sql`${groups.id}`)}`,
        )
        .returning({ id: groups.id }),
    },
    // Last: the statements above read the subtree from the closure.
    db
      .delete(groupClosure)
      .where(
        sql`${groupClosure.tenant_id} = ${tenantId} AND ${inSubtree(sql`${groupClosure.descendant_id}`)}`,
      ),
  ];
  if (!recursive) {
    statements.unshift(
      guard(
        db,
        sql`EXISTS (SELECT 1 FROM "groups" g WHERE g.tenant_id = ${tenantId} AND g.parent_id = ${groupId})`,
      ),
    );
  }

  let results: unknown[];
  try {
    // Synchronous on better-sqlite3, like a move: a delete the child guard
    // blocks can't roll back another request's write.
    results = await runAtomicWrites(db, statements);
  } catch (error) {
    if (!recursive && isNotNullViolation(error)) {
      throw new HTTPException(409, { message: groupTreeMessages.hasChildren });
    }
    throw error;
  }
  const deleted = results[recursive ? 2 : 3];
  return (
    Array.isArray(deleted) &&
    deleted.some(
      (row: unknown) =>
        typeof row === "object" &&
        row !== null &&
        "id" in row &&
        row.id === groupId,
    )
  );
}
