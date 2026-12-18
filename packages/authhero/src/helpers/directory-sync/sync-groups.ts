import { HTTPException } from "hono/http-exception";
import {
  Group,
  SYNCED_GROUP_NAME_MAX_LENGTH,
  ScimExternalId,
  SynchronizedGroup,
  groupNameError,
} from "@authhero/adapter-interfaces";
import {
  ProvisioningGroupContext,
  createGroupWithMembers,
  removeConnectionGroup,
  requireGroups,
  updateGroupWithMembers,
} from "../provisioning/groups";
import { INLINE_MEMBER_CHANGES, listAllMemberIds } from "../scim/group-members";
import { ScimError } from "../scim/responses";
import { LeaseLostError, SyncRun } from "./run";
import { DirectoryGroup, DirectorySourceError } from "./source";
import { MAX_STALLS, addGroupError, addUserError } from "./state";
import { listUsersById } from "./sync-users";

const LOCAL_PAGE = 100;

/**
 * Create, rename and remove the connection's groups. Resolves false when the
 * budget ran out; the step then has to be repeated, and what is done costs no
 * writes.
 */
export async function syncGroups(run: SyncRun): Promise<boolean> {
  const s = requireGroups(run.s);
  // Every attempt sees all groups, and reports their errors again.
  run.state.group_errors = [];

  const remote = new Map<string, DirectoryGroup>();
  await forEachPage(
    run,
    (page_token) => run.source.listGroups({ page_token }),
    (group) => remote.set(group.id, group),
  );

  const picked =
    run.provisioning.synchronize_groups === "selected"
      ? await listPickedGroups(run)
      : undefined;
  const wanted = picked
    ? picked.flatMap(({ id }) => remote.get(id) ?? [])
    : [...remote.values()];
  wanted.sort((a, b) => (a.id < b.id ? -1 : 1));

  const local = await listConnectionGroups(s);
  const byExternalId = new Map(
    local.flatMap((group): [string, Group][] =>
      group.external_id ? [[group.external_id, group]] : [],
    ),
  );

  // Reading the groups can take the whole budget. The first write still runs,
  // so that every attempt makes progress.
  let progressed = false;
  const stop = () => progressed && run.exhausted;

  // First, so that the name of a removed group is free.
  const wantedIds = new Set(wanted.map((it) => it.id));
  const pickedIds = picked && new Set(picked.map((it) => it.id));
  const obsolete = [...byExternalId].filter(([id]) => !wantedIds.has(id));
  for (const [externalId, group] of obsolete) {
    if (stop()) return false;
    await withoutStopping(
      run,
      { id: externalId, name: group.name },
      async () => {
        // A deselected group goes in any case. Otherwise only the directory
        // itself saying the group is gone counts, not a list that misses it.
        const deselected =
          pickedIds !== undefined && !pickedIds.has(externalId);
        if (
          !deselected &&
          !remote.has(externalId) &&
          !(await isGone(run, externalId))
        ) {
          return;
        }
        // Groups inside it stay, and lose their parent.
        await run.heartbeat();
        await removeConnectionGroup(s, group);
        run.wrote();
        progressed = true;
        run.state.summary.groups_removed++;
      },
    );
  }
  for (const { id, name } of picked ?? []) {
    if (remote.has(id)) continue;
    await withoutStopping(run, { id, name }, async () => {
      if (!(await isGone(run, id))) return;
      await run.provisionings.removeGroups(s.tenant_id, s.connection_id, [id]);
    });
  }

  const writable = withUsableNames(run, wanted);
  let todo = writable.filter(
    ({ id, name }) => byExternalId.get(id)?.name !== name,
  );
  // A group can take over a name that another one is about to leave, so keep
  // going for as long as that frees something.
  while (todo.length > 0) {
    const taken: DirectoryGroup[] = [];
    let freed = false;
    for (const group of todo) {
      if (stop()) return false;
      await run.heartbeat();
      // A group that fails is reported, and not tried again in this run.
      await withoutStopping(run, group, async () => {
        if (await writeGroup(run, s, group, byExternalId.get(group.id))) {
          progressed = true;
          freed = true;
        } else {
          taken.push(group);
        }
      });
    }
    if (taken.length > 0 && !freed) {
      for (const { name } of taken) {
        addGroupError(
          run.state,
          `The group "${name}" was not synchronized, because another group of the connection has that name`,
        );
      }
      break;
    }
    todo = taken;
  }
  return true;
}

/**
 * Bring the members of the synced groups up to date, one group at a time.
 * `cursor` is the external id of the last one that is done, or was given up.
 */
export async function syncMembers(run: SyncRun): Promise<boolean> {
  const s = requireGroups(run.s);
  const groups = (await listConnectionGroups(s))
    .flatMap((group) =>
      group.external_id ? [{ group, external_id: group.external_id }] : [],
    )
    .filter(
      ({ external_id }) =>
        run.state.cursor === undefined || external_id > run.state.cursor,
    )
    .sort((a, b) => (a.external_id < b.external_id ? -1 : 1));

  let everyone: Promise<ScimExternalId[]> | undefined;
  const listEveryone = () => (everyone ??= listActiveMappings(run));
  for (const { group, external_id } of groups) {
    if (run.stopping) return false;
    let complete = true;
    await withoutStopping(
      run,
      { id: external_id, name: group.name },
      async () => {
        complete = await syncGroupMembers(
          run,
          s,
          { group, external_id },
          listEveryone,
        );
        run.state.stalls = 0;
      },
    );
    if (!complete) return false;
    run.state.cursor = external_id;
    await run.progress();
  }
  return true;
}

/**
 * The members of one group. Resolves false when the budget ran out; the next
 * run computes what is left.
 */
async function syncGroupMembers(
  run: SyncRun,
  s: ProvisioningGroupContext,
  { group, external_id }: { group: Group; external_id: string },
  listEveryone: () => Promise<ScimExternalId[]>,
): Promise<boolean> {
  // The external id of each wanted user, to report the ones refused.
  const wanted = new Map<string, string>();
  const externalIds: string[] = [];
  let isEveryone = false;
  try {
    await forEachPage(
      run,
      (page_token) =>
        run.source.listMembers({
          group_id: external_id,
          transitive: true,
          page_token,
        }),
      (member) => {
        if (member.type === "user") externalIds.push(member.id);
        else if (member.type === "everyone") isEveryone = true;
      },
    );
  } catch (err) {
    // Deleted since the groups were listed. The next sync removes it, and
    // until then its members stay: a part of a list says nothing about the
    // members that are not in it.
    if (err instanceof DirectorySourceError && err.code === "not_found") {
      return true;
    }
    throw err;
  }
  for (const it of await mappingsOf(run, externalIds)) {
    wanted.set(it.user_id, it.external_id);
  }
  if (isEveryone) {
    for (const it of await listEveryone()) {
      wanted.set(it.user_id, it.external_id);
    }
  }

  const current = new Set(
    await listAllMemberIds(s.data, s.tenant_id, group.id),
  );
  const changes = [
    ...[...wanted.keys()]
      .filter((id) => !current.has(id))
      .map((user_id) => ({ op: "add" as const, user_id })),
    ...[...current]
      .filter((id) => !wanted.has(id))
      .map((user_id) => ({ op: "remove" as const, user_id })),
  ];
  // The first batch that changes something always runs, so a large group
  // makes progress. The batches of users who can't be members come back in
  // every run, and don't count.
  let wrote = false;
  for (let i = 0; i < changes.length; i += INLINE_MEMBER_CHANGES) {
    if (wrote && run.exhausted) return false;
    const chunk = await withoutOtherUsers(
      run,
      changes.slice(i, i + INLINE_MEMBER_CHANGES),
      wanted,
    );
    if (chunk.length === 0) continue;
    await run.heartbeat();
    // Applied only while the run still holds the lease, checked in the same
    // atomic write: a run that was paused after the heartbeat, and taken over
    // meanwhile, changes nothing.
    const applied = await s.groups.updateWithMembers(
      s.tenant_id,
      group.id,
      {},
      {
        add: chunk.flatMap((it) => (it.op === "add" ? [it.user_id] : [])),
        remove: chunk.flatMap((it) => (it.op === "remove" ? [it.user_id] : [])),
      },
      undefined,
      run.lease,
    );
    if (!applied) {
      // Throws when the lease is lost; otherwise the group was removed
      // meanwhile.
      await run.save();
      break;
    }
    run.wrote();
    wrote = true;
    const added = chunk.filter((it) => it.op === "add").length;
    run.state.summary.memberships_added += added;
    run.state.summary.memberships_removed += chunk.length - added;
  }
  return true;
}

/**
 * Work on one group. When that fails for a reason that can be the group's
 * own, it is reported and left as it is, so that it can't keep the sync from
 * the groups behind it in every run. A directory that doesn't answer is
 * waited for first.
 */
async function withoutStopping(
  run: SyncRun,
  group: { id: string; name?: string },
  work: () => Promise<void>,
): Promise<void> {
  try {
    await work();
  } catch (err) {
    if (err instanceof LeaseLostError) throw err;
    let reason = "an unexpected error";
    if (err instanceof DirectorySourceError) {
      const gaveUp =
        err.code === "unexpected" ||
        (err.code === "unavailable" && run.state.stalls >= MAX_STALLS);
      if (!gaveUp) throw err;
      reason = `an error of the directory: ${err.message}`;
    } else {
      // Without the message: a database error can quote the members' ids,
      // which have their email addresses.
      console.error(
        `Directory sync of group ${group.id} in ${run.s.connection_id} failed: ${
          err instanceof Error ? err.name : "unknown error"
        }`,
      );
    }
    addGroupError(
      run.state,
      `The group "${group.name ?? group.id}" was not synchronized completely, because of ${reason}`,
    );
  }
}

async function forEachPage<T>(
  run: SyncRun,
  load: (page_token?: string) => Promise<{ items: T[]; next?: string }>,
  handle: (item: T) => void,
): Promise<void> {
  let page_token: string | undefined;
  do {
    const page = await load(page_token);
    page.items.forEach(handle);
    page_token = page.next;
    await run.heartbeat();
  } while (page_token);
}

async function listPickedGroups(run: SyncRun): Promise<SynchronizedGroup[]> {
  const groups: SynchronizedGroup[] = [];
  let from: string | undefined;
  do {
    const page = await run.provisionings.listGroups(
      run.s.tenant_id,
      run.s.connection_id,
      { take: LOCAL_PAGE, from },
    );
    groups.push(...page.groups);
    from = page.next;
  } while (from);
  return groups;
}

async function listConnectionGroups(
  s: ProvisioningGroupContext,
): Promise<Group[]> {
  const groups: Group[] = [];
  // The first request has no cursor, `take` is what asks for one.
  let from: string | undefined;
  do {
    const page = await s.groups.list(s.tenant_id, {
      connection_id: s.connection_id,
      take: LOCAL_PAGE,
      ...(from ? { from } : {}),
    });
    groups.push(...page.groups);
    from = page.next;
  } while (from);
  return groups;
}

/**
 * Whether the directory itself says the group doesn't exist. That it was
 * missing from a list is not enough: with the group, the roles that were
 * assigned to it would be lost.
 */
async function isGone(run: SyncRun, groupId: string): Promise<boolean> {
  try {
    await run.source.listMembers({
      group_id: groupId,
      transitive: false,
      limit: 1,
    });
    return false;
  } catch (err) {
    if (err instanceof DirectorySourceError && err.code === "not_found") {
      return true;
    }
    throw err;
  }
}

/** The groups with a valid, unique name; the others are reported. */
function withUsableNames(
  run: SyncRun,
  groups: DirectoryGroup[],
): DirectoryGroup[] {
  const key = (group: DirectoryGroup) => group.name.toLowerCase();
  const names = new Map<string, DirectoryGroup[]>();
  for (const group of groups) {
    names.set(key(group), [...(names.get(key(group)) ?? []), group]);
  }
  const label = (group: DirectoryGroup) => group.email ?? group.id;
  return groups.filter((group) => {
    const invalid = groupNameError(group.name, SYNCED_GROUP_NAME_MAX_LENGTH);
    if (invalid) {
      addGroupError(
        run.state,
        `The group ${label(group)} was not synchronized, because its name ${invalid}`,
      );
      return false;
    }
    const same = names.get(key(group)) ?? [];
    if (same.length > 1) {
      addGroupError(
        run.state,
        `${same.length} groups are named "${same[0]?.name}" and were not synchronized, because group names must be unique: ${same.map(label).join(", ")}`,
      );
      return false;
    }
    return true;
  });
}

/** Resolves false when the name is taken by another group. */
async function writeGroup(
  run: SyncRun,
  s: ProvisioningGroupContext,
  { id, name }: DirectoryGroup,
  existing: Group | undefined,
): Promise<boolean> {
  try {
    if (existing) {
      await updateGroupWithMembers(run.ctx, s, existing, { name }, null);
      run.state.summary.groups_updated++;
    } else {
      // Made in advance, so that roles could be assigned to it.
      const prepared = (
        await s.groups.list(s.tenant_id, {
          connection_id: s.connection_id,
          name,
          per_page: 2,
        })
      ).groups.find((it) => it.name === name);
      if (prepared?.external_id) return false;
      if (prepared) {
        await updateGroupWithMembers(
          run.ctx,
          s,
          prepared,
          { external_id: id },
          null,
        );
        run.state.summary.groups_updated++;
      } else {
        await createGroupWithMembers(
          run.ctx,
          s,
          {
            name,
            external_id: id,
            type: "connection",
            connection_id: s.connection_id,
          },
          null,
        );
        run.state.summary.groups_created++;
      }
    }
    run.wrote();
    return true;
  } catch (err) {
    if (
      (err instanceof ScimError || err instanceof HTTPException) &&
      err.status === 409
    ) {
      return false;
    }
    throw err;
  }
}

/** The mappings of these external ids; members that were never synced are left out. */
async function mappingsOf(
  run: SyncRun,
  externalIds: string[],
): Promise<ScimExternalId[]> {
  if (externalIds.length === 0) return [];
  const { data, tenant_id, connection_id } = run.s;
  return (
    (await data.scimExternalIds.listByExternalIds?.(
      tenant_id,
      connection_id,
      externalIds,
    )) ?? []
  );
}

/**
 * Leaves out the additions of users that are not of the connection. A mapping
 * can outlive its user, whose id may since have gone to a user of another
 * connection, who must not get the group's roles. Those are reported, as the
 * user sync does; users that don't exist are skipped.
 */
async function withoutOtherUsers(
  run: SyncRun,
  chunk: MemberChange[],
  externalIds: Map<string, string>,
): Promise<MemberChange[]> {
  const added = chunk.flatMap((it) => (it.op === "add" ? [it.user_id] : []));
  if (added.length === 0) return chunk;
  const ours = new Set<string>();
  for (const user of await listUsersById(run, added)) {
    if (user.connection === run.s.connection.name) {
      ours.add(user.user_id);
    } else {
      addUserError(run.state, {
        identity_user_id: externalIds.get(user.user_id) ?? user.user_id,
        operation: "membership",
        reason: "user_id_belongs_to_another_user",
      });
    }
  }
  return chunk.filter((it) => it.op === "remove" || ours.has(it.user_id));
}

type MemberChange = { op: "add" | "remove"; user_id: string };

async function listActiveMappings(run: SyncRun): Promise<ScimExternalId[]> {
  const { data, tenant_id, connection_id } = run.s;
  const ids: ScimExternalId[] = [];
  let after: string | undefined;
  for (;;) {
    const page =
      (await data.scimExternalIds.listByConnection?.(tenant_id, connection_id, {
        after_user_id: after,
        take: LOCAL_PAGE,
      })) ?? [];
    ids.push(...page.filter((it) => it.status !== "deleted"));
    if (page.length < LOCAL_PAGE) return ids;
    after = page.at(-1)?.user_id;
  }
}
