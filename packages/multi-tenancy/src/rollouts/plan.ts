import type { Rollout, TenantOperation } from "authhero";
import { createOperationRow } from "../operations";
import { assignWaves, readRolloutConfig } from "./config";
import { listSyncedDescendants } from "./enumerate";
import {
  RecipientKeyIdError,
  createExpectedHash,
  lookUpKeyId,
  resolveLegacyParent,
} from "./hashes";
import type { RolloutDeps } from "./types";

export const OPEN_ROLLOUT_STATUSES = [
  "pending",
  "canary",
  "rolling",
  "paused",
] as const;

export function storesOf(deps: RolloutDeps) {
  const { tenantOperations, tenantOperationEvents } = deps.adapters;
  if (!tenantOperations || !tenantOperationEvents) {
    throw new Error("Fleet rollouts need the tenant operations adapters");
  }
  return { tenantOperations, tenantOperationEvents };
}

export function rolloutsOf(deps: RolloutDeps) {
  if (!deps.adapters.rollouts) {
    throw new Error("Fleet rollouts need the rollouts adapter");
  }
  return deps.adapters.rollouts;
}

export interface PlanResult {
  /** Tenants that get a sync operation. */
  planned: number;
  /** Candidates left out because they are already up to date. */
  upToDate: number;
}

/**
 * Turns a rollout into per-tenant `sync-defaults` operations: lists the synced
 * descendants of the rollout's root (parents before children), leaves out the
 * ones whose stored hash already matches (unless `force`), splits the rest into
 * a canary and percentage waves, and creates one `pending` operation each.
 * Tenants whose key id is missing or cannot be looked up join the last wave. The
 * rollout's `config` records the result. A rollout with nothing to do ends
 * `done` (a write-triggered one, which exists only because something was
 * written, is removed instead of leaving noise).
 */
export async function planRollout(
  deps: RolloutDeps,
  rollout: Rollout,
  options: { tenantIds?: string[] } = {},
): Promise<PlanResult> {
  const rollouts = rolloutsOf(deps);
  const stores = storesOf(deps);
  const config = readRolloutConfig(rollout);

  let candidates = await listSyncedDescendants(
    deps.adapters,
    config.root_tenant_id,
    {
      resolveLegacyParent: (tenantId) => resolveLegacyParent(deps, tenantId),
      maxDepth: deps.maxDepth,
    },
  );
  if (options.tenantIds) {
    const wanted = new Set(options.tenantIds);
    candidates = candidates.filter((c) => wanted.has(c.tenantId));
  }

  const expectedHash = createExpectedHash(deps);
  const targets: typeof candidates = [];
  const failedLookups: typeof candidates = [];
  for (const candidate of candidates) {
    const { tenantId, appliedHash } = candidate;
    try {
      if (config.force) {
        await lookUpKeyId(deps, tenantId);
      } else if (appliedHash === (await expectedHash(tenantId))) {
        continue;
      }
      targets.push(candidate);
    } catch (error) {
      if (!(error instanceof RecipientKeyIdError)) throw error;
      failedLookups.push(candidate);
    }
  }
  // Their syncs will most likely fail. In the last wave, and never in the canary,
  // that cannot pause the rollout before the other tenants are synced. Going
  // after their children is fine: those read the control plane's database, which
  // the sync of a tenant with its own worker does not change.
  const waves = assignWaves(targets.length, config.canary, config.waves);
  const lastWave = Math.max(waves.at(-1) ?? 0, config.canary > 0 ? 1 : 0);
  targets.push(...failedLookups);
  waves.push(...failedLookups.map(() => lastWave));
  const upToDate = candidates.length - targets.length;

  if (targets.length === 0) {
    if (config.trigger === "write") {
      await rollouts.remove(rollout.id);
    } else {
      await rollouts.update(rollout.id, {
        status: "done",
        finished_at: new Date(deps.now?.() ?? Date.now()).toISOString(),
        config: { ...config, planned: true, tenant_count: 0 },
      });
    }
    return { planned: 0, upToDate };
  }

  // A tick that planned this rollout already (or a concurrent one) left its
  // operations; a second plan must not duplicate them.
  const existing = new Set(
    (await listRolloutOperations(deps, rollout.id)).map((op) => op.tenant_id),
  );
  for (const [index, target] of targets.entries()) {
    if (existing.has(target.tenantId)) continue;
    await createOperationRow(
      stores,
      {
        kind: "sync-defaults",
        tenant_id: target.tenantId,
        rollout_id: rollout.id,
        initiated_by: `rollout:${rollout.id}`,
        input: {
          wave: waves[index],
          ...(config.dry_run ? { dry_run: true } : {}),
          ...(config.force ? { force: true } : {}),
        },
      },
      deps.executor.engine,
    );
  }

  await rollouts.update(rollout.id, {
    status: "canary",
    config: { ...config, planned: true, tenant_count: targets.length },
  });
  return { planned: targets.length, upToDate };
}

/** Every operation of a rollout, oldest first. */
export async function listRolloutOperations(
  deps: RolloutDeps,
  rolloutId: string,
): Promise<TenantOperation[]> {
  const { tenantOperations } = storesOf(deps);
  const all: TenantOperation[] = [];
  const perPage = 200;
  for (let page = 0; ; page++) {
    const { operations } = await tenantOperations.list({
      rollout_id: rolloutId,
      page,
      per_page: perPage,
    });
    all.push(...operations);
    if (operations.length < perPage) break;
  }
  return all.sort((a, b) =>
    a.created_at === b.created_at
      ? a.id < b.id
        ? -1
        : 1
      : a.created_at < b.created_at
        ? -1
        : 1,
  );
}
