import { z } from "@hono/zod-openapi";

const count = z.number().int().default(0);

/** What a sync has changed. Part of the log events and of the dry run. */
export const syncSummarySchema = z.object({
  users_created: count,
  users_updated: count,
  users_blocked: count,
  users_unblocked: count,
  groups_created: count,
  groups_updated: count,
  groups_removed: count,
  memberships_added: count,
  memberships_removed: count,
});
export type SyncSummary = z.infer<typeof syncSummarySchema>;

const userErrorSchema = z.object({
  identity_user_id: z.string(),
  operation: z.string(),
  reason: z.string(),
});
export type UserError = z.infer<typeof userErrorSchema>;

/** Auth0's log events carry at most this many. */
const MAX_USER_ERRORS = 100;
const MAX_GROUP_ERRORS = 20;

/**
 * The progress of one sync, saved between runs. Nothing in it is needed to
 * be correct: every step compares before it writes, so repeating one only
 * costs time.
 */
export const syncStateSchema = z.object({
  /** Automatic, as opposed to requested. */
  scheduled: z.boolean(),
  created_at: z.string(),
  started_at: z.string().optional(),
  phase: z
    .enum(["users", "deleted_users", "groups", "members", "done"])
    .default("users"),
  /** Where the phase continues; absent at its start. */
  cursor: z.string().optional(),
  summary: syncSummarySchema.prefault({}),
  user_errors: z.array(userErrorSchema).default([]),
  user_errors_summary: z.record(z.string(), z.number()).default({}),
  group_errors: z.array(z.string()).default([]),
  /** Runs in a row that got nowhere because the directory didn't answer. */
  stalls: z.number().int().default(0),
  /** Times a phase had to begin again because of an expired page token. */
  restarts: z.number().int().default(0),
});
export type SyncState = z.infer<typeof syncStateSchema>;

export function newSyncState(params: {
  scheduled: boolean;
  created_at: string;
}): SyncState {
  return syncStateSchema.parse(params);
}

export function addUserError(state: SyncState, error: UserError): void {
  // A page that is repeated after a pause reports its errors again.
  if (
    state.user_errors.some(
      (it) =>
        it.identity_user_id === error.identity_user_id &&
        it.operation === error.operation,
    )
  ) {
    return;
  }
  state.user_errors_summary[error.reason] =
    (state.user_errors_summary[error.reason] ?? 0) + 1;
  if (state.user_errors.length < MAX_USER_ERRORS) {
    state.user_errors.push(error);
  }
}

export function addGroupError(state: SyncState, error: string): void {
  if (
    state.group_errors.length < MAX_GROUP_ERRORS &&
    !state.group_errors.includes(error)
  ) {
    state.group_errors.push(error);
  }
}

/** The text for `last_synchronization_error`; undefined without errors. */
export function describeErrors(state: SyncState): string | undefined {
  const reasons = Object.entries(state.user_errors_summary);
  const users = reasons.reduce((sum, [, n]) => sum + n, 0);
  const parts = [
    ...state.group_errors,
    ...(users > 0
      ? [
          `${users} user${users === 1 ? "" : "s"} could not be synchronized: ${reasons
            .map(([reason, n]) => `${reason} (${n})`)
            .join(", ")}`,
        ]
      : []),
  ];
  return parts.length > 0 ? parts.join(". ").slice(0, 1000) : undefined;
}
