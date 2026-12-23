import { DataAdapters, Hook, fetchAll } from "authhero";
import { z } from "@hono/zod-openapi";
import { isInheritableHook } from "../inheritance/scope";

/**
 * Removal of control plane hooks, and the code they run, from a tenant's own
 * database once the control plane no longer shares them.
 *
 * A missing row in a payload says nothing by itself: an older control plane, a
 * filtered push and a failed read all look the same. So the sender states the
 * full set in a manifest, and the receiver removes a copy only when the
 * manifest matches the payload and is not older than the last one it applied.
 *
 * Everything here is stored under the control plane's tenant id. The tenant's
 * own rows are never read or written.
 */

const hookSetManifestSchema = z.object({
  /** When the control plane began to read the rows. */
  read_at: z.string().datetime(),
  /** Every hook that is shared. */
  hook_ids: z.array(z.string()),
  /** Every action and hook code that a shared hook runs, and that exists. */
  code_ids: z.array(z.string()),
});

export type HookSetManifest = z.infer<typeof hookSetManifestSchema>;

export interface WithdrawnHooksOutcome {
  /** Hooks removed. */
  hooks: number;
  /** Actions and hook code removed. */
  code: number;
  /** Why nothing was removed, when the hook set could not be relied on. */
  skipped?: string;
}

/** `fetchAll` stops here with only a warning, so the list may be cut off. */
const FETCH_ALL_LIMIT = 10_000;

/** How far the control plane's clock may be ahead of the tenant's. */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

interface HookSetRows {
  hooks: Hook[];
  actions?: Array<{ id: string }>;
  hookCode?: Array<{ id: string }>;
}

/** Exactly the same ids: one too many is as suspect as one too few. */
function sameIds(stated: string[], rows: Set<string>): boolean {
  const ids = new Set(stated);
  return ids.size === rows.size && [...ids].every((id) => rows.has(id));
}

function codeIdOf(hook: Hook): string | undefined {
  return "code_id" in hook ? hook.code_id : undefined;
}

/**
 * The manifest for what was read, or undefined when it can't be vouched for: a
 * list that may be cut off, or a control plane tenant that does not exist (a
 * wrong id or an empty database would otherwise withdraw every hook).
 */
export async function buildHookSetManifest(
  cp: DataAdapters,
  cpId: string,
  readAt: string,
  hooks: Hook[],
  code: Required<Pick<HookSetRows, "actions" | "hookCode">>,
): Promise<HookSetManifest | undefined> {
  if (hooks.length >= FETCH_ALL_LIMIT) return undefined;
  if (!(await cp.tenants.get(cpId))) return undefined;
  return {
    read_at: readAt,
    hook_ids: hooks.filter(isInheritableHook).map((hook) => hook.hook_id),
    code_ids: [...code.actions, ...code.hookCode].map((row) => row.id),
  };
}

export type HookSetStart =
  | { status: "complete"; hookSet: HookSetManifest }
  /** Write the rows, remove nothing. */
  | { status: "unverified"; reason: string }
  /** A newer set was applied already: write nothing either. */
  | { status: "outdated"; reason: string };

/**
 * Decides what the hook set of a payload may be used for, and records its time
 * on the control plane's tenant row in the target. It is recorded before any
 * write, so a set that arrives late is refused also when this apply fails half
 * way; the same or a newer set can always be applied again.
 */
export async function beginHookSet(
  data: HookSetRows & { hookSet?: unknown },
  target: DataAdapters,
  cpId: string,
): Promise<HookSetStart> {
  if (data.hookSet === undefined || data.hookSet === null) {
    return { status: "unverified", reason: "the sender gave no hook set" };
  }
  const parsed = hookSetManifestSchema.safeParse(data.hookSet);
  if (!parsed.success) {
    return { status: "unverified", reason: "the hook set is malformed" };
  }
  const hookSet = parsed.data;
  const readAt = Date.parse(hookSet.read_at);
  if (readAt > Date.now() + MAX_CLOCK_SKEW_MS) {
    return { status: "unverified", reason: "the hook set is from the future" };
  }

  const tenant = await target.tenants.get(cpId);
  if (!tenant) {
    return {
      status: "unverified",
      reason: "the control plane has no tenant row here",
    };
  }
  const applied = Date.parse(tenant.config_synced_at ?? "");
  if (applied > readAt) {
    return { status: "outdated", reason: "a newer hook set was applied" };
  }

  const hookIds = new Set(
    data.hooks.filter(isInheritableHook).map((hook) => hook.hook_id),
  );
  const codeIds = new Set(
    [...(data.actions ?? []), ...(data.hookCode ?? [])].map((row) => row.id),
  );
  if (
    !sameIds(hookSet.hook_ids, hookIds) ||
    !sameIds(hookSet.code_ids, codeIds)
  ) {
    return {
      status: "unverified",
      reason: "the payload does not match its hook set",
    };
  }

  if (applied !== readAt) {
    await target.tenants.update(cpId, { config_synced_at: hookSet.read_at });
  }
  return { status: "complete", hookSet };
}

/** The control plane hooks stored in `target`, as they are before a sync. */
export async function findStoredHookCopies(
  target: DataAdapters,
  cpId: string,
): Promise<Hook[]> {
  return fetchAll<Hook>((params) => target.hooks.list(cpId, params), "hooks", {
    cursorField: "hook_id",
    pageSize: 100,
  });
}

/**
 * Removes the copies among `stored` that `hookSet` no longer names. A copy is a
 * hook that is shared: a sync writes no other, so any other row under the
 * control plane's id came from elsewhere and is left alone, with its code.
 *
 * A hook is disabled first and deleted last. It stops running at once, and when
 * a later step fails the next sync still finds its code through it.
 */
export async function removeWithdrawnHooks(params: {
  stored: Hook[];
  hookSet: HookSetManifest;
  target: DataAdapters;
  cpId: string;
  attempt: (
    entity: "hooks" | "hookCode",
    label: string,
    op: () => Promise<void>,
  ) => Promise<void>;
}): Promise<WithdrawnHooksOutcome> {
  const { stored, hookSet, target, cpId, attempt } = params;
  const outcome: WithdrawnHooksOutcome = { hooks: 0, code: 0 };

  const copies = stored.filter(isInheritableHook);
  const sentHooks = new Set(hookSet.hook_ids);
  const withdrawn = copies.filter((hook) => !sentHooks.has(hook.hook_id));

  const neededCode = new Set(hookSet.code_ids);
  for (const hook of stored) {
    const codeId = codeIdOf(hook);
    if (codeId && !isInheritableHook(hook)) neededCode.add(codeId);
  }
  // From all copies, not only the withdrawn ones: a hook that stays may have
  // moved to other code, or its action may have been deleted.
  const unusedCode = new Set<string>();
  for (const hook of copies) {
    const codeId = codeIdOf(hook);
    if (codeId && !neededCode.has(codeId)) unusedCode.add(codeId);
  }

  // Code that is still here, so the hook that leads to it stays too.
  const keptCode = new Set<string>();
  const disabled: Hook[] = [];
  for (const hook of withdrawn) {
    const before = disabled.length;
    await attempt("hooks", `disable hook ${hook.hook_id}`, async () => {
      await target.hooks.update(cpId, hook.hook_id, { enabled: false });
      disabled.push(hook);
    });
    // Still running: without its code, a hook that must succeed would refuse
    // every request.
    const codeId = codeIdOf(hook);
    if (disabled.length === before && codeId) unusedCode.delete(codeId);
  }

  for (const id of unusedCode) {
    keptCode.add(id);
    await attempt("hookCode", `remove code ${id}`, async () => {
      if (await target.actions.get(cpId, id)) {
        await target.actions.remove(cpId, id);
        outcome.code += 1;
      }
      if (await target.hookCode.get(cpId, id)) {
        await target.hookCode.remove(cpId, id);
        outcome.code += 1;
      }
      keptCode.delete(id);
    });
  }

  for (const hook of disabled) {
    const codeId = codeIdOf(hook);
    if (codeId && keptCode.has(codeId)) continue;
    await attempt("hooks", `remove hook ${hook.hook_id}`, async () => {
      await target.hooks.remove(cpId, hook.hook_id);
      outcome.hooks += 1;
    });
  }
  return outcome;
}
