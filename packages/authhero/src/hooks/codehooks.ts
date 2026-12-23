import { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import {
  Action,
  ActionExecutionLogEntry,
  ActionExecutionLogs,
  ActionExecutionResult,
  ActionExecutionStatus,
  CodeExecutionLog,
  CodeExecutionResult,
  CodeExecutor,
  DataAdapters,
  Hook,
  escapeLuceneValue,
} from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../types";
import type { ActionExecutionLogCapture } from "../types/AuthHeroConfig";
import { HookEvent, OnExecuteCredentialsExchangeAPI } from "../types/Hooks";
import { EnrichedClient } from "../helpers/client";
import { getExecutorData } from "../helpers/request-data";
import { runsHidden } from "../helpers/platform-rows";

/**
 * Auth0 uses `post-login` for what we internally call `post-user-login`.
 * Normalize when writing execution records so the public API matches Auth0.
 */
export function toAuth0TriggerId(internal: string): string {
  if (internal === "post-user-login") return "post-login";
  return internal;
}

/**
 * The subset of `DataAdapters` needed to resolve and run a code hook and to
 * persist its execution record. Narrowed so `CodeHookDestination` and the cron
 * `createDefaultDestinations` helper can construct it without depending on the
 * full adapter surface.
 */
export type CodeHookData = Pick<
  DataAdapters,
  "hooks" | "actions" | "hookCode" | "actionExecutions" | "multiTenancyConfig"
>;

// Type guard for code hooks
type CodeHook = Extract<Hook, { code_id: string }>;

export function isCodeHook(hook: Hook): hook is CodeHook {
  return "code_id" in hook;
}

/**
 * Loosened event shape accepted by `buildSerializableEvent` / `executeCodeHook`.
 *
 * The inline hook call sites pass a full `HookEvent`. The `CodeHookDestination`
 * (which runs from the outbox relay, after the request has closed) has no live
 * `ctx` and reconstructs the event from the persisted audit event, so `user`
 * and `request` arrive as already-serialized `unknown` values. Both are
 * assignable to this type.
 */
export type CodeHookEventInput = {
  ctx?: unknown;
  client?: Pick<
    EnrichedClient,
    "client_id" | "name" | "client_metadata"
  > | null;
} & Record<string, unknown>;

/**
 * Build a serializable event object from a HookEvent.
 * Strips the `ctx` property (Hono context) which cannot be serialized,
 * and returns a plain JSON-compatible object.
 */
export function buildSerializableEvent(
  event: CodeHookEventInput,
  secrets?: Record<string, string>,
): Record<string, unknown> {
  const { ctx, client, ...rest } = event;

  return {
    ...rest,
    client: client
      ? {
          client_id: client.client_id,
          name: client.name,
          metadata: client.client_metadata,
        }
      : undefined,
    secrets: secrets || {},
  };
}

/**
 * The namespaced API surface exposed to code hooks. User code records calls of
 * the form `<namespace>.<method>(...)` (e.g. `accessToken.setCustomClaim`,
 * `access.deny`), which {@link replayApiCalls} replays against the real
 * namespace objects. Each top-level key is a namespace whose members are the
 * callable methods for that namespace — so the shape is nested (namespace →
 * method → function) rather than a flat `any` surface. Concrete per-trigger API
 * types (`OnExecute*API`) structurally satisfy this.
 *
 * The method args stay permissive (`any[]`): this surface is a dynamic
 * dispatcher — {@link replayApiCalls} looks methods up by string and applies
 * the recorded `unknown[]` args, while call sites register concretely-typed
 * methods (`(key: string, value: unknown) => void`, …). A stricter `unknown[]`
 * args tuple would reject those concrete registrations (parameter
 * contravariance). The return type is still narrowed to `unknown`.
 */
export type CodeHookApiMethod = (...args: any[]) => unknown;
export type CodeHookApiNamespace = Record<string, CodeHookApiMethod>;
export type CodeHookApi = Record<string, CodeHookApiNamespace>;

/**
 * Replay recorded API calls from code hook execution against real API objects.
 * Handles calls like "accessToken.setCustomClaim" by navigating the api object.
 *
 * Awaits each replayed call. Most registered methods are synchronous (they
 * mutate a token or throw), but some do async work — notably
 * `user.setLinkedTo` at `post-user-login`, which paginates and writes user rows
 * to perform the link. Since replay runs *after* the isolate returns, the login
 * response is built from whatever this resolves to; awaiting guarantees such
 * work completes before the caller proceeds. Synchronous methods return
 * non-thenables, so awaiting them is a no-op.
 */
export async function replayApiCalls(
  apiCalls: Array<{ method: string; args: unknown[] }>,
  api: CodeHookApi,
): Promise<void> {
  for (const call of apiCalls) {
    const parts = call.method.split(".");
    if (parts.length !== 2) continue;

    const namespace = parts[0]!;
    const method = parts[1]!;
    if (api[namespace] && typeof api[namespace][method] === "function") {
      await api[namespace][method](...call.args);
    }
  }
}

type ResolvedCode = {
  code: string;
  name: string;
  secrets?: Record<string, string>;
  /** The action as stored; null for hook code. */
  action: Action | null;
};

type HookToRun = { code_id: string; hook_id?: string; scope?: string | null };

function secretsToMap(
  secrets: Array<{ name: string; value?: string }> | undefined,
): Record<string, string> {
  if (!secrets) return {};
  return secrets.reduce<Record<string, string>>((acc, secret) => {
    if (secret.value !== undefined) acc[secret.name] = secret.value;
    return acc;
  }, {});
}

/**
 * Loads the code a hook runs. The tenant's own hooks only ever see the tenant's
 * own code. A hook the tenant inherits at read time points at an action (or
 * hook code) of the control plane, so its code and secrets come from there.
 *
 * Which of the two applies is decided by `resolveInheritedHook` from the stored
 * rows. A `code_id` that is missing in the tenant is never enough: a tenant can
 * create a hook with the id of a control plane action.
 */
async function loadCodeForHook(
  data: Pick<DataAdapters, "actions" | "hookCode" | "multiTenancyConfig">,
  tenant_id: string,
  hook: HookToRun,
  trigger_id: string,
): Promise<{ code: ResolvedCode | null; hidden: boolean }> {
  const resolveInheritedHook = data.multiTenancyConfig?.resolveInheritedHook;
  const withHidden = (code: ResolvedCode | null, inherited: boolean) => ({
    code,
    hidden: runsHidden(hook, code?.action ?? null, inherited),
  });

  if (!hook.hook_id || !resolveInheritedHook) {
    return withHidden(
      await loadTenantCode(data, tenant_id, hook.code_id),
      false,
    );
  }

  // In parallel, so the tenant's own hooks don't wait for the extra lookup.
  const [own, source] = await Promise.all([
    loadTenantCode(data, tenant_id, hook.code_id),
    resolveInheritedHook({
      tenant_id,
      hook_id: hook.hook_id,
      code_id: hook.code_id,
      trigger_id,
    }),
  ]);
  return source
    ? withHidden(
        await loadTenantCode(data, source.tenantId, hook.code_id),
        true,
      )
    : withHidden(own, false);
}

async function loadTenantCode(
  data: Pick<DataAdapters, "actions" | "hookCode" | "multiTenancyConfig">,
  tenant_id: string,
  code_id: string,
): Promise<ResolvedCode | null> {
  const action = await data.actions.get(tenant_id, code_id);
  if (action) {
    // Inherited stub: read `code` from the control-plane system action that
    // matches by name. Local secrets win; upstream secrets fill in any names
    // the tenant hasn't overridden. If the upstream lookup fails, the local
    // `code` (which may be a stale snapshot or empty) is used as-is.
    //
    // The control-plane tenant is resolved per-tenant when a resolver is
    // configured, so tenants that opted out of inheritance don't pull in
    // upstream code.
    let inheritFromTenantId = data.multiTenancyConfig?.controlPlaneTenantId;
    if (action.inherit && data.multiTenancyConfig?.resolveControlPlane) {
      const resolved = await data.multiTenancyConfig.resolveControlPlane({
        tenant_id,
      });
      inheritFromTenantId = resolved?.tenantId;
    }
    if (
      action.inherit &&
      inheritFromTenantId &&
      inheritFromTenantId !== tenant_id
    ) {
      // Quote-and-escape the name so punctuation (colons, parens, etc.)
      // survives as a single Lucene literal. We still exact-match the result
      // client-side as a defensive backstop.
      const { actions: matches } = await data.actions.list(
        inheritFromTenantId,
        { q: `name:${escapeLuceneValue(action.name)}`, per_page: 5 },
      );
      const upstream = matches.find(
        (a) => a.name === action.name && a.is_system,
      );
      if (upstream) {
        return {
          code: upstream.code,
          name: action.name,
          secrets: {
            ...secretsToMap(upstream.secrets),
            ...secretsToMap(action.secrets),
          },
          action,
        };
      }
    }
    return {
      code: action.code,
      name: action.name,
      secrets: secretsToMap(action.secrets),
      action,
    };
  }

  const hookCode = await data.hookCode.get(tenant_id, code_id);
  if (hookCode) {
    // Legacy hookCode entries have no display name — fall back to the id.
    return {
      code: hookCode.code,
      name: code_id,
      secrets: hookCode.secrets,
      action: null,
    };
  }

  return null;
}

/**
 * Why an action produced no usable result: it ran past the host's timeout, or
 * it failed (threw, returned `success: false`, its code is missing, or no code
 * executor is configured). Used by the fail-closed option (issue #1816).
 */
export type CodeHookFailure = "action_timeout" | "action_failed";

export type HandleCodeHookOutcome = {
  result: ActionExecutionResult;
  logs: CodeExecutionLog[];
  /** True if the executor recorded an API call that cancels the flow. */
  denied: boolean;
  /** Set when the action did not run to completion. */
  failure?: CodeHookFailure;
};

/**
 * Hook `metadata` key: `true` makes a failing action deny the request instead
 * of letting it continue. Shared with `pre-screen`, which reads the same key.
 */
export const HOOK_FAIL_CLOSED_METADATA_KEY = "fail_closed";

/**
 * True when the hook binding opted into failing closed: a timeout, a failed
 * execution or a non-HTTP throw denies the request (issue #1816). Off by
 * default, so an action that breaks lets the request through as before.
 */
export function isFailClosedHook(hook: {
  metadata?: Record<string, unknown>;
}): boolean {
  const value = hook.metadata?.[HOOK_FAIL_CLOSED_METADATA_KEY];
  return value === true || value === "true";
}

/**
 * Errors thrown while running an action the tenant may not see. The caller
 * builds the record from the error, so the mark travels on it.
 */
const errorsOfHiddenActions = new WeakSet<object>();

function asHiddenError(err: unknown): object {
  const error = typeof err === "object" && err ? err : new Error(String(err));
  errorsOfHiddenActions.add(error);
  return error;
}

/**
 * The outcome to record for an action that threw outside the executor (for
 * example a replayed API call throwing a plain `Error`).
 */
export function thrownOutcome(
  actionName: string,
  err: unknown,
  denied = false,
): HandleCodeHookOutcome {
  const now = new Date().toISOString();
  return {
    result: {
      action_name: actionName,
      error: {
        id: denied ? "access_denied" : "execution_threw",
        msg: err instanceof Error ? err.message : String(err),
      },
      started_at: now,
      ended_at: now,
      ...(typeof err === "object" && err && errorsOfHiddenActions.has(err)
        ? { hidden: true }
        : {}),
    },
    logs: [],
    denied,
    ...(denied ? {} : { failure: "action_failed" as const }),
  };
}

/**
 * The outcome to record when no code executor (or no tenant) was available to
 * run a bound action. Only recorded for fail-closed bindings: a fail-open
 * binding keeps skipping silently, as before.
 */
export function unavailableOutcome(actionName: string): HandleCodeHookOutcome {
  const now = new Date().toISOString();
  return {
    result: {
      action_name: actionName,
      error: { id: "execution_failed", msg: "No code executor configured" },
      started_at: now,
      ended_at: now,
    },
    logs: [],
    denied: false,
    failure: "action_failed",
  };
}

/**
 * Core code-hook execution, decoupled from the Hono request `ctx`.
 *
 * Given an explicit executor, data adapter, and tenant, fetches the code,
 * runs it, and replays the recorded API calls against `api`. Shared by the
 * inline `handleCodeHook` wrapper (request-time) and by `CodeHookDestination`
 * (outbox relay, after the request has closed).
 *
 * Always returns an outcome — including a `code_not_found` / `execution_failed`
 * outcome — so the caller can persist an `action_executions` record. It only
 * throws for blocking API calls such as `api.access.deny` and
 * `api.validation.error`, which surface as thrown `HTTPException`s from the
 * replayed API call; callers that must abort the flow catch them.
 *
 * `idempotencyKey`, when set, is exposed to user code as `event.idempotency_key`.
 * The outbox is at-least-once, so a retried hook event re-runs the code; authors
 * performing non-idempotent side effects can dedupe on this key.
 */
export async function executeCodeHook(params: {
  codeExecutor: CodeExecutor;
  data: CodeHookData;
  tenantId: string;
  hook: HookToRun;
  event: CodeHookEventInput;
  triggerId: string;
  api: CodeHookApi;
  idempotencyKey?: string;
}): Promise<HandleCodeHookOutcome> {
  const { codeExecutor, data, tenantId, hook, event, triggerId, api } = params;

  const { code: codeRecord, hidden } = await loadCodeForHook(
    data,
    tenantId,
    hook,
    triggerId,
  );
  const started_at = new Date().toISOString();

  if (!codeRecord) {
    return {
      result: {
        action_name: hook.code_id,
        action_id: hook.code_id,
        hidden,
        error: {
          id: "code_not_found",
          msg: `code_id ${hook.code_id} not found`,
        },
        started_at,
        ended_at: new Date().toISOString(),
      },
      logs: [],
      denied: false,
      failure: "action_failed",
    };
  }

  const serializableEvent = buildSerializableEvent(event, codeRecord.secrets);
  if (params.idempotencyKey) {
    serializableEvent.idempotency_key = params.idempotencyKey;
  }

  const timeoutMs = 5000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let execResult: CodeExecutionResult;
  const timeoutResult = (): CodeExecutionResult => ({
    success: false,
    error: `Action execution timed out after ${timeoutMs}ms`,
    durationMs: timeoutMs,
    apiCalls: [],
  });
  const startedMs = Date.now();
  try {
    // Not every executor enforces timeoutMs, and none can cancel a request.
    // Bound the host's wait and discard late results, including their API calls.
    execResult = await Promise.race([
      codeExecutor.execute({
        code: codeRecord.code,
        hookCodeId: hook.code_id,
        triggerId,
        event: serializableEvent,
        timeoutMs,
      }),
      new Promise<CodeExecutionResult>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve(timeoutResult());
        }, timeoutMs);
      }),
    ]);
  } catch (err) {
    throw hidden ? asHiddenError(err) : err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  // The executor's own timer has the same length and can fire first.
  if (execResult.timedOut) timedOut = true;
  // Code that keeps the CPU busy can block this timer too, and its result then
  // arrives first. It is as late as any other.
  if (!timedOut && Date.now() - startedMs > timeoutMs) {
    timedOut = true;
    // A failure keeps its own message, which can name the limit it reached.
    if (execResult.success) {
      execResult = { ...timeoutResult(), logs: execResult.logs };
    }
  }

  const ended_at = new Date().toISOString();

  if (!execResult.success) {
    return {
      result: {
        action_name: codeRecord.name,
        action_id: hook.code_id,
        hidden,
        error: {
          id: "execution_failed",
          msg: execResult.error || "Unknown error",
        },
        started_at,
        ended_at,
      },
      logs: execResult.logs ?? [],
      denied: false,
      failure: timedOut ? "action_timeout" : "action_failed",
    };
  }

  // Replay the recorded API calls against the real api objects. This is where
  // blocking calls such as api.access.deny and api.validation.error fire
  // (throw), where setCustomClaim mutates the real token, and where
  // user.setLinkedTo performs (and awaits) the link.
  try {
    await replayApiCalls(execResult.apiCalls, api);
  } catch (err) {
    throw hidden ? asHiddenError(err) : err;
  }

  const denied = execResult.apiCalls.some((c) => c.method === "access.deny");

  return {
    result: {
      action_name: codeRecord.name,
      action_id: hook.code_id,
      hidden,
      error: null,
      started_at,
      ended_at,
    },
    logs: execResult.logs ?? [],
    denied,
  };
}

/**
 * Execute a code hook by fetching the code from the database, running it
 * through the code executor, and replaying API calls against the real api
 * object.
 *
 * Thin request-time wrapper over `executeCodeHook` that resolves the executor
 * and tenant from `ctx`. Returns `null` when the code executor is unavailable
 * or the tenant can't be resolved — the caller decides whether to surface that.
 */
export async function handleCodeHook(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  data: DataAdapters,
  hook: HookToRun & { hook_id: string },
  event: HookEvent,
  triggerId: string,
  api: CodeHookApi,
): Promise<HandleCodeHookOutcome | null> {
  const codeExecutor = ctx.env.codeExecutor;
  if (!codeExecutor) {
    return null;
  }

  const tenant_id = ctx.var.tenant_id || ctx.req.header("tenant-id");
  if (!tenant_id) {
    return null;
  }

  return executeCodeHook({
    codeExecutor,
    data,
    tenantId: tenant_id,
    hook,
    event,
    triggerId,
    api,
  });
}

/**
 * Budget, in characters, for the console output persisted with a single
 * execution record. The number comes from Auth0 ("A maximum of 256 characters
 * may be persistently stored for `console.log()` outputs for each Action"),
 * but the unit deliberately does not: Auth0 charges the budget per Action,
 * AuthHero charges it once for the whole execution, so an execution with
 * several bound actions is stricter here than on Auth0.
 *
 * That is the point. Each executor already caps its own capture (50 entries
 * x 500 chars), so the per-action axis is bounded; what was not bounded is the
 * number of actions bound to one trigger multiplying that ceiling. And
 * `action_executions.logs` is written on every token exchange — including
 * refresh grants — so the aggregate is what needs a ceiling.
 *
 * It is a budget, not a per-line trim: it is spent across lines in order.
 */
export const MAX_PERSISTED_LOG_CHARS = 256;

/**
 * Trim aggregated per-action console output down to
 * `MAX_PERSISTED_LOG_CHARS` characters, in order, and append an explicit
 * marker so a reader can tell the record is truncated rather than complete.
 *
 * A line that straddles the budget is cut at the boundary and kept; the lines
 * after it are dropped. The marker is appended to the last entry that retained
 * output and is not itself charged against the budget.
 */
export function capActionExecutionLogs(
  logs: ActionExecutionLogs,
  budget: number = MAX_PERSISTED_LOG_CHARS,
): ActionExecutionLogs {
  const total = logs.reduce(
    (sum, entry) =>
      sum + entry.lines.reduce((n, line) => n + line.message.length, 0),
    0,
  );
  if (total <= budget) {
    return logs;
  }

  let remaining = budget;
  let droppedLines = 0;
  const capped: ActionExecutionLogs = [];

  for (const entry of logs) {
    const lines: ActionExecutionLogEntry[] = [];
    for (const line of entry.lines) {
      if (remaining <= 0) {
        droppedLines += 1;
        continue;
      }
      if (line.message.length <= remaining) {
        lines.push(line);
        remaining -= line.message.length;
      } else {
        lines.push({ ...line, message: line.message.slice(0, remaining) });
        remaining = 0;
        droppedLines += 1;
      }
    }
    if (lines.length > 0) {
      capped.push({ ...entry, lines });
    }
  }

  const last = capped[capped.length - 1];
  if (last) {
    last.lines.push({
      level: "warn",
      message:
        `[authhero] console output truncated at ${budget} characters ` +
        `(${total} captured, ${droppedLines} line(s) truncated or dropped)`,
    });
  }

  return capped;
}

/**
 * Select the outcomes whose console output may be persisted under the
 * configured `actionExecutionLogs` mode. `"errors"` keeps only outcomes that
 * errored or denied access. Any value other than the documented modes (a
 * JS caller passing `"OFF"`, say) fails closed and persists nothing.
 */
export function selectPersistedLogOutcomes(
  outcomes: HandleCodeHookOutcome[],
  logCapture: ActionExecutionLogCapture = "full",
): HandleCodeHookOutcome[] {
  if (logCapture === "full") return outcomes;
  if (logCapture === "errors") {
    return outcomes.filter((o) => o.denied || !!o.result.error);
  }
  return [];
}

/**
 * Aggregate per-action outcomes into an Auth0-shape execution record and
 * persist it via the adapter. Returns the generated execution_id (uuid)
 * so the caller can embed it in the surrounding tenant log.
 *
 * `options.logCapture` (from `init({ actionExecutionLogs })`) decides which
 * console output reaches `logs`; the rest of the record is always written.
 */
export async function persistActionExecution(
  data: Pick<DataAdapters, "actionExecutions">,
  tenant_id: string,
  triggerId: string,
  outcomes: HandleCodeHookOutcome[],
  options: { logCapture?: ActionExecutionLogCapture } = {},
): Promise<string | null> {
  if (outcomes.length === 0) return null;

  const id = crypto.randomUUID();
  const status: ActionExecutionStatus = outcomes.some((o) => o.denied)
    ? "canceled"
    : outcomes.some((o) => o.result.error)
      ? "partial"
      : "final";

  const logs = capActionExecutionLogs(
    selectPersistedLogOutcomes(outcomes, options.logCapture)
      .filter((o) => o.logs.length > 0)
      .map((o) => ({
        action_name: o.result.action_name,
        lines: o.logs,
        ...(o.result.hidden === undefined ? {} : { hidden: o.result.hidden }),
      })),
  );

  await data.actionExecutions.create(tenant_id, {
    id,
    trigger_id: toAuth0TriggerId(triggerId),
    status,
    results: outcomes.map((o) => o.result),
    logs: logs.length > 0 ? logs : undefined,
  });

  return id;
}

/**
 * Execute code hooks for the credentials-exchange trigger.
 * Filters enabled code hooks from the provided hooks list and executes them.
 *
 * Returns the persisted `execution_id` so the caller can embed it in the
 * surrounding tenant log (the standard token-exchange log entry). The
 * execution record itself follows Auth0's shape — see
 * GET /api/v2/actions/executions/:id.
 *
 * `api.access.deny` stops token issuance: the execution is persisted as
 * canceled and the 400 from `deny` is rethrown, so no tokens are signed and
 * later actions don't run. A binding with `metadata.fail_closed` also denies
 * when its action times out, fails or throws (issue #1816).
 */
export async function handleCredentialsExchangeCodeHooks(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  hooks: any[],
  event: HookEvent,
  api: OnExecuteCredentialsExchangeAPI,
): Promise<string | null> {
  const tenant_id = ctx.var.tenant_id || ctx.req.header("tenant-id");
  if (!tenant_id) return null;

  // The caller passes the tenant's full hook list, so filter on the trigger:
  // without it every enabled code hook (post-login, pre-screen, ...) ran here
  // on every token request, and a fail_closed one denied them all (#1820).
  const codeHooks: CodeHook[] = (hooks as Hook[]).filter(
    (h): h is CodeHook =>
      !!(h as any).enabled &&
      h.trigger_id === "credentials-exchange" &&
      isCodeHook(h),
  );
  const outcomes: HandleCodeHookOutcome[] = [];
  const persist = () =>
    persistActionExecution(
      ctx.env.data,
      tenant_id,
      "credentials-exchange",
      outcomes,
      { logCapture: ctx.env.actionExecutionLogs },
    );

  for (const hook of codeHooks) {
    const failClosed = isFailClosedHook(hook);
    let outcome: HandleCodeHookOutcome | null;
    try {
      outcome = await handleCodeHook(
        ctx,
        getExecutorData(ctx),
        hook,
        event,
        "credentials-exchange",
        api as unknown as CodeHookApi,
      );
      if (!outcome && failClosed) outcome = unavailableOutcome(hook.code_id);
    } catch (err) {
      // api.access.deny throws HTTPException: record it as denied so the
      // execution is persisted as "canceled", then stop the exchange.
      const denied = err instanceof HTTPException;
      outcome = thrownOutcome(hook.code_id, err, denied);
      if (denied) {
        outcomes.push(outcome);
        await persistThenThrow(ctx, persist, err);
      }
    }
    if (!outcome) continue;
    outcomes.push(outcome);

    if (outcome.failure && failClosed) {
      outcome.denied = true;
      try {
        // Same 400 and audit log as an explicit `api.access.deny`.
        api.access.deny("access_denied", outcome.failure);
      } catch (err) {
        await persistThenThrow(ctx, persist, err);
      }
    }
  }

  return persist();
}

/**
 * Store the execution record of a denied request, then rethrow the denial.
 * Storing it must not replace the denial with a 500.
 */
export async function persistThenThrow(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  persist: () => Promise<string | null>,
  err: unknown,
): Promise<never> {
  try {
    const executionId = await persist();
    if (executionId) ctx.set("action_execution_id", executionId);
  } catch (persistErr) {
    console.warn("Failed to persist denied action execution:", persistErr);
  }
  throw err;
}
