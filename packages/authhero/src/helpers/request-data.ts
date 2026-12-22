import { Context } from "hono";
import { DataAdapters } from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../types";

/**
 * Installs `data` as this request's adapter stack on `ctx.var.data`.
 *
 * Also writes it to `ctx.env.data`, a deprecated alias kept for readers that
 * have not moved to `ctx.var.data` yet, including consumers outside this repo.
 * The env write is only safe because `applyConfigMiddleware` gives every
 * request its own shallow copy of `env`. Drop it in the next major (#140).
 */
export function setRequestData(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  data: DataAdapters,
): void {
  ctx.set("data", data);
  ctx.env.data = data;
}

/**
 * The adapter stack code-hook and webhook execution reads.
 *
 * The management API hides platform-scoped rows that a config sync delivered
 * from `ctx.var.data`, but hooks that run inline inside a management request
 * (pre-registration, pre-deletion, ...) must still see and run them. Where no
 * separate stack was installed this is the request's own stack.
 */
export function getExecutorData(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
): DataAdapters {
  return ctx.var.executorData ?? ctx.var.data ?? ctx.env.data;
}

/**
 * `data` with the hook list code hooks run from. A multi-tenant management
 * adapter lists only the tenant's own hooks, so the ones it inherits come from
 * `multiTenancyConfig.executorHooks`. Any other adapter is returned as it is.
 *
 * Only for running hooks. A management read must not answer from the result.
 */
export function withExecutorHooks(data: DataAdapters): DataAdapters {
  const executorHooks = data.multiTenancyConfig?.executorHooks;
  return executorHooks
    ? { ...data, hooks: { ...data.hooks, ...executorHooks } }
    : data;
}

/**
 * The raw adapter a route group composes its per-request stack on: the base
 * an earlier middleware installed on `ctx.var.baseData` (per-tenant database
 * isolation), or `fallback`, the startup adapter from the config.
 */
export function getBaseData(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  fallback: DataAdapters,
): DataAdapters {
  return ctx.var.baseData ?? fallback;
}
