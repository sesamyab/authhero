import { Kysely, MysqlAdapter, sql } from "kysely";
import { HTTPException } from "hono/http-exception";
import {
  exceedsGroupMaxDepth,
  groupTreeMessages,
  resolveGroupMaxDepth,
  SetGroupParentOptions,
} from "@authhero/adapter-interfaces";
import { Database } from "../db";

/**
 * Group nesting (#1883 phase 2) on Kysely (MySQL in production, SQLite in
 * tests).
 *
 * `groups.parent_id` is the source of truth; `group_closure` holds every
 * (ancestor, descendant) pair with its distance, including a depth-0
 * self-row per group. Each change runs in one transaction that first takes
 * the tenant's tree lock, then checks the rules and writes. Changes to one
 * tenant's tree therefore run one at a time and every check sees the result
 * of the change before it, so two concurrent moves can't create a cycle.
 *
 * On MySQL the lock is a `SELECT … FOR UPDATE` on the tenant row, and the
 * reads the rules depend on are locking reads too. Locking reads see the
 * latest committed rows rather than the transaction's snapshot, so the checks
 * hold even when the change joins a caller's transaction that has already
 * read. SQLite has one writer at a time and Kysely's SQLite driver runs a
 * transaction on its single connection, so it needs neither.
 *
 * Lock order, after the tenant row: the `groups` rows a change touches, then
 * `group_closure`, then (removals) `user_groups` and `group_roles`. That is
 * phase 1's group-row-first order (see `createGroupsAdapter`), and phase 1
 * writes never lock the tenant row or the closure, so a tree change cannot
 * deadlock against them on MySQL.
 *
 * Deletes never select from the table they delete from (MySQL rejects that):
 * the ids are read first, under the lock, then deleted by value.
 */

// Ids per `IN (...)` list, well under MySQL's placeholder limit and SQLite's
// default of 999 variables.
const CHUNK = 100;

function chunk<T>(values: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    out.push(values.slice(i, i + size));
  }
  return out;
}

function isMysql(db: Kysely<Database>): boolean {
  return db.getExecutor().adapter instanceof MysqlAdapter;
}

/**
 * Runs a write atomically: the groups adapter's `inTransaction`, passed in so
 * tree writes share its per-transaction savepoint queue with every other
 * group write (a separate queue would let them interleave inside one
 * caller's transaction).
 */
export type Atomic = <T>(
  db: Kysely<Database>,
  fn: (trx: Kysely<Database>) => Promise<T>,
) => Promise<T>;

/**
 * Takes the tenant's tree lock (MySQL only). Every write that locks the
 * tenant row takes it first, before any group row.
 */
export async function lockTenantTree(
  trx: Kysely<Database>,
  tenant_id: string,
): Promise<void> {
  if (!isMysql(trx)) return;
  await sql`SELECT id FROM tenants WHERE id = ${tenant_id} FOR UPDATE`.execute(
    trx,
  );
}

async function readParent(
  trx: Kysely<Database>,
  tenant_id: string,
  group_id: string,
): Promise<{ parent_id: string | null } | undefined> {
  return trx
    .selectFrom("groups")
    .select("parent_id")
    .where("tenant_id", "=", tenant_id)
    .where("id", "=", group_id)
    .$if(isMysql(trx), (qb) => qb.forUpdate())
    .executeTakeFirst();
}

/** The largest depth among `rows`, 0 when there are none. */
function deepest(rows: { depth: number }[]): number {
  let max = 0;
  for (const row of rows) {
    const depth = Number(row.depth);
    if (depth > max) max = depth;
  }
  return max;
}

/** Rows of the closure where `column` is `group_id`. */
async function closureRows(
  trx: Kysely<Database>,
  tenant_id: string,
  column: "ancestor_id" | "descendant_id",
  group_id: string,
) {
  return trx
    .selectFrom("group_closure")
    .select(["ancestor_id", "descendant_id", "depth"])
    .where("tenant_id", "=", tenant_id)
    .where(column, "=", group_id)
    .$if(isMysql(trx), (qb) => qb.forUpdate())
    .execute();
}

async function ensureSelfRow(
  trx: Kysely<Database>,
  tenant_id: string,
  group_id: string,
): Promise<void> {
  const existing = await trx
    .selectFrom("group_closure")
    .select("depth")
    .where("tenant_id", "=", tenant_id)
    .where("ancestor_id", "=", group_id)
    .where("descendant_id", "=", group_id)
    .$if(isMysql(trx), (qb) => qb.forUpdate())
    .executeTakeFirst();
  if (existing) return;
  await trx
    .insertInto("group_closure")
    .values({
      tenant_id,
      ancestor_id: group_id,
      descendant_id: group_id,
      depth: 0,
    })
    .execute();
}

/** The depth-0 row of a new group, written with it. */
export async function insertSelfRow(
  trx: Kysely<Database>,
  tenant_id: string,
  group_id: string,
): Promise<void> {
  await trx
    .insertInto("group_closure")
    .values({
      tenant_id,
      ancestor_id: group_id,
      descendant_id: group_id,
      depth: 0,
    })
    .execute();
}

/** See `GroupsAdapter.setParent`. */
export async function setGroupParent(
  atomic: Atomic,
  db: Kysely<Database>,
  tenant_id: string,
  group_id: string,
  parent_id: string | null,
  options: SetGroupParentOptions = {},
  /** Column values of `options.updates`, written with the move. */
  fieldValues: Partial<Database["groups"]> = {},
): Promise<boolean> {
  const maxDepth = resolveGroupMaxDepth(options.maxDepth);

  return atomic(db, async (trx) => {
    await lockTenantTree(trx, tenant_id);

    const group = await readParent(trx, tenant_id, group_id);
    if (!group) {
      throw new HTTPException(404, {
        message: groupTreeMessages.groupNotFound,
      });
    }
    if (
      options.ifParentId !== undefined &&
      group.parent_id !== options.ifParentId
    ) {
      return false;
    }
    if (options.requireNoParent && group.parent_id !== null) {
      throw new HTTPException(409, { message: groupTreeMessages.hasParent });
    }

    // Both group rows are locked before any closure row (see the lock order
    // above).
    if (parent_id !== null && !(await readParent(trx, tenant_id, parent_id))) {
      throw new HTTPException(404, {
        message: groupTreeMessages.parentNotFound,
      });
    }

    await ensureSelfRow(trx, tenant_id, group_id);
    const below = await closureRows(trx, tenant_id, "ancestor_id", group_id);

    let parentAncestors: { ancestor_id: string; depth: number }[] = [];
    if (parent_id !== null) {
      if (
        parent_id === group_id ||
        below.some((row) => row.descendant_id === parent_id)
      ) {
        throw new HTTPException(400, { message: groupTreeMessages.cycle });
      }
      await ensureSelfRow(trx, tenant_id, parent_id);
      parentAncestors = await closureRows(
        trx,
        tenant_id,
        "descendant_id",
        parent_id,
      );
      if (
        exceedsGroupMaxDepth(deepest(parentAncestors), deepest(below), maxDepth)
      ) {
        throw new HTTPException(400, {
          message: groupTreeMessages.maxDepth(maxDepth),
        });
      }
    }

    // Unlink the subtree from its current ancestors. Links inside the
    // subtree (between the group and its descendants) stay.
    const oldAncestors = (
      await closureRows(trx, tenant_id, "descendant_id", group_id)
    )
      .filter((row) => Number(row.depth) > 0)
      .map((row) => row.ancestor_id);
    const subtreeIds = below.map((row) => row.descendant_id);
    if (oldAncestors.length > 0) {
      for (const ids of chunk(subtreeIds, CHUNK)) {
        await trx
          .deleteFrom("group_closure")
          .where("tenant_id", "=", tenant_id)
          .where("ancestor_id", "in", oldAncestors)
          .where("descendant_id", "in", ids)
          .execute();
      }
    }

    // Link every ancestor of the new parent (itself included) to every group
    // of the subtree.
    const links = parentAncestors.flatMap((ancestor) =>
      below.map((descendant) => ({
        tenant_id,
        ancestor_id: ancestor.ancestor_id,
        descendant_id: descendant.descendant_id,
        depth: Number(ancestor.depth) + Number(descendant.depth) + 1,
      })),
    );
    for (const rows of chunk(links, CHUNK)) {
      await trx.insertInto("group_closure").values(rows).execute();
    }

    await trx
      .updateTable("groups")
      .set({
        ...fieldValues,
        parent_id,
        updated_at: new Date().toISOString(),
      })
      .where("tenant_id", "=", tenant_id)
      .where("id", "=", group_id)
      .execute();
    return true;
  });
}

/**
 * The group and every group below it, found level by level through
 * `parent_id` with locking reads, so the subtree's group rows are locked
 * before any closure row. The depth limit keeps this to a few queries.
 */
async function lockSubtree(
  trx: Kysely<Database>,
  tenant_id: string,
  group_id: string,
): Promise<string[]> {
  const ids = new Set([group_id]);
  let frontier = [group_id];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const part of chunk(frontier, CHUNK)) {
      const rows = await trx
        .selectFrom("groups")
        .select("id")
        .where("tenant_id", "=", tenant_id)
        .where("parent_id", "in", part)
        .$if(isMysql(trx), (qb) => qb.forUpdate())
        .execute();
      for (const { id } of rows) {
        // parent_id never forms a cycle; the check only guards the loop.
        if (!ids.has(id)) {
          ids.add(id);
          next.push(id);
        }
      }
    }
    frontier = next;
  }
  return [...ids];
}

/** Memberships, role assignments and closure rows of the groups `ids`. */
async function deleteGroupLinks(
  trx: Kysely<Database>,
  tenant_id: string,
  ids: string[],
): Promise<void> {
  for (const part of chunk(ids, CHUNK)) {
    await trx
      .deleteFrom("user_groups")
      .where("tenant_id", "=", tenant_id)
      .where("group_id", "in", part)
      .execute();
    await trx
      .deleteFrom("group_roles")
      .where("tenant_id", "=", tenant_id)
      .where("group_id", "in", part)
      .execute();
    await trx
      .deleteFrom("group_closure")
      .where("tenant_id", "=", tenant_id)
      .where("descendant_id", "in", part)
      .execute();
  }
}

/** See `GroupsAdapter.remove`. */
export async function removeGroup(
  atomic: Atomic,
  db: Kysely<Database>,
  tenant_id: string,
  group_id: string,
  recursive: boolean,
): Promise<boolean> {
  return atomic(db, async (trx) => {
    await lockTenantTree(trx, tenant_id);

    if (!(await readParent(trx, tenant_id, group_id))) {
      // Rows written for the group after an earlier removal (a late
      // assignment) still go, as phase 1's remove did.
      await deleteGroupLinks(trx, tenant_id, [group_id]);
      return false;
    }

    const children = await trx
      .selectFrom("groups")
      .select("id")
      .where("tenant_id", "=", tenant_id)
      .where("parent_id", "=", group_id)
      .limit(1)
      .$if(isMysql(trx), (qb) => qb.forUpdate())
      .execute();
    if (children.length > 0 && !recursive) {
      throw new HTTPException(409, { message: groupTreeMessages.hasChildren });
    }

    const ids = recursive
      ? await lockSubtree(trx, tenant_id, group_id)
      : [group_id];

    // Group rows first, then what hangs off them: the same order as
    // updateWithMembers, so the two cannot deadlock on MySQL.
    for (const part of chunk(ids, CHUNK)) {
      await trx
        .deleteFrom("groups")
        .where("tenant_id", "=", tenant_id)
        .where("id", "in", part)
        .execute();
    }
    await deleteGroupLinks(trx, tenant_id, ids);
    return true;
  });
}
