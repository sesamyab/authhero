import { Context } from "hono";
import {
  DataAdapters,
  LogTypes,
  User,
  UserDataAdapter,
} from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../types";
import { logMessage } from "../helpers/logging";
import { JSONHTTPException } from "../errors/json-http-exception";
import { HookRequest } from "../types/Hooks";
import { createTokenAPI } from "./helpers/token-api";
import {
  sanitizeUserUpdates,
  stripInternalUserFields,
} from "../helpers/hook-user-payload";
import { runPreUserActions } from "./lifecycle-codehooks";
import { isTemplateHook, handleTemplateHook } from "./templatehooks";
import { builtInUserLinkingEnabled } from "../helpers/user-linking";
import {
  compareUsersByAge,
  getAllUsersByEmail,
  isLinkBlocked,
  isLinkableByEmail,
  linkUserTo,
} from "../helpers/users";
import {
  SYNCED_USER_MUST_BE_PRIMARY,
  choosePrimary,
  isDirectoryProvisionedUserId,
} from "../helpers/directory-sync/provisioned-user";
import {
  isSameIdentifier,
  normalizeEmail,
  withNormalizedEmail,
} from "../utils/email";
import { stripSessionTransferToken } from "../utils/session-transfer-token";
import {
  buildPostHookEvent,
  relayOutboxEvent,
  dispatchPostHookInline,
} from "../helpers/hook-events";

/**
 * Decorator applied by `addDataHooks` to `users.update`. Fires pre-update
 * hooks, then commits the update inside its own `data.transaction(...)` so
 * the write plus any follow-up email-based account linking are atomic.
 *
 * The single-field `linked_to` update fast-path at the top bypasses hooks to
 * avoid recursion when `commitUserHook` or the account-linking template call
 * back into `users.update`.
 */
export function createUserUpdateHooks(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  data: DataAdapters,
): UserDataAdapter["update"] {
  return async (tenant_id, user_id, updates) => {
    // Reject self-links unconditionally — a user pointing `linked_to` at its
    // own user_id corrupts identity resolution (the row becomes both primary
    // and secondary). Guard above the fast-path so direct writes via
    // `users.update({ linked_to })` are caught too.
    if ("linked_to" in updates && updates.linked_to === user_id) {
      throw new JSONHTTPException(400, {
        message: "Cannot link a user to itself",
      });
    }

    // Single-field `linked_to` updates skip the hooks, so the linking paths
    // below (and `linkUserTo` itself) can write links without re-entering this
    // decorator. They do *not* skip the one-hop invariant: this is the
    // chokepoint every `linked_to` write passes through, so the management
    // API's link endpoint and consumer-authored hook code are safe by
    // construction rather than by remembering to call the right helper
    // (issue #1250).
    //
    // `data` is the undecorated adapter set (see `addDataHooks`), so the reads
    // and repointing writes below cannot recurse back into here.
    if (Object.keys(updates).length === 1 && "linked_to" in updates) {
      const { linked_to } = updates;
      // Unlinking is always safe — it only ever makes the graph shallower.
      if (!linked_to) {
        return data.users.update(tenant_id, user_id, updates);
      }
      // Before the transaction: these are reads of other tables.
      if (await isDirectoryProvisionedUserId(data, tenant_id, user_id)) {
        throw new JSONHTTPException(400, {
          message: SYNCED_USER_MUST_BE_PRIMARY,
        });
      }
      // Repointing the children and demoting the parent must be atomic: a
      // crash between them is precisely the stranded-secondary state.
      return data.transaction(
        async (trxData) => {
          await linkUserTo({
            userAdapter: trxData.users,
            tenant_id,
            userId: user_id,
            primaryId: linked_to,
          });
          return true;
        },
        { retryLockConflicts: true },
      );
    }

    // Fetch the user before it's updated
    const user = await data.users.get(tenant_id, user_id);

    if (!user) {
      throw new JSONHTTPException(404, {
        message: "User not found",
      });
    }
    const previousUser = structuredClone(user);

    // Build request object once for reuse
    const request: HookRequest = {
      method: ctx.req.method,
      ip: ctx.var.ip || ctx.get("ip") || "",
      user_agent: ctx.var.useragent || ctx.get("useragent") || "",
      // A profile update during /authorize must not hand the hook a
      // session_transfer_token that is still in the request URL.
      url: stripSessionTransferToken(ctx.req.url),
    };

    // Call pre-user-update hooks if configured
    if (ctx.env.hooks?.onExecutePreUserUpdate) {
      try {
        await ctx.env.hooks.onExecutePreUserUpdate(
          {
            ctx,
            tenant: { id: tenant_id },
            user_id,
            user: stripInternalUserFields(user),
            updates,
            request,
          },
          {
            user: {
              setUserMetadata: async (key, value) => {
                updates[key] = value;
              },
            },
            cancel: () => {
              throw new JSONHTTPException(400, {
                message: "User update cancelled by pre-update hook",
              });
            },
            token: createTokenAPI(ctx, tenant_id),
          },
        );
      } catch (err) {
        logMessage(ctx, tenant_id, {
          type: LogTypes.ACTIONS_EXECUTION_FAILED,
          description: `Pre user update hook failed: ${err instanceof Error ? err.message : "Unknown error"}`,
          userId: user_id,
          targetType: "user",
          targetId: user_id,
        });
        throw new JSONHTTPException(400, {
          message: "Pre user update hook failed",
        });
      }
    }

    // Re-normalize after the pre-update hook: its `setUserMetadata` writes
    // arbitrary keys onto `updates` and can therefore introduce an
    // un-normalized `email` after the adapter wrapper normalized the incoming
    // payload.
    // Reassigned (rather than used only at the commit call) so the outbox
    // event, the linking branch below, and the inline post-update dispatch all
    // carry the stored value.
    updates = withNormalizedEmail(updates);

    // A pre-update hook can add a link with `setUserMetadata("linked_to", …)`,
    // so the fast path's rule is checked again here.
    if (updates.linked_to) {
      if (updates.linked_to === user_id) {
        throw new JSONHTTPException(400, {
          message: "Cannot link a user to itself",
        });
      }
      if (await isDirectoryProvisionedUserId(data, tenant_id, user_id)) {
        throw new JSONHTTPException(400, {
          message: SYNCED_USER_MUST_BE_PRIMARY,
        });
      }
    }

    const updateContext = {
      previousUser,
      updates: sanitizeUserUpdates(updates),
    };
    await runPreUserActions(ctx, tenant_id, "pre-user-update", {
      user: stripInternalUserFields(previousUser),
      previous_user: stripInternalUserFields(previousUser),
      updates: updateContext.updates,
      user_id,
      tenant: { id: tenant_id },
      request,
    });

    // Decide whether the built-in email→primary auto-link runs inside the
    // commit transaction. With "off", linking on email update only happens
    // via the `account-linking` template hook below.
    const builtInLinkingEnabled = await builtInUserLinkingEnabled(
      ctx,
      tenant_id,
      ctx.var.client_id,
    );

    // Build the post-user-update outbox event up front (with a fixed id) so it
    // can be written atomically with the update inside the transaction below
    // (issue #1086, building on the #1057 plumbing). Per the #1057 decision the
    // event describes the row this update commits — `{ ...user, ...updates }`,
    // which already reflects any `updates` mutations made by pre-update hooks —
    // not the result of in-transaction account-linking or post-update template
    // hooks (those repoint `linked_to` / run their own writes and can emit
    // their own events). `undefined` when the outbox isn't configured; the
    // inline fallback after the commit runs instead.
    const updateEvent = buildPostHookEvent(
      ctx,
      tenant_id,
      "post-user-update",
      { ...user, ...updates },
      updateContext,
    );

    // Wrap the update and potential account linking in a transaction. Nothing in
    // it reaches outside the database, so it can run again after a deadlock.
    await data.transaction(
      async (trxData) => {
        // If we get here, proceed with the update. The outbox event commits in
        // the same atomic unit as the user row (drizzle appends it to the update
        // `runAtomic` batch; kysely inserts it in the update transaction) so it
        // can never be dropped on a crash between the two writes.
        const updated = await trxData.users.update(
          tenant_id,
          user_id,
          updates,
          {
            outboxEvents: updateEvent ? [updateEvent] : undefined,
          },
        );
        if (!updated) {
          throw new JSONHTTPException(404, {
            message: "User not found",
          });
        }

        // Built-in path: when an email field changed and built-in linking is
        // enabled, run the same lookup as commitUserHook, but excluding the
        // current user (they're already in the DB).
        if (
          builtInLinkingEnabled &&
          (updates.email || updates.email_verified)
        ) {
          const updatedUser = await trxData.users.get(tenant_id, user_id);
          if (
            updatedUser &&
            !updatedUser.linked_to &&
            updatedUser.email &&
            updatedUser.email_verified
          ) {
            const normalizedEmail = normalizeEmail(updatedUser.email);
            const matchingUsers = await getAllUsersByEmail(
              trxData.users,
              tenant_id,
              normalizedEmail,
            );

            // Exclude the current user from candidates
            const otherUsers = matchingUsers.filter(
              (u) =>
                u.user_id !== user_id &&
                isSameIdentifier(u.email, normalizedEmail) &&
                isLinkableByEmail(u, normalizedEmail),
            );

            // Pick the OLDEST unlinked primary so duplicate-primary races
            // converge in a single pass — adapter list ordering can otherwise
            // return a newer duplicate first and flip the wrong direction.
            const directPrimaries = otherUsers.filter((u) => !u.linked_to);
            const primaryCandidate =
              directPrimaries.length > 0
                ? [...directPrimaries].sort(compareUsersByAge)[0]
                : undefined;

            // The account that directory sync provisions stays primary, else
            // the older one. If the user being updated pre-dates the
            // candidate, the candidate is the duplicate and gets demoted.
            // Without this comparison, the "current user is always the
            // secondary" rule could flip an existing primary into a
            // secondary of a newer duplicate.
            const linkWith = async (other: User) => {
              const choice = await choosePrimary(
                trxData,
                tenant_id,
                updatedUser,
                other,
              );
              if (!choice) return;
              await linkUserTo({
                userAdapter: trxData.users,
                tenant_id,
                userId: choice.secondary.user_id,
                primaryId: choice.primary.user_id,
              });
            };

            if (primaryCandidate) {
              await linkWith(primaryCandidate);
            } else if (otherUsers.some((u) => u.linked_to)) {
              // All other matching users are already linked — resolve each
              // chain to its root and pick the OLDEST root so multiple chains
              // for the same email converge onto one primary.
              const roots: typeof otherUsers = [];
              const seen = new Set<string>();
              for (const u of otherUsers) {
                if (!u.linked_to) continue;
                if (await isLinkBlocked(trxData.users, tenant_id, u)) continue;
                const visited = new Set<string>([u.user_id]);
                let current = await trxData.users.get(tenant_id, u.linked_to);
                while (current && current.linked_to) {
                  if (visited.has(current.user_id)) {
                    current = null;
                    break;
                  }
                  visited.add(current.user_id);
                  current = await trxData.users.get(
                    tenant_id,
                    current.linked_to,
                  );
                }
                if (
                  current &&
                  isLinkableByEmail(current, normalizedEmail) &&
                  current.user_id !== user_id &&
                  !seen.has(current.user_id)
                ) {
                  seen.add(current.user_id);
                  roots.push(current);
                }
              }
              const resolvedPrimary =
                roots.length > 0 ? roots.sort(compareUsersByAge)[0] : undefined;
              if (resolvedPrimary) await linkWith(resolvedPrimary);
            }
          }
        }
      },
      { retryLockConflicts: true },
    );

    // The update committed. Relay the post-user-update event so the outbox
    // middleware delivers it (WebhookDestination + CodeHookDestination) with
    // retries / dead-letter. The event row was already persisted atomically
    // with the update above; here we only push its id. When the outbox isn't
    // configured, fall back to inline webhook dispatch (no retries).
    if (updateEvent) {
      relayOutboxEvent(ctx, updateEvent.id);
    } else {
      dispatchPostHookInline(
        ctx,
        tenant_id,
        "post-user-update",
        { ...user, ...updates },
        updateContext,
      );
    }

    // Template hooks at `post-user-update` run after the transaction commits.
    // The `account-linking` template uses ctx-bound adapters for its own
    // lookups; running it inside the trx would risk fighting the in-progress
    // commit and would also nest data.transaction calls.
    {
      // Bundle-friendly: fetch the full tenant hooks list (one cache hit
      // via the ClientBundle) and filter in memory rather than passing a
      // `q:` param that bypasses the bundle wrapper.
      const { hooks: allHooks } = await data.hooks.list(tenant_id);
      const enabledTemplateHooks = allHooks.filter(
        (h: unknown) =>
          (h as { trigger_id?: string }).trigger_id === "post-user-update" &&
          isTemplateHook(h) &&
          (h as { enabled: boolean }).enabled === true,
      );
      if (enabledTemplateHooks.length > 0) {
        const updatedUser = await data.users.get(tenant_id, user_id);
        if (updatedUser) {
          let cursor = updatedUser;
          for (const hook of enabledTemplateHooks) {
            if (!isTemplateHook(hook)) continue;
            try {
              cursor = await handleTemplateHook(
                ctx,
                hook.template_id,
                cursor,
                hook.metadata,
              );
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              const stack = err instanceof Error ? err.stack : undefined;
              const errorName = err instanceof Error ? err.name : undefined;
              logMessage(ctx, tenant_id, {
                type: LogTypes.ACTIONS_EXECUTION_FAILED,
                description: `Post user update template hook ${hook.template_id} failed: ${message}`,
                userId: user_id,
                targetType: "user",
                targetId: user_id,
                details: {
                  template_id: hook.template_id,
                  trigger_id: "post-user-update",
                  error: message,
                  error_name: errorName,
                  error_stack: stack,
                },
              });
            }
          }
        }
      }
    }

    if (updates.email) {
      logMessage(ctx, tenant_id, {
        type: LogTypes.SUCCESS_CHANGE_EMAIL,
        description: `Email updated from ${user.email ?? "(none)"} to ${updates.email}`,
        userId: user_id,
        targetType: "user",
        targetId: user_id,
      });
    }

    // Post-update JS hook runs after the commit (and any post-user-update
    // template hooks) so consumers observe the persisted record — e.g. to
    // force-sync a downstream cache that pulls from the updated user rather
    // than being handed the new values. Failures are logged, never thrown:
    // the update is already committed.
    if (ctx.env.hooks?.onExecutePostUserUpdate) {
      try {
        const updatedUser = await data.users.get(tenant_id, user_id);
        await ctx.env.hooks.onExecutePostUserUpdate(
          {
            ctx,
            tenant: { id: tenant_id },
            user_id,
            user: updatedUser
              ? stripInternalUserFields(updatedUser)
              : undefined,
            updates,
            request,
          },
          {
            token: createTokenAPI(ctx, tenant_id),
          },
        );
      } catch (err) {
        logMessage(ctx, tenant_id, {
          type: LogTypes.ACTIONS_EXECUTION_FAILED,
          description: `Post user update hook failed: ${err instanceof Error ? err.message : "Unknown error"}`,
          userId: user_id,
          targetType: "user",
          targetId: user_id,
        });
      }
    }

    return true;
  };
}
