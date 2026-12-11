import { Context } from "hono";
import { DataAdapters, LogTypes, User } from "@authhero/adapter-interfaces";
import { HTTPException } from "hono/http-exception";
import { Bindings, Variables } from "../types";
import { getEnrichedClient } from "../helpers/client";
import { logMessage } from "../helpers/logging";
import { JSONHTTPException } from "../errors/json-http-exception";
import { HookRequest } from "../types/Hooks";
import {
  buildPostHookEvent,
  relayOutboxEvent,
  dispatchPostHookInline,
} from "../helpers/hook-events";
import { commitUserHook } from "./link-users";
import {
  isCodeHook,
  isFailClosedHook,
  handleCodeHook,
  persistActionExecution,
  persistThenThrow,
  thrownOutcome,
  unavailableOutcome,
  HandleCodeHookOutcome,
} from "./codehooks";
import { isTemplateHook, handleTemplateHook } from "./templatehooks";
import { createTokenAPI } from "./helpers/token-api";
import {
  createActionUsersApi,
  createExternalConnectionLookup,
} from "./helpers/action-users";
import { preUserSignupHook } from "./validate-signup";
import { builtInUserLinkingEnabled } from "../helpers/user-linking";
import {
  SYNCED_USER_MUST_BE_PRIMARY,
  isDirectoryProvisioned,
} from "../helpers/directory-sync/provisioned-user";
import { withNormalizedEmail } from "../utils/email";
import { SignupValidationError } from "../errors/signup-validation-error";
import { getExecutorData } from "../helpers/request-data";
import { stripSessionTransferToken } from "../utils/session-transfer-token";

function setMetadata(
  user: User,
  field: "user_metadata" | "app_metadata",
  key: string,
  value: unknown,
) {
  const current = user[field];
  const metadata =
    current && typeof current === "object" && !Array.isArray(current)
      ? current
      : {};
  user[field] = { ...metadata, [key]: value };
}

/**
 * Decorator applied by `addDataHooks` to `users.create`. Runs the full
 * pre-commit/commit/publish pipeline for a user creation:
 *
 *  1. Pre-registration blocking hooks (outside any transaction so webhook
 *     latency and user-authored code don't hold a DB connection).
 *  2. `commitUserHook` — the internal transactional step that atomically
 *     writes the user row (via `rawCreate`), the post-registration outbox
 *     event (via `rawCreate`'s `outboxEvents` option, so business row and
 *     event commit together — issue #1057), and, when the built-in
 *     email-based linking path is enabled, resolves `linked_to` from the
 *     existing primary inside the same transaction.
 *  3. Post-registration hooks — the already-persisted event id is relayed
 *     (`relayOutboxEvent`) for retryable / idempotent webhook dispatch, or
 *     `dispatchPostHookInline` runs when the outbox isn't configured; code
 *     hooks currently still run inline with ctx.
 */
export function createUserHooks(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  data: DataAdapters,
) {
  return async (tenant_id: string, user: User) => {
    // `ctx.var.client_id` is set by auth flows after validating the client,
    // and by the authentication middleware from a bearer token's `azp` claim
    // (flagged with `client_id_from_token`). A token-derived client_id means a
    // management/bearer call, which skips signup validation (matching Auth0)
    // whether or not that client exists in the target tenant (#1123).
    if (ctx.var.client_id && ctx.var.client_id_from_token !== true) {
      const client = await getEnrichedClient(
        ctx.env,
        ctx.var.client_id,
        ctx.var.tenant_id,
      );

      // Call preUserSignupHook BEFORE any user creation logic
      // This ensures ALL signup methods (email, code, social) are checked
      // Only validate email-based signups (skip SMS/phone-based signups)
      if (user.email) {
        await preUserSignupHook(ctx, client, data, user.email, user.connection);
      }
    }

    const request: HookRequest = {
      method: ctx.req.method,
      ip: ctx.req.query("x-real-ip") || "",
      user_agent: ctx.req.query("user-agent"),
      url:
        ctx.var.loginSession?.authorization_url ||
        stripSessionTransferToken(ctx.req.url),
      body: ctx.var.signup_body,
    };

    // Fetch the full tenant hooks list (bundle-covered) and filter in memory
    // rather than passing a `q:` param that bypasses the bundle wrapper.
    const { hooks: allHooks } = await data.hooks.list(tenant_id);
    const preRegCodeHooks = allHooks
      .filter((h) => h.trigger_id === "pre-user-registration" && h.enabled)
      .filter(isCodeHook);
    const setUserMetadata = (key: string, value: unknown) => {
      setMetadata(user, "user_metadata", key, value);
    };
    const setAppMetadata = (key: string, value: unknown) => {
      setMetadata(user, "app_metadata", key, value);
    };
    // `linked_to` as the caller passed it (e.g. a Management API create), and
    // the last target a hook asked for. A hook's target is only checked once
    // every hook has run, so an action can `users.ensure` its primary and link
    // to it in the same execution.
    const callerLinkedTo = user.linked_to;
    let hookLinkedTo: string | undefined;
    const setLinkedTo = (primaryUserId: string) => {
      hookLinkedTo = primaryUserId;
      user.linked_to = primaryUserId;
    };

    if (ctx.env.hooks?.onExecutePreUserRegistration) {
      try {
        await ctx.env.hooks.onExecutePreUserRegistration(
          {
            ctx,
            user,
            request,
            tenant: { id: tenant_id },
          },
          {
            user: {
              setUserMetadata,
              setAppMetadata,
              setLinkedTo,
            },
            access: {
              deny: (code: string, reason?: string) => {
                throw new JSONHTTPException(400, {
                  message: reason
                    ? `Registration denied: ${code} - ${reason}`
                    : `Registration denied: ${code}`,
                });
              },
            },
            validation: {
              error: (code: string, message: string) => {
                throw new SignupValidationError(code, message);
              },
            },
            token: createTokenAPI(ctx, tenant_id),
          },
        );
      } catch (err) {
        if (err instanceof HTTPException) {
          throw err;
        }
        const message = err instanceof Error ? err.message : String(err);
        const stack = err instanceof Error ? err.stack : undefined;
        const errorName = err instanceof Error ? err.name : undefined;
        logMessage(ctx, tenant_id, {
          type: LogTypes.FAILED_SIGNUP,
          description: `Pre user registration hook failed for ${user.email || user.phone_number || user.user_id}: ${message}`,
          userId: user.user_id,
          connection: user.connection,
          details: {
            error: message,
            error_name: errorName,
            error_stack: stack,
            user_email: user.email,
            user_phone_number: user.phone_number,
            user_provider: user.provider,
            user_connection: user.connection,
          },
        });
      }
    }

    // Execute pre-user-registration code hooks.
    {
      const outcomes: HandleCodeHookOutcome[] = [];
      const actionUsers = createActionUsersApi({
        ctx,
        data,
        tenantId: tenant_id,
        triggerId: "pre-user-registration",
        externalConnections: createExternalConnectionLookup(
          data,
          tenant_id,
          Object.keys(ctx.env.STRATEGIES ?? {}),
        ),
      });
      const persist = () =>
        persistActionExecution(
          data,
          tenant_id,
          "pre-user-registration",
          outcomes,
          { logCapture: ctx.env.actionExecutionLogs },
        );
      const deny = (code: string, reason?: string): never => {
        throw new JSONHTTPException(400, {
          message: reason
            ? `Registration denied: ${code} - ${reason}`
            : `Registration denied: ${code}`,
        });
      };
      for (const hook of preRegCodeHooks) {
        const failClosed = isFailClosedHook(hook);
        let outcome: HandleCodeHookOutcome | null;
        try {
          outcome = await handleCodeHook(
            ctx,
            data,
            hook,
            { ctx, user, request },
            "pre-user-registration",
            {
              user: {
                setUserMetadata,
                setAppMetadata,
                setLinkedTo,
              },
              users: actionUsers.api.users,
              access: { deny },
              validation: {
                error: (code: string, message: string) => {
                  throw new SignupValidationError(code, message);
                },
              },
            },
          );
          if (!outcome && failClosed) {
            outcome = unavailableOutcome(hook.code_id);
          }
        } catch (err) {
          if (err instanceof HTTPException) {
            // Blocking API calls are recorded before re-throwing so the
            // canceled execution is persisted and discoverable.
            const denial = thrownOutcome(hook.code_id, err, true);
            if (err instanceof SignupValidationError && denial.result.error) {
              denial.result.error.id = err.code;
            }
            outcomes.push(denial);
            await persistThenThrow(ctx, persist, err);
          }
          outcome = thrownOutcome(hook.code_id, err);
        }
        if (!outcome) continue;
        outcomes.push(outcome);

        // `metadata.fail_closed` (issue #1816): an action that timed out,
        // failed or threw refuses the registration instead of letting it on.
        if (outcome.failure && failClosed) {
          outcome.denied = true;
          try {
            deny("access_denied", outcome.failure);
          } catch (err) {
            await persistThenThrow(ctx, persist, err);
          }
        }
      }
      const executionId = await persist();
      if (executionId) {
        ctx.set("action_execution_id", executionId);
      }
    }

    // A hook linked the new user to a primary that doesn't exist. Register the
    // user unlinked (or with the caller's own `linked_to`) instead of failing
    // the registration in `commitUserHook` (issue #1802). The hook asked for a
    // specific primary, so built-in email linking must not pick another one.
    let hookLinkFellBack = false;
    if (hookLinkedTo !== undefined && user.linked_to === hookLinkedTo) {
      const primary = await data.users.get(tenant_id, hookLinkedTo);
      if (!primary) {
        logMessage(ctx, tenant_id, {
          type: LogTypes.FAILED_HOOK,
          description: `pre-user-registration hook tried to link ${user.user_id} to non-existent user ${hookLinkedTo}`,
          userId: user.user_id,
          details: {
            trigger_id: "pre-user-registration",
            reason: "primary_not_found",
            primary_user_id: hookLinkedTo,
          },
        });
        hookLinkFellBack = true;
        if (callerLinkedTo) {
          user.linked_to = callerLinkedTo;
        } else {
          delete user.linked_to;
        }
      }
    }

    // Re-normalize after the pre-registration hooks as a safeguard so the
    // stored email stays normalized whatever the hooks did to `user`.
    // Reassigned (rather than used only at the commit call) so the outbox event, the post-registration
    // hook payload, and the log lines below all carry the stored value.
    user = withNormalizedEmail(user);

    // Decide whether the built-in email→primary auto-link runs inside the
    // commit transaction. Per-client `user_linking_mode` overrides the
    // service-level `userLinkingMode`. With "off", linking only happens via
    // the `account-linking` template hook below.
    const synced = await isDirectoryProvisioned(data, tenant_id, user);
    if (synced && user.linked_to) {
      logMessage(ctx, tenant_id, {
        type: LogTypes.FAILED_HOOK,
        description: `${SYNCED_USER_MUST_BE_PRIMARY}: ${user.user_id} was not linked to ${user.linked_to}`,
        userId: user.user_id,
        details: {
          trigger_id: "pre-user-registration",
          reason: "directory_synced",
          primary_user_id: user.linked_to,
        },
      });
      delete user.linked_to;
    }
    const resolveEmailLinkedPrimary =
      !hookLinkFellBack &&
      !synced &&
      (await builtInUserLinkingEnabled(ctx, tenant_id, ctx.var.client_id));

    // Build the post-user-registration outbox event up front (with a fixed id)
    // so it can be written atomically with the user row inside commitUserHook.
    // Per the decision on #1057 the event describes the committed user, not the
    // post-template-hook result (account-linking etc. can emit their own
    // events). `undefined` when the outbox isn't configured — the inline
    // fallback below runs instead.
    const registrationEvent = buildPostHookEvent(
      ctx,
      tenant_id,
      "post-user-registration",
      user,
    );

    const linkResult = await commitUserHook(data)(tenant_id, user, {
      resolveEmailLinkedPrimary,
      outboxEvents: registrationEvent ? [registrationEvent] : undefined,
    });

    // Race-loser: another concurrent create committed the row first.
    // Throw 409 so management-API clients see a duplicate error; auth flows
    // that want to recover (social callback) catch this in
    // getOrCreateUserByProvider and read back the winner's user.
    // Throwing here also skips post-registration hooks, preventing duplicate
    // outbox events for a single real registration.
    if (!linkResult.created) {
      throw new JSONHTTPException(409, { message: "User already exists" });
    }

    let result = linkResult.user;

    // Post-registration hooks run after the commit transaction inside
    // commitUserHook has closed. They must not be invoked while holding a
    // transaction — webhook calls and user-authored action code can block
    // for seconds.
    const runPostHooks = async () => {
      if (ctx.env.hooks?.onExecutePostUserRegistration) {
        try {
          await ctx.env.hooks.onExecutePostUserRegistration(
            {
              ctx,
              user,
              request,
              tenant: { id: tenant_id },
            },
            {
              user: {},
              token: createTokenAPI(ctx, tenant_id),
            },
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          const errorName = err instanceof Error ? err.name : undefined;
          logMessage(ctx, tenant_id, {
            type: LogTypes.FAILED_SIGNUP,
            description: `Post user registration hook failed for ${result.email || result.phone_number || result.user_id}: ${message}`,
            userId: result.user_id,
            connection: result.connection,
            details: {
              error: message,
              error_name: errorName,
              error_stack: stack,
              user_email: result.email,
              user_phone_number: result.phone_number,
              user_provider: result.provider,
              user_connection: result.connection,
            },
          });
        }
      }

      // Execute post-user-registration template hooks.
      //
      // Post-registration *code* hooks are no longer run inline: they are
      // delivered by `CodeHookDestination` from the outbox event enqueued
      // below, so they get retries + dead-letter instead of best-effort
      // inline execution. See `enqueuePostHookEvent`.
      //
      // Bundle-friendly: fetch the full tenant hooks list and filter in JS
      // instead of passing a `q:` param.
      {
        const { hooks: allHooks } =
          await getExecutorData(ctx).hooks.list(tenant_id);

        // Template hooks (e.g. `account-linking`) mutate `result` before the
        // post-registration event is enqueued, so code hooks (delivered async
        // from that event) observe the linked/primary user. Failures are
        // logged but do not abort signup — the post-registration phase is
        // best-effort for template hooks.
        const postRegTemplateHooks = allHooks.filter(
          (h: any) =>
            h.trigger_id === "post-user-registration" &&
            h.enabled &&
            isTemplateHook(h),
        );
        for (const hook of postRegTemplateHooks) {
          if (!isTemplateHook(hook)) continue;
          try {
            result = await handleTemplateHook(
              ctx,
              hook.template_id,
              result,
              hook.metadata,
            );
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            const stack = err instanceof Error ? err.stack : undefined;
            const errorName = err instanceof Error ? err.name : undefined;
            logMessage(ctx, tenant_id, {
              type: LogTypes.FAILED_SIGNUP,
              description: `Post user registration template hook ${hook.template_id} failed for ${result.email || result.phone_number || result.user_id}: ${message}`,
              userId: result.user_id,
              connection: result.connection,
              details: {
                template_id: hook.template_id,
                trigger_id: "post-user-registration",
                error: message,
                error_name: errorName,
                error_stack: stack,
                user_email: result.email,
              },
            });
          }
        }
      }

      // Hand post-user-registration webhook delivery to the outbox so it is
      // retried with backoff instead of firing inline. Idempotent delivery is
      // enforced via `Idempotency-Key: {event.id}` headers in WebhookDestination.
      // The event row was already persisted atomically with the user inside
      // commitUserHook; here we only relay its id so the middleware delivers it.
      // When the outbox isn't configured, fall back to inline dispatch.
      if (registrationEvent) {
        relayOutboxEvent(ctx, registrationEvent.id);
      } else {
        dispatchPostHookInline(
          ctx,
          tenant_id,
          "post-user-registration",
          result,
        );
      }
    };

    await runPostHooks();

    return result;
  };
}
