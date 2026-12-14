import { HTTPException } from "hono/http-exception";
import {
  DataAdapters,
  Group,
  GroupInsert,
  GroupUpdate,
  GroupWriteCondition,
  LogTypes,
  TenantOperation,
} from "@authhero/adapter-interfaces";
import { logMessage } from "../logging";
import { waitUntil } from "../wait-until";
import { ScimError } from "../scim/responses";
import { MemberStep } from "../scim/group-patch";
import {
  INLINE_MEMBER_CHANGES,
  MembershipChange,
  MembershipPlan,
  abandonMembershipChanges,
  cancelGroupOperations,
  drainGroupOperations,
  listAllMemberIds,
  releaseMembershipChanges,
  releasePublishedOperations,
  stageMembershipChanges,
  supportsStaging,
  unfinishedGroupOperations,
  usersOutsideConnection,
  type GroupAttributes,
} from "../scim/group-members";
import { ProvisioningContext, ProvisioningCtx } from "./context";

/**
 * Writes to the `connection` groups of a connection. Used by every way an
 * identity provider can provision groups, so a group behaves the same
 * whichever of them created it.
 */

// How long the accepting request keeps working off staged membership changes
// in the background before leaving the rest to the resume sweep.
const GROUP_MEMBERS_KICK_MS = 10_000;

export interface ProvisioningGroupAdapters {
  groups: NonNullable<DataAdapters["groups"]>;
  userGroups: NonNullable<DataAdapters["userGroups"]>;
}

export type ProvisioningGroupContext = ProvisioningContext &
  ProvisioningGroupAdapters;

/** The context with the group adapters; a 501 when the deployment has none. */
export function requireGroups<S extends ProvisioningContext>(
  s: S,
): S & ProvisioningGroupAdapters {
  const { groups, userGroups } = s.data;
  if (!groups || !userGroups) {
    throw new ScimError(501, "Groups are not supported by this deployment");
  }
  return { ...s, groups, userGroups };
}

export async function loadGroupInConnection(
  s: ProvisioningGroupContext,
  groupId: string,
): Promise<Group> {
  const group = await s.groups.get(s.tenant_id, groupId);
  if (
    !group ||
    group.type !== "connection" ||
    group.connection_id !== s.connection_id
  ) {
    throw new ScimError(404, "Group not found");
  }
  return group;
}

function groupConflict(): ScimError {
  return new ScimError(
    409,
    "A group with this displayName or externalId already exists",
    "uniqueness",
  );
}

function isConflict(err: unknown): boolean {
  return err instanceof HTTPException && err.status === 409;
}

async function createConnectionGroup(
  s: ProvisioningGroupContext,
  insert: GroupInsert,
): Promise<Group> {
  try {
    return await s.groups.create(s.tenant_id, insert);
  } catch (err) {
    if (isConflict(err)) throw groupConflict();
    throw err;
  }
}

export async function assertMembersInConnection(
  s: ProvisioningGroupContext,
  userIds: string[],
): Promise<void> {
  const outside = await usersOutsideConnection(
    s.data,
    s.tenant_id,
    s.connection.name,
    userIds,
  );
  const [first] = outside;
  if (first !== undefined) {
    throw new ScimError(
      400,
      `Member "${first}" is not a user of this connection`,
      "invalidValue",
    );
  }
}

/** Collapse membership steps into one change per user. */
export function planChanges(
  steps: MemberStep[],
  current: string[] | undefined,
): MembershipChange[] {
  const plan = new MembershipPlan();
  for (const step of steps) {
    switch (step.kind) {
      case "add":
        plan.add(step.ids);
        break;
      case "remove":
        plan.remove(step.ids);
        break;
      case "replace":
        plan.replaceAll(current ?? [], step.ids);
        break;
      case "removeAll":
        plan.removeAll(current ?? []);
        break;
    }
  }
  return plan.resolve(current ? new Set(current) : undefined);
}

export function addedUserIds(changes: MembershipChange[]): string[] {
  return changes.filter((c) => c.op === "add").map((c) => c.user_id);
}

/**
 * Cancel a group's queued membership changes and wait until none of them is
 * mid-write. Answers 503 when that does not happen in time, so the client
 * retries rather than racing a write it superseded.
 */
export async function cancelQueuedChanges(
  s: ProvisioningGroupContext,
  queued: TenantOperation[],
): Promise<void> {
  if (!(await cancelGroupOperations(s.data, queued))) {
    throw new ScimError(
      503,
      "Earlier membership changes to this group are still being applied; retry the request",
    );
  }
}

/** How a planned membership change is written. */
export type MemberWrite =
  | { mode: "inline"; changes: MembershipChange[] }
  | { mode: "staged"; changes: MembershipChange[] };

/**
 * Decide how membership steps are written, before anything is written. Steps
 * are collapsed into one change per user, so the write is idempotent. Small
 * change sets are applied in the request and are validated here (an unknown
 * user is a 400); large ones, or any change while the group still has queued
 * changes, are staged as a durable tenant operation and worked off in the
 * background, where an unknown user is recorded as a failed row instead.
 *
 * A full replacement cancels the group's queued changes here too (a 503 when
 * they cannot be fenced), so every way the request can be rejected happens
 * before the caller writes the group's attributes. Resolves null when the
 * membership does not change.
 */
export async function planMemberSteps(
  s: ProvisioningGroupContext,
  group: Group,
  steps: MemberStep[],
): Promise<MemberWrite | null> {
  if (steps.length === 0) return null;
  const staging = supportsStaging(s.data);
  let queued = staging
    ? await unfinishedGroupOperations(s.data, s.tenant_id, group.id)
    : [];

  let current: string[] | undefined;
  let validated = false;
  let mustStage = false;
  if (steps.some((st) => st.kind === "replace" || st.kind === "removeAll")) {
    current = await listAllMemberIds(s.data, s.tenant_id, group.id);
    // A full replacement defines the whole member set, so it supersedes any
    // changes still queued for the group.
    if (queued.length > 0) {
      // A replacement that will be rejected must not cancel accepted work,
      // so the request is decided on this preview, before cancelling: an
      // inline-sized change set is validated now, a larger one is staged
      // (unknown users become failed rows) even if the cancelled work
      // shrinks it to inline size.
      const preview = planChanges(steps, current);
      if (preview.length > INLINE_MEMBER_CHANGES) {
        mustStage = true;
      } else {
        await assertMembersInConnection(s, addedUserIds(preview));
      }
      // Adds that appear only after the re-read below were members when
      // the preview was taken, so they need no second check.
      validated = true;
      await cancelQueuedChanges(s, queued);
      queued = [];
      // Read again: the cancelled operations may have committed a chunk
      // before they stopped.
      current = await listAllMemberIds(s.data, s.tenant_id, group.id);
    }
  }

  const changes = planChanges(steps, current);
  if (changes.length === 0) return null;

  if (
    !staging ||
    (!mustStage &&
      queued.length === 0 &&
      changes.length <= INLINE_MEMBER_CHANGES)
  ) {
    if (!validated) {
      await assertMembersInConnection(s, addedUserIds(changes));
    }
    return { mode: "inline", changes };
  }
  return { mode: "staged", changes };
}

function userIdsFor(
  changes: MembershipChange[],
  op: MembershipChange["op"],
): string[] {
  return changes.filter((c) => c.op === op).map((c) => c.user_id);
}

async function mapGroupConflict<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (isConflict(err)) throw groupConflict();
    throw err;
  }
}

/**
 * Create a group with a planned membership change. Inline members are written
 * in the same atomic write as the group (one batch on D1). Staged members are
 * queued once the group exists; when queueing fails the new group is removed
 * again, so a retry of the same request creates it rather than hitting a 409.
 */
export async function createGroupWithMembers(
  ctx: ProvisioningCtx,
  s: ProvisioningGroupContext,
  insert: GroupInsert,
  write: MemberWrite | null,
): Promise<Group> {
  if (write?.mode === "inline") {
    return mapGroupConflict(() =>
      s.groups.createWithMembers(
        s.tenant_id,
        insert,
        userIdsFor(write.changes, "add"),
      ),
    );
  }
  const group = await createConnectionGroup(s, insert);
  if (write?.mode === "staged") {
    try {
      await stageMemberWrite(ctx, s, group, write.changes);
    } catch (err) {
      await s.groups.remove(s.tenant_id, group.id).catch((error) => {
        console.warn(
          `Removing SCIM group ${group.id} after failed staging failed:`,
          error instanceof Error ? error.message : error,
        );
      });
      throw err;
    }
  }
  return group;
}

/** How often a compare-and-set attribute write is tried before a 503. */
const ATTRIBUTE_WRITE_ATTEMPTS = 3;

function conditionOf(group: Group): GroupWriteCondition {
  return {
    name: group.name,
    ...(group.external_id !== undefined
      ? { external_id: group.external_id }
      : {}),
  };
}

/**
 * Write a group's attributes as a compare-and-set on the name and external id
 * last seen. A held membership job is released once the group has the
 * attributes its request wrote, so no rename may overwrite those before the
 * job is released: when the group changed since it was read, it is read
 * again, held jobs whose attributes it now has are released, and the write is
 * retried (503 after {@link ATTRIBUTE_WRITE_ATTEMPTS}).
 */
async function writeAttributes(
  s: ProvisioningGroupContext,
  group: Group,
  updates: GroupUpdate,
  write: (condition: GroupWriteCondition | undefined) => Promise<boolean>,
): Promise<void> {
  if (Object.keys(updates).length === 0) {
    if (!(await mapGroupConflict(() => write(undefined)))) {
      throw new ScimError(404, "Group not found");
    }
    return;
  }
  let current = group;
  for (let attempt = 1; ; attempt++) {
    if (await mapGroupConflict(() => write(conditionOf(current)))) return;
    // 404 when the group is gone; otherwise it was renamed meanwhile.
    current = await loadGroupInConnection(s, group.id);
    if (attempt >= ATTRIBUTE_WRITE_ATTEMPTS) {
      throw new ScimError(
        503,
        "The group changed while it was being written; retry the request",
      );
    }
    await releasePublishedOperations(s.data, s.tenant_id, group.id);
  }
}

/**
 * Update a group's attributes with a planned membership change. Inline
 * changes are written in the same atomic write as the attributes (one batch
 * on D1). Staged ones are queued held, the attributes are written, and only
 * then is the job released. Attribute writes are compare-and-set (see
 * {@link writeAttributes}).
 */
export async function updateGroupWithMembers(
  ctx: ProvisioningCtx,
  s: ProvisioningGroupContext,
  group: Group,
  updates: GroupUpdate,
  write: MemberWrite | null,
): Promise<void> {
  const updateOnly = (condition: GroupWriteCondition | undefined) =>
    s.groups.update(s.tenant_id, group.id, updates, condition);
  if (write?.mode === "inline") {
    const members = {
      add: userIdsFor(write.changes, "add"),
      remove: userIdsFor(write.changes, "remove"),
    };
    await writeAttributes(s, group, updates, (condition) =>
      s.groups.updateWithMembers(
        s.tenant_id,
        group.id,
        updates,
        members,
        condition,
      ),
    );
    return;
  }
  if (write?.mode === "staged") {
    const attributes = {
      ...(updates.name !== undefined ? { name: updates.name } : {}),
      ...(updates.external_id !== undefined
        ? { external_id: updates.external_id }
        : {}),
    };
    // The attributes are written while the staged job is held, so a failed
    // staging leaves them unchanged and a failed attribute write leaves no
    // job behind.
    await stageMemberWrite(
      ctx,
      s,
      group,
      write.changes,
      Object.keys(attributes).length > 0
        ? {
            attributes,
            write: () => writeAttributes(s, group, updates, updateOnly),
          }
        : undefined,
    );
    return;
  }
  if (Object.keys(updates).length > 0) {
    await writeAttributes(s, group, updates, updateOnly);
  }
}

async function stageMemberWrite(
  ctx: ProvisioningCtx,
  s: ProvisioningGroupContext,
  group: Group,
  changes: MembershipChange[],
  held?: { attributes: GroupAttributes; write: () => Promise<void> },
): Promise<void> {
  const operation = await stageMembershipChanges(s.data, {
    tenantId: s.tenant_id,
    groupId: group.id,
    connectionId: s.connection_id,
    connectionName: s.connection.name,
    changes,
    ...(held ? { hold: held.attributes } : {}),
  });
  if (held) {
    try {
      await held.write();
    } catch (err) {
      // Unreleased, it would only fail once STAGING_TIMEOUT_MS passes.
      await abandonMembershipChanges(s.data, operation.id).catch((error) => {
        console.warn(
          `Abandoning scim_group_members ${operation.id} failed:`,
          error instanceof Error ? error.message : error,
        );
      });
      throw err;
    }
    // The attributes are committed, so the request succeeds either way: a
    // pass that finds them on the group releases the job if this cannot.
    await releaseMembershipChanges(s.data, operation.id, changes.length).catch(
      (error) => {
        console.warn(
          `Releasing scim_group_members ${operation.id} failed; the next pass releases it:`,
          error instanceof Error ? error.message : error,
        );
      },
    );
  }
  logMessage(ctx, s.tenant_id, {
    type: LogTypes.SUCCESSFUL_SCIM_OPERATION,
    description: `SCIM group ${group.id}: ${changes.length} membership changes queued as ${operation.id}`,
    connection: s.connection.name,
    connection_id: s.connection_id,
  });
  waitUntil(
    ctx,
    drainGroupOperations(s.data, s.tenant_id, group.id, {
      deadline: Date.now() + GROUP_MEMBERS_KICK_MS,
    }).catch((error) => {
      console.warn(
        `Initial pass for scim_group_members ${operation.id} failed:`,
        error instanceof Error ? error.message : error,
      );
    }),
  );
}

/**
 * A held membership job is released once the group has the attributes its
 * request wrote. A rename would erase that evidence, so release such jobs
 * first; when that fails the request fails before it writes anything.
 */
export async function releaseBeforeRename(
  s: ProvisioningGroupContext,
  groupId: string,
  updates: GroupUpdate,
): Promise<void> {
  if (Object.keys(updates).length === 0) return;
  await releasePublishedOperations(s.data, s.tenant_id, groupId);
}

/**
 * Reject a rename or external id change that would collide with another group
 * of the connection, before membership planning can cancel queued work. The
 * write itself still enforces uniqueness (a concurrent writer is a 409 too).
 */
export async function assertGroupAttributesFree(
  s: ProvisioningGroupContext,
  groupId: string,
  updates: GroupUpdate,
): Promise<void> {
  const taken = async (filter: { name?: string; external_id?: string }) => {
    const { groups } = await s.groups.list(s.tenant_id, {
      connection_id: s.connection_id,
      ...filter,
      per_page: 2,
    });
    return groups.some((g) => g.id !== groupId);
  };
  if (
    (updates.name !== undefined && (await taken({ name: updates.name }))) ||
    (updates.external_id && (await taken({ external_id: updates.external_id })))
  ) {
    throw groupConflict();
  }
}

/** Delete a group of the connection, with any membership changes still queued. */
export async function removeConnectionGroup(
  s: ProvisioningGroupContext,
  group: Group,
): Promise<void> {
  if (supportsStaging(s.data)) {
    await cancelQueuedChanges(
      s,
      await unfinishedGroupOperations(s.data, s.tenant_id, group.id),
    );
  }
  if (!(await s.groups.remove(s.tenant_id, group.id))) {
    throw new ScimError(404, "Group not found");
  }
}
