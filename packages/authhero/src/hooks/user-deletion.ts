import { Context } from "hono";
import {
  DataAdapters,
  LogTypes,
  OutboxEventInsert,
  StrategyType,
} from "@authhero/adapter-interfaces";
import { HTTPException } from "hono/http-exception";
import { Bindings, Variables } from "../types";
import { logMessage } from "../helpers/logging";
import { listLinkedUserIds } from "../helpers/users";
import { revokeUserSessions } from "../helpers/revoke-user-sessions";
import { JSONHTTPException } from "../errors/json-http-exception";
import { HookRequest } from "../types/Hooks";
import {
  buildPostHookEvent,
  relayOutboxEvent,
  dispatchPostHookInline,
} from "../helpers/hook-events";
import { preUserDeletionWebhook } from "./webhooks";
import { createTokenAPI } from "./helpers/token-api";
import { stripInternalUserFields } from "../helpers/hook-user-payload";
import { runPreUserActions } from "./lifecycle-codehooks";

/**
 * Decorator applied by `addDataHooks` to `users.remove`. Runs pre-deletion
 * hooks (outside any transaction), then removes the user inside a single
 * `data.transaction`. Accounts linked to the user are removed with it, as
 * Auth0 does; unlink an account first to keep it. It is the deletion of one
 * user: hooks, webhooks and the log entry fire once, for the primary, with the
 * ids of the linked accounts. Post-deletion webhook delivery is handed to
 * the outbox for retryable dispatch.
 */
export function createUserDeletionHooks(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  data: DataAdapters,
) {
  return async (tenant_id: string, user_id: string) => {
    const commit = await prepareUserDeletion(ctx, data, tenant_id, user_id);
    return commit ? commit() : false;
  };
}

/** An account was linked after the sessions of the user's accounts ended. */
class AccountLinkedMeanwhileError extends Error {
  constructor(readonly userIds: string[]) {
    super("An account was linked while its primary was being deleted");
  }
}

/**
 * Approve deletion before a caller performs retryable access/mapping cleanup.
 * The returned commit runs the existing transactional delete and post hooks;
 * it never repeats pre hooks. If cleanup fails, the user still exists for retry.
 *
 * A caller that ended the sessions of the user passes the ids of the linked
 * accounts whose sessions it ended as well. The commit then ends those of an
 * account that was linked since, before that account is deleted.
 */
export async function prepareUserDeletion(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  data: DataAdapters,
  tenant_id: string,
  user_id: string,
): Promise<((endedLinkedUserIds?: string[]) => Promise<boolean>) | null> {
  // Get user details before deletion for logging and hooks
  const userToDelete = await data.users.get(tenant_id, user_id);

  // A missing user has no deletion to prepare.
  if (!userToDelete) {
    return null;
  }

  let linked_user_ids = await listLinkedUserIds(data.users, tenant_id, user_id);

  // Build request object for hooks
  const request: HookRequest = {
    method: ctx.req.method,
    ip: ctx.var.ip || ctx.get("ip") || "",
    user_agent: ctx.var.useragent || ctx.get("useragent") || "",
    url: ctx.req.url,
  };

  // Call pre-user-deletion hook if configured
  if (ctx.env.hooks?.onExecutePreUserDeletion) {
    try {
      await ctx.env.hooks.onExecutePreUserDeletion(
        {
          ctx,
          user: stripInternalUserFields(userToDelete),
          user_id,
          linked_user_ids,
          request,
          tenant: {
            id: tenant_id,
          },
        },
        {
          cancel: () => {
            throw new JSONHTTPException(400, {
              message: "User deletion cancelled by pre-deletion hook",
            });
          },
          token: createTokenAPI(ctx, tenant_id),
        },
      );
    } catch (err) {
      if (err instanceof HTTPException) {
        throw err;
      }
      logMessage(ctx, tenant_id, {
        type: LogTypes.FAILED_HOOK,
        description: `Pre user deletion hook failed: ${err instanceof Error ? err.message : String(err)}`,
        targetType: "user",
        targetId: user_id,
      });
      throw new JSONHTTPException(400, {
        message: "Pre user deletion hook failed",
      });
    }
  }

  await runPreUserActions(ctx, tenant_id, "pre-user-deletion", {
    user: stripInternalUserFields(userToDelete),
    user_id,
    linked_user_ids,
    tenant: { id: tenant_id },
    request,
  });

  // Invoke pre-user-deletion webhooks
  try {
    await preUserDeletionWebhook(ctx)(tenant_id, userToDelete, linked_user_ids);
  } catch (err) {
    logMessage(ctx, tenant_id, {
      type: LogTypes.FAILED_HOOK,
      description: `Pre user deletion webhook failed: ${err instanceof Error ? err.message : String(err)}`,
      targetType: "user",
      targetId: user_id,
    });
    throw new JSONHTTPException(400, {
      message: "Pre user deletion webhook failed",
    });
  }

  return async (endedLinkedUserIds) => {
    const ended = endedLinkedUserIds && new Set(endedLinkedUserIds);
    // The adapter removes the user, every account linked to it and all that
    // is stored for them. No external I/O inside this transaction — webhooks
    // and user code already ran in the pre-deletion phase above — so it can run
    // again after a deadlock.
    let deletionEvent: OutboxEventInsert | undefined;
    const deleteAccounts = () =>
      data.transaction(
        async (trxData) => {
          // Read again: the pre-deletion phase can take seconds, and nothing else
          // keeps a record of the accounts that go.
          linked_user_ids = await listLinkedUserIds(
            trxData.users,
            tenant_id,
            user_id,
          );
          // Ending sessions sends requests, so not in here.
          const late = ended
            ? linked_user_ids.filter((id) => !ended.has(id))
            : [];
          if (late.length > 0) throw new AccountLinkedMeanwhileError(late);
          // Written atomically with the delete (issue #1057), under an id that is
          // known here. `undefined` when the outbox isn't configured — the inline
          // fallback below runs then.
          deletionEvent = buildPostHookEvent(
            ctx,
            tenant_id,
            "post-user-deletion",
            userToDelete,
            { linkedUserIds: linked_user_ids },
          );
          return trxData.users.remove(tenant_id, user_id, {
            outboxEvents: deletionEvent ? [deletionEvent] : undefined,
          });
        },
        { retryLockConflicts: true },
      );

    let result: boolean | undefined;
    while (result === undefined) {
      try {
        result = await deleteAccounts();
      } catch (error) {
        if (!ended || !(error instanceof AccountLinkedMeanwhileError)) {
          throw error;
        }
        for (const id of error.userIds) {
          await revokeUserSessions(ctx, tenant_id, id);
          ended.add(id);
        }
      }
    }

    if (result) {
      logMessage(ctx, tenant_id, {
        type: LogTypes.SUCCESS_USER_DELETION,
        description: `Deleted user: ${userToDelete.email || user_id}`,
        userId: user_id,
        targetType: "user",
        targetId: user_id,
        strategy: userToDelete.provider || "auth0",
        strategy_type: userToDelete.is_social
          ? StrategyType.SOCIAL
          : StrategyType.DATABASE,
        connection: userToDelete.connection || "",
        body: {
          tenant: tenant_id,
          connection: userToDelete.connection || "",
        },
        ...(linked_user_ids.length > 0 && {
          diagnostics: { linked_user_ids },
        }),
      });
    }

    // Post-deletion hooks run after the commit transaction has closed.
    if (result) {
      // Webhook delivery is enqueued via the outbox so it retries with backoff
      // rather than firing inline. The event row was already persisted
      // atomically with the delete above; here we only relay its id so the
      // middleware delivers it. When the outbox isn't configured, fall back to
      // inline dispatch.
      if (deletionEvent) {
        relayOutboxEvent(ctx, deletionEvent.id);
      } else {
        dispatchPostHookInline(
          ctx,
          tenant_id,
          "post-user-deletion",
          userToDelete,
          { linkedUserIds: linked_user_ids },
        );
      }

      if (ctx.env.hooks?.onExecutePostUserDeletion) {
        try {
          await ctx.env.hooks.onExecutePostUserDeletion(
            {
              ctx,
              user: stripInternalUserFields(userToDelete),
              user_id,
              linked_user_ids,
              request,
              tenant: {
                id: tenant_id,
              },
            },
            {
              token: createTokenAPI(ctx, tenant_id),
            },
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          const errorName = err instanceof Error ? err.name : undefined;
          logMessage(ctx, tenant_id, {
            type: LogTypes.FAILED_HOOK,
            description: `Post user deletion hook failed for ${userToDelete.email || userToDelete.phone_number || user_id}: ${message}`,
            userId: user_id,
            targetType: "user",
            targetId: user_id,
            connection: userToDelete.connection,
            details: {
              error: message,
              error_name: errorName,
              error_stack: stack,
              user_email: userToDelete.email,
              user_phone_number: userToDelete.phone_number,
              user_provider: userToDelete.provider,
              user_connection: userToDelete.connection,
            },
          });
          // Don't throw - user is already deleted
        }
      }
    }

    return result;
  };
}
