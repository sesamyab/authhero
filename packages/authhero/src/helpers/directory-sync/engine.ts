import { nanoid } from "nanoid";
import {
  Connection,
  DirectorySyncStatus,
  LogTypes,
} from "@authhero/adapter-interfaces";
import { logMessage } from "../logging";
import { ProvisioningCtx } from "../provisioning/context";
import {
  adminConsentTokenProvider,
  createGoogleDirectory,
} from "./google-directory";
import { directoryRequirementError } from "./requirements";
import { LEASE_MS, LeaseLostError, SyncBudget, SyncRun } from "./run";
import { DirectorySource, DirectorySourceError } from "./source";
import {
  MAX_STALLS,
  SyncState,
  beginPage,
  describeErrors,
  newSyncState,
  syncStateSchema,
} from "./state";
import { syncGroups, syncMembers } from "./sync-groups";
import { syncDeletedUsers, syncUsers } from "./sync-users";

/** Auth0: 30 minutes after the previous sync has finished. */
export const SYNC_INTERVAL_MS = 30 * 60 * 1000;

const MAX_RESTARTS = 5;

/**
 * Optional in the adapter interface, but without them the sync would take
 * every user for unknown, and remove all members of the synced groups.
 */
const SYNC_EXTERNAL_ID_METHODS = [
  "listByExternalIds",
  "listByConnection",
  "setStatus",
  // A deleted connection must not leave its mappings behind.
  "removeByConnection",
] as const;

/**
 * `idle`: nothing to do, or another process does it; `paused`: the rest is
 * for the next run; `finished`: completed or failed.
 */
export type SyncRunResult = "idle" | "paused" | "finished";

export function createSynchronizationId(): string {
  return `dsync_${nanoid()}`;
}

function createDirectorySource(
  connection: Connection,
  deadline: number,
): DirectorySource {
  // The only strategy `directoryRequirementError` lets through.
  return createGoogleDirectory({
    options: connection.options,
    getAccessToken: adminConsentTokenProvider(connection.options, deadline),
    deadline,
  });
}

/**
 * Work on the sync of one connection, if it is due and nobody else does,
 * until it is finished or the budget is used.
 */
export async function runConnectionSync(
  ctx: ProvisioningCtx,
  params: { tenant_id: string; connection_id: string; budget: SyncBudget },
): Promise<SyncRunResult> {
  const { tenant_id, connection_id, budget } = params;
  const { data } = ctx.env;
  const { directoryProvisionings: provisionings, scimExternalIds } = data;
  if (!provisionings || !scimExternalIds) return "idle";

  const now = Date.now();
  const token = nanoid();
  const claim = await provisionings.claim(tenant_id, connection_id, {
    token,
    now: new Date(now).toISOString(),
    expires_at: new Date(now + LEASE_MS).toISOString(),
  });
  if (!claim) return "idle";

  const { provisioning } = claim;
  const parsed = syncStateSchema.safeParse(claim.state);
  const state = parsed.success
    ? parsed.data
    : newSyncState({
        scheduled: true,
        created_at: new Date(now).toISOString(),
      });
  const synchronization_id =
    (parsed.success ? provisioning.synchronization_id : undefined) ??
    createSynchronizationId();

  // Read in the guarded section below: a failed read must still finish the
  // claimed sync, instead of leaving it to the lease to expire.
  let connection: Connection | null = null;
  const finish = async (status: DirectorySyncStatus, error?: string) => {
    const finishedAt = Date.now();
    const recorded = await provisionings.finish(
      tenant_id,
      connection_id,
      token,
      {
        status,
        error,
        finished_at: new Date(finishedAt).toISOString(),
        next_synchronization_at: new Date(
          finishedAt + SYNC_INTERVAL_MS,
        ).toISOString(),
      },
    );
    if (!recorded) return;
    logSync(ctx, tenant_id, connection, synchronization_id, state, {
      status,
      completed_at: new Date(finishedAt).toISOString(),
      error,
    });
  };

  try {
    connection = await data.connections.get(tenant_id, connection_id);
    const missing = SYNC_EXTERNAL_ID_METHODS.find(
      (method) => !scimExternalIds[method],
    );
    const problem = missing
      ? `The database adapter does not support directory sync: scimExternalIds.${missing} is missing`
      : connection
        ? directoryRequirementError(connection, {
            synchronize_groups: provisioning.synchronize_groups,
            sync: true,
          })
        : "The connection does not exist";
    if (!connection || problem) {
      await finish("failed", problem);
      return "finished";
    }

    const run = new SyncRun({
      ctx,
      s: {
        tenant_id,
        connection_id,
        connection,
        data: { ...data, scimExternalIds },
      },
      provisionings,
      provisioning,
      source: createDirectorySource(connection, budget.deadline),
      synchronization_id,
      state,
      token,
      budget,
      // Not now: reading the connection took time, and the first heartbeat
      // must not trust a lease that may have expired meanwhile.
      claimedAt: now,
    });
    if (!state.started_at) {
      state.started_at = new Date(now).toISOString();
      await run.save();
      logSync(ctx, tenant_id, connection, synchronization_id, state);
    }

    if ((await runSteps(run)) === "paused") {
      await run.save({ release: true });
      return "paused";
    }
    const errors = describeErrors(state);
    await finish(errors ? "failed" : "completed", errors);
    return "finished";
  } catch (err) {
    if (err instanceof LeaseLostError) return "idle";
    if (!(err instanceof DirectorySourceError)) {
      console.error(
        `Directory sync of ${connection_id} (${tenant_id}) failed:`,
        err,
      );
    }
    await finish(
      "failed",
      err instanceof DirectorySourceError
        ? err.message
        : "The synchronization stopped because of an unexpected error",
    );
    return "finished";
  }
}

async function runSteps(run: SyncRun): Promise<"paused" | "done"> {
  const { state, source, provisioning } = run;
  for (;;) {
    if (run.exhausted) return "paused";
    try {
      if (!(await runStep())) return "paused";
      state.stalls = 0;
      if (state.phase === "done") return "done";
      await run.save();
    } catch (err) {
      if (!(err instanceof DirectorySourceError)) throw err;
      if (err.code === "unavailable" && state.stalls < MAX_STALLS) {
        state.stalls++;
        return "paused";
      }
      if (err.code === "invalid_page_token" && state.restarts < MAX_RESTARTS) {
        state.restarts++;
        // The pages are read from the start again. What is done costs no
        // writes, and `failed_users` are left out.
        if (state.phase !== "members") beginPage(state, undefined);
        continue;
      }
      throw err;
    }
  }

  /** Resolves false when the step has to be repeated by the next run. */
  async function runStep(): Promise<boolean> {
    // Groups can be turned off while a sync is paused in their phases.
    if (
      provisioning.synchronize_groups === "off" &&
      (state.phase === "groups" || state.phase === "members")
    ) {
      state.phase = "done";
      return true;
    }
    switch (state.phase) {
      case "users":
      case "deleted_users": {
        const deleted = state.phase === "deleted_users";
        const page = await source.listUsers({
          page_token: state.cursor,
          deleted,
        });
        // The directory answers, also when the page takes several runs.
        state.stalls = 0;
        const done = deleted
          ? await syncDeletedUsers(run, page.items)
          : await syncUsers(run, page.items);
        if (!done) return false;
        beginPage(state, page.next);
        if (page.next) return true;
        state.failed_users = [];
        if (!deleted) state.phase = "deleted_users";
        else if (provisioning.synchronize_groups === "off")
          state.phase = "done";
        else state.phase = "groups";
        return true;
      }
      case "groups":
        if (!(await syncGroups(run))) return false;
        state.phase = "members";
        return true;
      case "members":
        if (!(await syncMembers(run))) return false;
        state.phase = "done";
        return true;
      case "done":
        return true;
    }
  }
}

function logSync(
  ctx: ProvisioningCtx,
  tenantId: string,
  connection: Connection | null,
  synchronization_id: string,
  state: SyncState,
  result?: {
    status: DirectorySyncStatus;
    completed_at: string;
    error?: string;
  },
): void {
  const common = {
    synchronization_id,
    scheduled: state.scheduled,
    created_at: state.created_at,
    started_at: state.started_at ?? state.created_at,
  };
  const name = connection?.name ?? "";
  if (!result) {
    log(LogTypes.DIRECTORY_SYNC_STARTED, "started", common);
    return;
  }
  const details = {
    ...common,
    sync_status: result.status,
    completed_at: result.completed_at,
    summary: state.summary,
  };
  if (result.status === "completed") {
    log(LogTypes.DIRECTORY_SYNC_COMPLETED, "completed", details);
    return;
  }
  const failed = Object.values(state.user_errors_summary);
  log(LogTypes.DIRECTORY_SYNC_FAILED, `failed: ${result.error}`, {
    ...details,
    error: {
      message: result.error,
      user_errors: state.user_errors,
      user_errors_summary: state.user_errors_summary,
      user_errors_truncated:
        failed.reduce((sum, n) => sum + n, 0) > state.user_errors.length,
    },
  });

  function log(
    type:
      | typeof LogTypes.DIRECTORY_SYNC_STARTED
      | typeof LogTypes.DIRECTORY_SYNC_COMPLETED
      | typeof LogTypes.DIRECTORY_SYNC_FAILED,
    what: string,
    details: Record<string, unknown>,
  ) {
    logMessage(ctx, tenantId, {
      type,
      description: `Directory synchronization of ${name} ${what}`,
      connection: name,
      connection_id: connection?.id,
      strategy: connection?.strategy,
      strategy_type: "enterprise",
      details,
    });
  }
}
