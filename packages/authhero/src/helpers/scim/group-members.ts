import {
  DataAdapters,
  TenantOperation,
  TenantOperationRow,
  TenantOperationRowCounts,
  TenantOperationRowOutcome,
} from "@authhero/adapter-interfaces";

/**
 * SCIM `/Groups` membership writes (#1883).
 *
 * Every membership request is first collapsed into one change per user (the
 * last operation on a user wins), so applying it is idempotent and the order
 * of changes inside one request no longer matters.
 *
 * Small change sets are applied inline. Large ones (a `PUT` with thousands of
 * members, a first `POST` of a big group) are staged as a
 * `scim_group_members` tenant operation with one row per change and worked
 * off in chunks — the same durable pattern as the users-import job: a chunk's
 * outcomes are committed together, a driver that dies leaves its rows
 * `pending`, and `resumeScimGroupMemberships` (wired to a scheduled handler)
 * carries the operation to completion.
 *
 * Changes to one group are applied in the order they were accepted: while a
 * group has unfinished staged operations, new changes are staged behind them
 * rather than applied inline. Each staged operation records the operation it
 * was queued behind (`input.after`) and is only advanced once that one has
 * finished, so the order does not depend on timestamps.
 *
 * An operation is created before its rows, so it also records how many rows
 * it stages (`input.total`). No driver advances it, or marks it finished,
 * until all of them exist; one whose staging never completes is failed after
 * {@link STAGING_TIMEOUT_MS}.
 *
 * Cancelling (a full replacement, or deleting the group) is a request first:
 * the operation keeps its unfinished status, with {@link SUPERSEDED} as its
 * error, until no driver can still be writing it. Only then is it marked
 * `cancelled`, either by the canceller once it holds the operation's lease or
 * by a driver that sees the request at a chunk boundary. A canceller that
 * gives up waiting therefore leaves the operation visible to the next
 * replacement or delete, which waits for the same lease again.
 */

export const SCIM_GROUP_MEMBERS_KIND = "scim_group_members";

/** Largest change set applied inside the request. */
export const INLINE_MEMBER_CHANGES = 100;

export const DEFAULT_CHUNK_SIZE = 50;
export const DEFAULT_LEASE_MS = 60_000;

/** How long an operation may stay partly staged before it is failed. */
export const STAGING_TIMEOUT_MS = 5 * 60_000;

/** How long a cancellation waits for in-flight chunks by default. */
export const CANCEL_WAIT_MS = 10_000;

const MEMBER_PAGE = 500;
const USER_LOOKUP_BATCH = 50;

export type MembershipOp = "add" | "remove";

export interface MembershipChange {
  op: MembershipOp;
  user_id: string;
}

/**
 * Collects membership operations in request order and resolves them to one
 * change per user. `replaceAll` and `removeAll` need the current members, so
 * they are passed in by the caller that already read them.
 */
export class MembershipPlan {
  private readonly changes = new Map<string, MembershipOp>();

  add(userIds: string[]): void {
    for (const id of userIds) this.changes.set(id, "add");
  }

  remove(userIds: string[]): void {
    for (const id of userIds) this.changes.set(id, "remove");
  }

  /** Remove every current member and everything added so far. */
  removeAll(currentMembers: string[]): void {
    this.remove(currentMembers);
    for (const [id, op] of this.changes) {
      if (op === "add") this.changes.set(id, "remove");
    }
  }

  /** Make the member set exactly `userIds`. */
  replaceAll(currentMembers: string[], userIds: string[]): void {
    this.removeAll(currentMembers);
    this.add(userIds);
  }

  /**
   * The resolved changes, minus the no-ops against `currentMembers` when the
   * caller knows them (an add of a member, a remove of a non-member).
   */
  resolve(currentMembers?: Set<string>): MembershipChange[] {
    const result: MembershipChange[] = [];
    for (const [user_id, op] of this.changes) {
      if (currentMembers) {
        if (op === "add" && currentMembers.has(user_id)) continue;
        if (op === "remove" && !currentMembers.has(user_id)) continue;
      }
      result.push({ op, user_id });
    }
    return result;
  }
}

export async function listAllMemberIds(
  data: DataAdapters,
  tenantId: string,
  groupId: string,
): Promise<string[]> {
  const userGroups = data.userGroups;
  if (!userGroups) return [];
  const ids: string[] = [];
  let from: string | undefined;
  for (;;) {
    const page = await userGroups.listMembers(tenantId, groupId, {
      take: MEMBER_PAGE,
      ...(from ? { from } : {}),
    });
    ids.push(...page.members.map((m) => m.user_id));
    if (!page.next || page.members.length === 0) break;
    from = page.next;
  }
  return ids;
}

/**
 * The member ids of each group, ordered as `listAllMemberIds` returns them.
 * Read for all groups together when the adapter can.
 */
export async function listMemberIdsOfGroups(
  data: DataAdapters,
  tenantId: string,
  groupIds: string[],
): Promise<Map<string, string[]>> {
  const members = new Map<string, string[]>(groupIds.map((id) => [id, []]));
  const userGroups = data.userGroups;
  if (groupIds.length === 0) return members;
  if (userGroups?.listMembersOfGroups) {
    const memberships = await userGroups.listMembersOfGroups(
      tenantId,
      groupIds,
    );
    for (const { group_id, user_id } of memberships) {
      members.get(group_id)?.push(user_id);
    }
    return members;
  }
  for (const groupId of groupIds) {
    members.set(groupId, await listAllMemberIds(data, tenantId, groupId));
  }
  return members;
}

/**
 * The connection of each id that is a user of the tenant, read in bulk when
 * the adapter can.
 */
async function userConnections(
  data: DataAdapters,
  tenantId: string,
  userIds: string[],
): Promise<Map<string, string>> {
  const connections = new Map<string, string>();
  const readOne = async (id: string) => {
    const user = await data.users.get(tenantId, id);
    if (user) connections.set(id, user.connection);
  };
  if (!data.users.getConnectionsByIds) {
    for (let i = 0; i < userIds.length; i += USER_LOOKUP_BATCH) {
      await Promise.all(userIds.slice(i, i + USER_LOOKUP_BATCH).map(readOne));
    }
    return connections;
  }
  const found = await data.users.getConnectionsByIds(tenantId, userIds);
  for (const user of found) connections.set(user.user_id, user.connection);
  // A database with a case-insensitive collation answers with the stored
  // spelling of an id. `get` decides for those, as it does without the bulk
  // lookup.
  const spellings = new Set(found.map((user) => user.user_id.toLowerCase()));
  for (const id of userIds) {
    if (!connections.has(id) && spellings.has(id.toLowerCase())) {
      await readOne(id);
    }
  }
  return connections;
}

/**
 * The ids among `userIds` that are not users of the connection. Only users
 * provisioned on the same connection can be members of its groups.
 */
export async function usersOutsideConnection(
  data: DataAdapters,
  tenantId: string,
  connectionName: string,
  userIds: string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const connections = await userConnections(data, tenantId, userIds);
  return new Set(
    userIds.filter((id) => connections.get(id) !== connectionName),
  );
}

export function supportsStaging(data: DataAdapters): boolean {
  return !!data.tenantOperations && !!data.tenantOperationRows;
}

interface MembersInput {
  group_id: string;
  connection_id: string;
  connection_name: string;
  /** The operation of the same group this one was queued behind. */
  after?: string;
  /** Number of rows staged for the operation. */
  total?: number;
  /**
   * Attributes the staging request writes to the group. A held operation is
   * released once the group has them, even when the request could not.
   */
  publish?: GroupAttributes;
}

/** Group attributes a staged SCIM update writes before releasing its job. */
export interface GroupAttributes {
  name?: string;
  external_id?: string;
}

function parseAttributes(value: unknown): GroupAttributes | null {
  if (typeof value !== "object" || value === null) return null;
  const name: unknown = Reflect.get(value, "name");
  const externalId: unknown = Reflect.get(value, "external_id");
  if (
    (name !== undefined && typeof name !== "string") ||
    (externalId !== undefined && typeof externalId !== "string")
  ) {
    return null;
  }
  return {
    ...(typeof name === "string" ? { name } : {}),
    ...(typeof externalId === "string" ? { external_id: externalId } : {}),
  };
}

function parseInput(operation: TenantOperation): MembersInput | null {
  const input = operation.input;
  if (!input) return null;
  const { group_id, connection_id, connection_name, after, total, publish } =
    input;
  const attributes =
    publish === undefined ? undefined : parseAttributes(publish);
  if (
    typeof group_id !== "string" ||
    typeof connection_id !== "string" ||
    typeof connection_name !== "string" ||
    (after !== undefined && typeof after !== "string") ||
    (total !== undefined && typeof total !== "number") ||
    attributes === null
  ) {
    return null;
  }
  return {
    group_id,
    connection_id,
    connection_name,
    ...(after ? { after } : {}),
    ...(total !== undefined ? { total } : {}),
    ...(attributes ? { publish: attributes } : {}),
  };
}

function parseChange(row: TenantOperationRow): MembershipChange | null {
  const { op, user_id } = row.payload;
  if ((op !== "add" && op !== "remove") || typeof user_id !== "string") {
    return null;
  }
  return { op, user_id };
}

function isUnfinished(operation: TenantOperation): boolean {
  return operation.status === "pending" || operation.status === "running";
}

/** The error recorded on an operation a later change superseded. */
const SUPERSEDED = "Superseded by a later change to the group";

/** Cancellation was requested but no fence or driver has finalized it yet. */
function isCancelRequested(operation: TenantOperation): boolean {
  return isUnfinished(operation) && operation.error === SUPERSEDED;
}

/**
 * Order a group's operations along their `after` links: an operation comes
 * after the one it was queued behind. Operations whose predecessor is not in
 * the set (finished, or never chained) come first, oldest first.
 */
function orderQueue(operations: TenantOperation[]): TenantOperation[] {
  const remaining = [...operations].sort((a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0,
  );
  const ordered: TenantOperation[] = [];
  while (remaining.length > 0) {
    const ids = new Set(remaining.map((op) => op.id));
    const nextIndex = remaining.findIndex((op) => {
      const after = parseInput(op)?.after;
      return !after || !ids.has(after);
    });
    // A cycle cannot be produced by staging; fall back to age if one exists.
    const [next] = remaining.splice(nextIndex === -1 ? 0 : nextIndex, 1);
    if (next) ordered.push(next);
  }
  return ordered;
}

/** Unfinished staged operations of a group, oldest first. */
export async function unfinishedGroupOperations(
  data: DataAdapters,
  tenantId: string,
  groupId: string,
): Promise<TenantOperation[]> {
  const operations = data.tenantOperations;
  if (!operations) return [];
  const found: TenantOperation[] = [];
  let page = 0;
  const perPage = 100;
  for (;;) {
    const result = await operations.list({
      tenant_id: tenantId,
      kind: SCIM_GROUP_MEMBERS_KIND,
      status: ["pending", "running"],
      page,
      per_page: perPage,
    });
    for (const op of result.operations) {
      if (parseInput(op)?.group_id === groupId) found.push(op);
    }
    if (result.operations.length < perPage) break;
    page++;
  }
  return orderQueue(found);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Cancel a group's unfinished operations. Used when a full replacement (or
 * the group's deletion) supersedes every change accepted before it.
 *
 * A driver checks for cancellation before each chunk while holding the
 * operation's lease, so once the lease can be taken after the request no
 * chunk of it is still in flight and none will start; the operation is then
 * marked `cancelled`. Resolves true when that holds for every operation,
 * false when a lease was still held after `waitMs` (a slow driver, or one
 * that died; its lease expires after {@link DEFAULT_LEASE_MS}). On false the
 * caller must not rely on the member set and should ask the client to retry:
 * the operations that were not fenced stay unfinished, so the retry finds
 * them and waits for them again.
 */
export async function cancelGroupOperations(
  data: DataAdapters,
  pending: TenantOperation[],
  options: { waitMs?: number } = {},
): Promise<boolean> {
  const operations = data.tenantOperations;
  if (!operations || pending.length === 0) return true;
  for (const op of pending) {
    if (!isCancelRequested(op)) {
      await operations.update(op.id, { error: SUPERSEDED });
    }
  }

  const deadline = Date.now() + (options.waitMs ?? CANCEL_WAIT_MS);
  const fenceId = `scim-cancel-${Math.random().toString(36).slice(2, 10)}-${Date.now()}`;
  for (const op of pending) {
    let delay = 25;
    for (;;) {
      if (await operations.claim(op.id, fenceId, DEFAULT_LEASE_MS)) {
        // No driver is writing it now. Finalize unless a driver already did
        // (or it finished first); a driver claiming it later sees the
        // cancellation before its first chunk, so the lease is not kept.
        const latest = await operations.get(op.id);
        if (latest && isUnfinished(latest)) {
          await operations.update(op.id, {
            status: "cancelled",
            finished_at: new Date().toISOString(),
          });
        }
        await operations.release(op.id, fenceId);
        break;
      }
      const left = deadline - Date.now();
      if (left <= 0) return false;
      await sleep(Math.min(delay, left));
      delay = Math.min(delay * 2, 500);
    }
  }
  return true;
}

export async function stageMembershipChanges(
  data: DataAdapters,
  params: {
    tenantId: string;
    groupId: string;
    connectionId: string;
    connectionName: string;
    changes: MembershipChange[];
    /**
     * Leave the operation held until the group has these attributes: it is
     * released by {@link releaseMembershipChanges}, or by a later pass that
     * finds them on the group, and failed once STAGING_TIMEOUT_MS passes
     * without either.
     */
    hold?: GroupAttributes;
  },
): Promise<TenantOperation> {
  const operations = data.tenantOperations;
  const rows = data.tenantOperationRows;
  if (!operations || !rows) {
    throw new Error(
      "Staging SCIM group members requires the tenantOperations and tenantOperationRows adapters",
    );
  }
  // Queue behind the group's newest unfinished operation.
  const queue = await unfinishedGroupOperations(
    data,
    params.tenantId,
    params.groupId,
  );
  const last = queue[queue.length - 1];
  const input: MembersInput = {
    group_id: params.groupId,
    connection_id: params.connectionId,
    connection_name: params.connectionName,
    ...(last ? { after: last.id } : {}),
    total: params.changes.length,
    ...(params.hold ? { publish: params.hold } : {}),
  };
  const operation = await operations.create({
    tenant_id: params.tenantId,
    kind: SCIM_GROUP_MEMBERS_KIND,
    engine: "inline",
    initiated_by: `scim:${params.connectionId}`,
    input: { ...input },
  });
  try {
    await rows.createMany(
      params.changes.map((change, seq) => ({
        operation_id: operation.id,
        seq,
        payload: { op: change.op, user_id: change.user_id },
      })),
    );
  } catch (error) {
    // Fail it now rather than after STAGING_TIMEOUT_MS, so a retry of the
    // request is not queued behind an operation that will never run.
    await operations
      .update(operation.id, {
        status: "failed",
        error: "Staging the membership changes did not complete",
        finished_at: new Date().toISOString(),
      })
      .catch(() => undefined);
    throw error;
  }
  if (!params.hold) {
    await releaseMembershipChanges(data, operation.id, params.changes.length);
  }
  return operation;
}

/**
 * Let a staged operation be worked off. Until this writes its progress, a
 * pass treats the operation as still being staged.
 */
export async function releaseMembershipChanges(
  data: DataAdapters,
  operationId: string,
  total: number,
): Promise<void> {
  const operations = data.tenantOperations;
  if (!operations) return;
  // Staging that outlived STAGING_TIMEOUT_MS has been failed by a driver;
  // the rows just written will never be applied.
  const staged = await operations.get(operationId);
  if (!staged || staged.status === "failed") {
    throw new Error(
      `Staging scim_group_members ${operationId} did not complete in time`,
    );
  }
  // Already released, by a pass that found the attributes on the group.
  if (staged.current_step) return;
  await operations.update(operationId, {
    current_step: `0/${total} changes`,
    result: buildSummary({
      total,
      pending: total,
      inserted: 0,
      updated: 0,
      failed: 0,
      skipped: 0,
    }),
  });
}

/** Fail a held operation whose request did not complete, so it never runs. */
export async function abandonMembershipChanges(
  data: DataAdapters,
  operationId: string,
): Promise<void> {
  await data.tenantOperations?.update(operationId, {
    status: "failed",
    error: "The request that staged the membership changes failed",
    finished_at: new Date().toISOString(),
  });
}

/** Summary stored on the operation: rows applied as adds and removes. */
export function buildSummary(
  counts: TenantOperationRowCounts,
): Record<string, number> {
  return {
    total: counts.total,
    added: counts.inserted,
    removed: counts.updated,
    failed: counts.failed,
    pending: counts.pending,
  };
}

export interface AdvanceOptions {
  /** Changes per chunk; defaults to {@link DEFAULT_CHUNK_SIZE}. */
  chunkSize?: number;
  /** Lease length; defaults to {@link DEFAULT_LEASE_MS}. */
  leaseMs?: number;
  /** Stop starting new chunks after this epoch-ms timestamp. */
  deadline?: number;
  workerId?: string;
}

export interface AdvanceResult {
  done: boolean;
  processed: number;
  remaining: number;
  /** False when another driver holds the lease. */
  claimed: boolean;
  /** True when an older operation of the same group has to finish first. */
  blocked?: boolean;
  /** True when the operation's rows are still being staged. */
  staging?: boolean;
}

async function processChunk(
  data: DataAdapters,
  tenantId: string,
  input: MembersInput,
  rows: TenantOperationRow[],
): Promise<TenantOperationRowOutcome[]> {
  const userGroups = data.userGroups;
  if (!userGroups) {
    throw new Error("SCIM groups require the userGroups adapter");
  }
  const outcomes: TenantOperationRowOutcome[] = [];
  const adds: { seq: number; user_id: string }[] = [];
  const removes: { seq: number; user_id: string }[] = [];
  for (const row of rows) {
    const change = parseChange(row);
    if (!change) {
      outcomes.push({
        seq: row.seq,
        status: "failed",
        error_code: "INVALID_CHANGE",
        error_message: "Staged change is malformed",
      });
    } else if (change.op === "add") {
      adds.push({ seq: row.seq, user_id: change.user_id });
    } else {
      removes.push({ seq: row.seq, user_id: change.user_id });
    }
  }

  // A user deleted or moved since the change was accepted is not added.
  const outside = await usersOutsideConnection(
    data,
    tenantId,
    input.connection_name,
    adds.map((a) => a.user_id),
  );
  const validAdds = adds.filter((a) => !outside.has(a.user_id));

  if (removes.length > 0) {
    await userGroups.remove(
      tenantId,
      input.group_id,
      removes.map((r) => r.user_id),
    );
  }
  if (validAdds.length > 0) {
    await userGroups.assign(
      tenantId,
      input.group_id,
      validAdds.map((a) => a.user_id),
    );
  }

  for (const add of adds) {
    outcomes.push(
      outside.has(add.user_id)
        ? {
            seq: add.seq,
            status: "failed",
            error_code: "USER_NOT_FOUND",
            error_message: "The user does not exist on this connection",
            entity_id: add.user_id,
          }
        : { seq: add.seq, status: "inserted", entity_id: add.user_id },
    );
  }
  for (const remove of removes) {
    outcomes.push({
      seq: remove.seq,
      status: "updated",
      entity_id: remove.user_id,
    });
  }
  return outcomes;
}

/**
 * Advance one staged membership operation until it is finished, it runs out
 * of time, or it has to wait for an older operation of the same group. Any
 * driver — the accepting request, a cron sweep — calls this same function.
 */
async function hasAttributes(
  data: DataAdapters,
  tenantId: string | null | undefined,
  groupId: string,
  attributes: GroupAttributes,
): Promise<boolean> {
  if (!tenantId) return false;
  const group = await data.groups?.get(tenantId, groupId);
  return (
    !!group &&
    (attributes.name === undefined || group.name === attributes.name) &&
    (attributes.external_id === undefined ||
      group.external_id === attributes.external_id)
  );
}

/**
 * Release the group's held operations whose attributes are on the group:
 * their requests wrote them but could not release the job. Run before writing
 * new attributes, which would otherwise erase that evidence and leave the
 * accepted membership change to time out.
 */
export async function releasePublishedOperations(
  data: DataAdapters,
  tenantId: string,
  groupId: string,
): Promise<void> {
  const rows = data.tenantOperationRows;
  if (!rows || !data.tenantOperations) return;
  for (const operation of await unfinishedGroupOperations(
    data,
    tenantId,
    groupId,
  )) {
    if (operation.current_step) continue;
    const input = parseInput(operation);
    if (!input?.publish || input.total === undefined) continue;
    const staged = await rows.countByStatus(operation.id);
    if (staged.total < input.total) continue;
    if (await hasAttributes(data, tenantId, groupId, input.publish)) {
      await releaseMembershipChanges(data, operation.id, input.total);
    }
  }
}

export async function advanceScimGroupMembers(
  data: DataAdapters,
  operationId: string,
  options: AdvanceOptions = {},
): Promise<AdvanceResult> {
  const rowsAdapter = data.tenantOperationRows;
  const operationsAdapter = data.tenantOperations;
  if (!rowsAdapter || !operationsAdapter) {
    throw new Error(
      "SCIM group members require the tenantOperations and tenantOperationRows adapters",
    );
  }

  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const workerId =
    options.workerId ??
    `scim-groups-${Math.random().toString(36).slice(2, 10)}-${Date.now()}`;

  const operation = await operationsAdapter.get(operationId);
  if (!operation) {
    throw new Error(`Tenant operation ${operationId} not found`);
  }
  if (
    operation.status === "succeeded" ||
    operation.status === "failed" ||
    operation.status === "cancelled"
  ) {
    const counts = await rowsAdapter.countByStatus(operationId);
    return {
      done: true,
      processed: 0,
      remaining: counts.pending,
      claimed: false,
    };
  }

  const input = parseInput(operation);
  const tenantId = operation.tenant_id;
  if (input?.after) {
    const predecessor = await operationsAdapter.get(input.after);
    if (predecessor && isUnfinished(predecessor)) {
      const counts = await rowsAdapter.countByStatus(operationId);
      return {
        done: false,
        processed: 0,
        remaining: counts.pending,
        claimed: false,
        blocked: true,
      };
    }
  }

  // The operation is visible before its rows are written. Until every row
  // exists, a pass would see too few pending rows and could mark it finished.
  // Staging ends by recording progress; an operation without it is still
  // being staged, or held until its request has written the group. A held
  // operation whose attributes are on the group is released here: its
  // request wrote them but could not release it.
  if (input?.total !== undefined) {
    const staged = await rowsAdapter.countByStatus(operationId);
    const rowsComplete = staged.total >= input.total;
    let released = rowsComplete && !!operation.current_step;
    if (
      rowsComplete &&
      !released &&
      input.publish &&
      (await hasAttributes(data, tenantId, input.group_id, input.publish))
    ) {
      await releaseMembershipChanges(data, operationId, input.total);
      released = true;
    }
    if (!released) {
      if (Date.now() - Date.parse(operation.created_at) < STAGING_TIMEOUT_MS) {
        return {
          done: false,
          processed: 0,
          remaining: input.total,
          claimed: false,
          staging: true,
        };
      }
      await operationsAdapter.update(operationId, {
        status: "failed",
        error: "Staging the membership changes did not complete",
        finished_at: new Date().toISOString(),
      });
      return {
        done: true,
        processed: 0,
        remaining: staged.pending,
        claimed: false,
      };
    }
  }

  const claimed = await operationsAdapter.claim(operationId, workerId, leaseMs);
  if (!claimed) {
    const counts = await rowsAdapter.countByStatus(operationId);
    return {
      done: false,
      processed: 0,
      remaining: counts.pending,
      claimed: false,
    };
  }

  const fail = async (error: string): Promise<AdvanceResult> => {
    await operationsAdapter.update(operationId, {
      status: "failed",
      error,
      finished_at: new Date().toISOString(),
    });
    await operationsAdapter.release(operationId, workerId);
    const counts = await rowsAdapter.countByStatus(operationId);
    return {
      done: true,
      processed: 0,
      remaining: counts.pending,
      claimed: true,
    };
  };

  if (!input) return fail("Operation input is missing or malformed");
  if (!tenantId)
    return fail("scim_group_members operations require a tenant_id");

  const group = await data.groups?.get(tenantId, input.group_id);
  if (!group || group.connection_id !== input.connection_id) {
    return fail("The group no longer exists");
  }

  if (operation.status === "pending") {
    await operationsAdapter.update(operationId, { status: "running" });
  }

  let processed = 0;
  let pendingBefore = (await rowsAdapter.countByStatus(operationId)).pending;

  try {
    for (;;) {
      if (options.deadline !== undefined && Date.now() >= options.deadline) {
        break;
      }
      // Renew the lease before each chunk: a cancellation waits for it, so
      // it must not lapse while this pass is still writing.
      if (!(await operationsAdapter.claim(operationId, workerId, leaseMs))) {
        const counts = await rowsAdapter.countByStatus(operationId);
        return {
          done: false,
          processed,
          remaining: counts.pending,
          claimed: true,
        };
      }
      // A full replacement or a delete of the group cancels the operation;
      // stop at the chunk boundary rather than re-adding superseded members.
      const current = await operationsAdapter.get(operationId);
      if (
        !current ||
        current.status === "cancelled" ||
        isCancelRequested(current)
      ) {
        if (current && isCancelRequested(current)) {
          await operationsAdapter.update(operationId, {
            status: "cancelled",
            finished_at: new Date().toISOString(),
          });
        }
        const counts = await rowsAdapter.countByStatus(operationId);
        return {
          done: true,
          processed,
          remaining: counts.pending,
          claimed: true,
        };
      }

      const pending = await rowsAdapter.claimPending(operationId, chunkSize);
      if (pending.length === 0) break;

      const outcomes = await processChunk(data, tenantId, input, pending);
      processed += await rowsAdapter.recordOutcomes(operationId, outcomes);

      const counts = await rowsAdapter.countByStatus(operationId);
      await operationsAdapter.update(operationId, {
        current_step: `${counts.total - counts.pending}/${counts.total} changes`,
        result: buildSummary(counts),
      });

      // Same safety valve as the users import: a commit that moved no rows
      // would hand the same chunk back forever.
      if (counts.pending >= pendingBefore) {
        console.warn(
          `scim_group_members ${operationId} made no progress on a chunk of ${outcomes.length} changes; stopping this pass`,
        );
        break;
      }
      pendingBefore = counts.pending;
    }

    const counts = await rowsAdapter.countByStatus(operationId);
    const done = counts.pending === 0;
    if (done) {
      await operationsAdapter.update(operationId, {
        status: "succeeded",
        current_step: `${counts.total}/${counts.total} changes`,
        result: buildSummary(counts),
        finished_at: new Date().toISOString(),
      });
    }
    return { done, processed, remaining: counts.pending, claimed: true };
  } finally {
    await operationsAdapter.release(operationId, workerId);
  }
}

export interface DrainResult {
  /** Operations that committed at least one change. */
  advanced: number;
  /** Operations that finished. */
  completed: number;
}

/**
 * Work off a group's staged operations in queue order, until one does not
 * finish (time ran out, or another driver holds it). The accepting request
 * runs this in the background so small backlogs finish right away, and the
 * resume sweep runs it per group.
 */
export async function drainGroupOperations(
  data: DataAdapters,
  tenantId: string,
  groupId: string,
  options: AdvanceOptions = {},
): Promise<DrainResult> {
  const result: DrainResult = { advanced: 0, completed: 0 };
  const queue = await unfinishedGroupOperations(data, tenantId, groupId);
  for (const operation of queue) {
    const advanced = await advanceScimGroupMembers(data, operation.id, options);
    if (advanced.processed > 0) result.advanced += 1;
    if (!advanced.done) break;
    result.completed += 1;
  }
  return result;
}

export interface ResumeScimGroupMembershipsOptions extends Omit<
  AdvanceOptions,
  "workerId"
> {
  /** Maximum operations to look at in one sweep. */
  maxOperations?: number;
}

export interface ResumeScimGroupMembershipsResult {
  /** Resumable operations found. */
  scanned: number;
  /** Operations that committed at least one change. */
  advanced: number;
  /** Operations that finished. */
  completed: number;
  /** Groups whose queue failed to drain. */
  errors: number;
}

/**
 * Resume unfinished staged SCIM membership operations that no live driver is
 * working on. Wire it to a scheduled handler next to `resumeUsersImports` and
 * `runRetention`. Each group's queue is drained in the order its changes were
 * accepted; one group's failure never aborts the sweep.
 */
export async function resumeScimGroupMemberships(
  data: DataAdapters,
  options: ResumeScimGroupMembershipsOptions = {},
): Promise<ResumeScimGroupMembershipsResult> {
  const operationsAdapter = data.tenantOperations;
  if (!operationsAdapter || !data.tenantOperationRows) {
    return { scanned: 0, advanced: 0, completed: 0, errors: 0 };
  }

  const operations = await operationsAdapter.listResumable({
    kind: SCIM_GROUP_MEMBERS_KIND,
    limit: options.maxOperations ?? 10,
  });

  const result: ResumeScimGroupMembershipsResult = {
    scanned: operations.length,
    advanced: 0,
    completed: 0,
    errors: 0,
  };

  const drained = new Set<string>();
  for (const operation of operations) {
    const input = parseInput(operation);
    const tenantId = operation.tenant_id;
    if (!input || !tenantId) {
      // Malformed: advancing it marks it failed.
      try {
        const advanced = await advanceScimGroupMembers(
          data,
          operation.id,
          options,
        );
        if (advanced.done) result.completed += 1;
      } catch (error) {
        result.errors += 1;
        console.warn(
          `Failed to resume scim_group_members ${operation.id}:`,
          error instanceof Error ? error.message : error,
        );
      }
      continue;
    }
    const key = `${tenantId}\u0000${input.group_id}`;
    if (drained.has(key)) continue;
    drained.add(key);
    try {
      const group = await drainGroupOperations(
        data,
        tenantId,
        input.group_id,
        options,
      );
      result.advanced += group.advanced;
      result.completed += group.completed;
    } catch (error) {
      result.errors += 1;
      console.warn(
        `Failed to resume scim_group_members for group ${input.group_id}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  return result;
}
