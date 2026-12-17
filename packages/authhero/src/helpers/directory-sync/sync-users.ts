import { HTTPException } from "hono/http-exception";
import {
  ExternalIdStatus,
  ScimExternalId,
  User,
  UserInsert,
  escapeLuceneValue,
} from "@authhero/adapter-interfaces";
import {
  FederatedIdentity,
  IdentityConflictError,
  UnmappedIdentityReads,
  findFederatedUser,
  rememberFederatedUser,
} from "../provisioning/identity";
import {
  createProvisionedUser,
  updateProvisionedUser,
} from "../provisioning/users";
import { ScimError } from "../scim/responses";
import {
  MappedUser,
  mapDirectoryUser,
  mergePlaced,
  parseProfileData,
  sameJson,
} from "./mapping";
import { LeaseLostError, SyncRun } from "./run";
import { DirectoryUser } from "./source";
import { addUserError } from "./state";

/** Small enough for D1's 100 bound parameters per statement. */
const USER_LOOKUP_BATCH = 40;

/**
 * Users of a page that are synced at the same time. Each one waits for a
 * handful of queries in a row, so this divides the time a page takes on a
 * database with a network between (PlanetScale, D1). Small, so that a run
 * stops close to its write budget.
 */
export const USER_CONCURRENCY = 4;

/**
 * Bring one page of the directory's users into the connection. Resolves false
 * when the budget ran out before the end of the page; the page then has to be
 * repeated, and the users that are done cost no writes.
 */
export async function syncUsers(
  run: SyncRun,
  users: DirectoryUser[],
): Promise<boolean> {
  const { mappings, existing, unmapped } = await loadKnownUsers(run, users, {
    unmapped: true,
  });

  const conflicts: DirectoryUser[] = [];
  const syncOne = async (user: DirectoryUser, isRetry: boolean) => {
    const mapping = mappings.get(user.id);
    try {
      if (user.in_scope) {
        await syncUser(
          run,
          user,
          mapping,
          // A retry reads the user again: the first try may have blocked it.
          mapping && !isRetry ? existing.get(mapping.user_id) : undefined,
          // A retry reads everything again: the first try created the claim.
          mapping || isRetry ? undefined : unmapped?.(user),
        );
      } else if (mapping) {
        await deprovisionUser(run, mapping, existing.get(mapping.user_id));
      }
    } catch (err) {
      // An email can be free once the rest of the page is done, when it was
      // moved from one person to another.
      if (!isRetry && isConflict(err)) conflicts.push(user);
      else reportUserError(run, user.id, "upsert", err);
    }
    await run.heartbeat();
  };

  if (
    !(await forEachConcurrently(run, users, (user) => syncOne(user, false)))
  ) {
    return false;
  }
  for (const user of conflicts) {
    await syncOne(user, true);
  }
  return true;
}

/**
 * Run `work` for the items, {@link USER_CONCURRENCY} at a time, until the
 * budget is used. Resolves false when items were left. No more items are in
 * progress than the budget has writes left, so a run doesn't write more than
 * one that works on them one after the other. Waits for the work that has
 * started also when one fails, so that nothing writes after the run has given
 * up its lease, and then throws that failure.
 */
async function forEachConcurrently<T>(
  run: SyncRun,
  items: T[],
  work: (item: T) => Promise<void>,
): Promise<boolean> {
  const running = new Set<Promise<void>>();
  let failure: { error: unknown } | undefined;
  let complete = true;
  for (const item of items) {
    while (
      running.size > 0 &&
      (running.size >= USER_CONCURRENCY || running.size >= run.writesLeft)
    ) {
      await Promise.race(running);
    }
    if (failure) break;
    if (run.exhausted) {
      complete = false;
      break;
    }
    const task: Promise<void> = work(item)
      .catch((error: unknown) => {
        failure ??= { error };
      })
      .finally(() => running.delete(task));
    running.add(task);
  }
  await Promise.all(running);
  if (failure) throw failure.error;
  return complete;
}

/** End the access of a page of users that were deleted from the directory. */
export async function syncDeletedUsers(
  run: SyncRun,
  users: DirectoryUser[],
): Promise<boolean> {
  const { mappings, existing } = await loadKnownUsers(run, users, {
    unmapped: false,
  });
  for (const user of users) {
    if (run.exhausted) return false;
    const mapping = mappings.get(user.id);
    if (!mapping) continue;
    await run.heartbeat();
    try {
      await deprovisionUser(run, mapping, existing.get(mapping.user_id));
    } catch (err) {
      reportUserError(run, user.id, "deprovision", err);
    }
    await run.heartbeat();
  }
  return true;
}

/** The user id that a new user of the directory user gets. */
function computedUserId(run: SyncRun, user: DirectoryUser): string {
  return `${run.s.connection.strategy}|${user.subject}`;
}

/**
 * What the sync of a page needs to know about its users, in a few queries
 * instead of several per user. With `unmapped`, also what
 * `findFederatedUser` would read for each user without a mapping (most of
 * them on the first sync), when the adapter can read claims in bulk.
 */
async function loadKnownUsers(
  run: SyncRun,
  users: DirectoryUser[],
  options: { unmapped: boolean },
) {
  const { data, tenant_id, connection_id } = run.s;
  const mappings = new Map(
    (
      (await data.scimExternalIds.listByExternalIds?.(
        tenant_id,
        connection_id,
        users.map((it) => it.id),
      )) ?? []
    ).map((it): [string, ScimExternalId] => [it.external_id, it]),
  );

  const listByUserIds = data.scimExternalIds.listByUserIds;
  const candidates =
    options.unmapped && listByUserIds
      ? [
          ...new Set(
            users
              .filter((it) => it.in_scope && !mappings.has(it.id))
              .map((it) => computedUserId(run, it)),
          ),
        ]
      : [];
  const mappedIds = [...mappings.values()].map((it) => it.user_id);
  const found = new Map(
    (await listUsersById(run, [...new Set([...mappedIds, ...candidates])])).map(
      (user): [string, User] => [user.user_id, user],
    ),
  );

  const existing = new Map<string, User>();
  // A mapping can outlive its user, whose id may since have gone to a user
  // of another connection. `syncUser` then goes through `findFederatedUser`,
  // which removes the mapping and refuses that user.
  for (const id of mappedIds) {
    const user = found.get(id);
    if (user?.connection === run.s.connection.name) {
      existing.set(user.user_id, user);
    }
  }

  let unmapped: ((user: DirectoryUser) => UnmappedIdentityReads) | undefined;
  if (listByUserIds && candidates.length > 0) {
    const claims = new Map(
      (await listByUserIds(tenant_id, connection_id, candidates)).map(
        (it): [string, ScimExternalId] => [it.user_id, it],
      ),
    );
    unmapped = (user) => {
      const id = computedUserId(run, user);
      return { user: found.get(id) ?? null, claimed: claims.get(id) ?? null };
    };
  }
  return { mappings, existing, unmapped };
}

/** The users with these ids, of any connection; missing ones are left out. */
export async function listUsersById(
  run: SyncRun,
  ids: string[],
): Promise<User[]> {
  const { data, tenant_id } = run.s;
  const users: User[] = [];
  for (let i = 0; i < ids.length; i += USER_LOOKUP_BATCH) {
    const batch = ids.slice(i, i + USER_LOOKUP_BATCH);
    const { users: found } = await data.users.list(tenant_id, {
      page: 0,
      per_page: batch.length,
      include_totals: false,
      q: batch.map((id) => `user_id:${escapeLuceneValue(id)}`).join(" OR "),
    });
    users.push(...found);
  }
  return users;
}

/**
 * The user that a concurrent sign-in created with the claim this sync made
 * too, after the sync's own create failed. The claim is shared, so it is
 * only removed when the id belongs to a user of another connection, where it
 * can never be used. Otherwise it stays: it reserves only this identity's own
 * id, and the next creation takes it over. Throws `err` when there is no such
 * user.
 */
async function claimWinner(
  run: SyncRun,
  identity: FederatedIdentity,
  err: unknown,
): Promise<User> {
  const { s } = run;
  const holder = await s.data.users.get(s.tenant_id, identity.user_id);
  if (holder?.connection === s.connection.name) {
    const claim = await s.data.scimExternalIds.getByUserId(
      s.tenant_id,
      s.connection_id,
      identity.user_id,
    );
    if (claim?.external_id === identity.external_id) return holder;
  } else if (holder) {
    await run.heartbeat();
    await s.data.scimExternalIds.remove(
      s.tenant_id,
      s.connection_id,
      identity.user_id,
    );
  }
  throw err;
}

async function syncUser(
  run: SyncRun,
  user: DirectoryUser,
  mapping: ScimExternalId | undefined,
  known: User | undefined,
  /** Read with the page, for a user whose external id has no mapping. */
  unmapped: UnmappedIdentityReads | undefined,
): Promise<void> {
  const { s, state } = run;
  const identity = {
    tenant_id: s.tenant_id,
    connection: { id: s.connection_id, name: s.connection.name },
    external_id: user.id,
    user_id: computedUserId(run, user),
  };
  const mapped = mapDirectoryUser(run.provisioning.mapping, user);
  let current = known ?? (await findFederatedUser(s.data, identity, unmapped));

  if (!current) {
    // Claimed first, with its block, so that a user that is created is never
    // without them, and another identity can't take it meanwhile.
    const status = mapped.blocked ? "suspended" : "active";
    await run.heartbeat();
    const claimed = await rememberFederatedUser(
      s.data,
      identity,
      identity.user_id,
      status,
      { unmapped: !!unmapped },
    );
    // The claim can be left by a creation that failed, from when the user was
    // in another state. Its user doesn't exist, so no block is taken over.
    // One that was created just now has the status already.
    if (!claimed) {
      const claim = await s.data.scimExternalIds.getByUserId(
        s.tenant_id,
        s.connection_id,
        identity.user_id,
      );
      if (
        claim?.external_id === identity.external_id &&
        (claim.status ?? "active") !== status
      ) {
        await setStatus(run, identity.user_id, status);
      }
    }
    try {
      await run.heartbeat();
      await createProvisionedUser(
        s,
        newUserFields(identity.user_id, user, mapped),
        undefined,
      );
      run.wrote();
      state.summary.users_created++;
      return;
    } catch (err) {
      current = await claimWinner(run, identity, err);
    }
  }

  if (!known) {
    // A user from a sign-in or a migration, seen by the sync for the first
    // time.
    await run.heartbeat();
    await rememberFederatedUser(s.data, identity, current.user_id);
  }
  const { blocked, status } = blockChange(
    current,
    mapped.blocked,
    known ? mapping?.status : undefined,
  );
  let recorded = mapping?.status;
  const record = async (next: ExternalIdStatus | undefined) => {
    if (next && next !== recorded) {
      await setStatus(run, current.user_id, next);
      recorded = next;
    }
  };
  // The block is written on its own, before the profile, so a profile change
  // that fails (an email that is taken) cannot keep a suspended user in.
  // The sync only lifts the blocks it owns, so a block is recorded as its own
  // before it is written, and the record is changed after an unblock. A
  // failed write then leaves a state the next sync can finish.
  if (blocked === true) {
    await record(status);
    await run.heartbeat();
    await updateProvisionedUser(
      run.ctx,
      s,
      current,
      { blocked: true },
      undefined,
    );
    run.wrote();
    state.summary.users_blocked++;
  } else if (blocked === false) {
    await run.heartbeat();
    await updateProvisionedUser(
      run.ctx,
      s,
      current,
      { blocked: false },
      undefined,
    );
    run.wrote();
    state.summary.users_unblocked++;
  }
  await record(status);

  const changes = changedFields(current, user, mapped);
  if (Object.keys(changes).length > 0) {
    await run.heartbeat();
    await updateProvisionedUser(run.ctx, s, current, changes, undefined);
    run.wrote();
    state.summary.users_updated++;
  }
  if (current.linked_to) {
    addUserError(state, {
      identity_user_id: user.id,
      operation: "link",
      reason: "synced_user_is_not_primary",
    });
  }
}

/**
 * Whether the block changes, and what to remember about it. The sync lifts
 * only its own blocks: the status says `suspended` or `deleted` when it was
 * the one that blocked, so an administrator's block stays.
 */
function blockChange(
  user: User,
  shouldBlock: boolean,
  status: ExternalIdStatus | undefined,
): { blocked?: boolean; status?: ExternalIdStatus } {
  const ownBlock = status === "suspended" || status === "deleted";
  if (shouldBlock) {
    if (!user.blocked) return { blocked: true, status: "suspended" };
    return ownBlock ? { status: "suspended" } : {};
  }
  return {
    status: "active",
    ...(ownBlock && user.blocked ? { blocked: false } : {}),
  };
}

async function deprovisionUser(
  run: SyncRun,
  mapping: ScimExternalId,
  user: User | undefined,
): Promise<void> {
  if (!user) return;
  if (user.blocked && mapping.status !== "suspended") {
    // Done already, or blocked by somebody else, who is also the one to lift
    // it.
    return;
  }
  // Recorded before the block, as in syncUser. `deleted` on a user that is
  // not blocked is a block that failed, and is finished here.
  if (mapping.status !== "deleted") {
    await setStatus(run, user.user_id, "deleted");
  }
  if (!user.blocked) {
    await run.heartbeat();
    await updateProvisionedUser(
      run.ctx,
      run.s,
      user,
      { blocked: true },
      undefined,
    );
    run.wrote();
    run.state.summary.users_blocked++;
  }
}

async function setStatus(
  run: SyncRun,
  userId: string,
  status: ExternalIdStatus,
): Promise<void> {
  const { data, tenant_id, connection_id } = run.s;
  await run.heartbeat();
  await data.scimExternalIds.setStatus?.(
    tenant_id,
    connection_id,
    userId,
    status,
  );
}

function newUserFields(
  userId: string,
  user: DirectoryUser,
  mapped: MappedUser,
) {
  return {
    name: user.email,
    ...mapped.fields,
    user_id: userId,
    email: user.email,
    blocked: mapped.blocked,
    app_metadata: mergePlaced({}, mapped.app_metadata) ?? {},
    user_metadata: mergePlaced({}, mapped.user_metadata) ?? {},
    profileData: JSON.stringify(mergePlaced({}, mapped.profile) ?? {}),
  };
}

function changedFields(
  current: User,
  user: DirectoryUser,
  mapped: MappedUser,
): Partial<UserInsert> {
  const before: Record<string, unknown> = current;
  const changes: Partial<UserInsert> = Object.fromEntries(
    Object.entries(mapped.fields).filter(
      ([field, value]) => !sameJson(before[field], value),
    ),
  );
  if (current.email?.toLowerCase() !== user.email) {
    changes.email = user.email;
    changes.email_verified = true;
  }
  const app_metadata = mergePlaced(current.app_metadata, mapped.app_metadata);
  if (app_metadata) changes.app_metadata = app_metadata;
  const user_metadata = mergePlaced(
    current.user_metadata,
    mapped.user_metadata,
  );
  if (user_metadata) changes.user_metadata = user_metadata;
  const profile = mergePlaced(
    parseProfileData(current.profileData),
    mapped.profile,
  );
  if (profile) changes.profileData = JSON.stringify(profile);
  return changes;
}

function isConflict(err: unknown): boolean {
  return (
    (err instanceof HTTPException || err instanceof ScimError) &&
    err.status === 409
  );
}

function reportUserError(
  run: SyncRun,
  externalId: string,
  operation: string,
  err: unknown,
): void {
  if (err instanceof LeaseLostError) throw err;
  let reason = "unexpected_error";
  if (err instanceof IdentityConflictError) {
    reason = "user_id_belongs_to_another_user";
  } else if (isConflict(err)) {
    reason = "email_or_username_is_taken";
  } else if (err instanceof HTTPException && err.status < 500) {
    // A pre-registration or pre-update action said no.
    reason = "refused";
  } else {
    console.error(
      `Directory sync of user ${externalId} in ${run.s.connection_id} failed:`,
      err,
    );
  }
  addUserError(run.state, { identity_user_id: externalId, operation, reason });
}
