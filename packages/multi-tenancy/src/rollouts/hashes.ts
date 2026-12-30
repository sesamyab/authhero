import { resolveTenantChain } from "../inheritance/chain";
import { buildResolvedConfigBlock } from "../rollout/resolved-sync";
import type { RecipientKeyIdResolver, RolloutDeps } from "./types";

/** The tenant the sync would treat as the implicit parent of `tenantId`. */
export async function resolveLegacyParent(
  deps: Pick<RolloutDeps, "controlPlaneTenantId" | "resolveControlPlane">,
  tenantId: string,
): Promise<string | undefined> {
  if (!deps.resolveControlPlane) return deps.controlPlaneTenantId;
  return (await deps.resolveControlPlane({ tenant_id: tenantId }))?.tenantId;
}

/**
 * The host's `recipientKeyId` failed for one tenant. The cause is left out: it
 * comes from the host's key handling.
 */
export class RecipientKeyIdError extends Error {
  constructor(tenantId: string) {
    super(`Looking up the key id of tenant "${tenantId}" failed`);
    this.name = "RecipientKeyIdError";
  }
}

async function lookUpKeyId(
  resolve: RecipientKeyIdResolver,
  tenantId: string,
): Promise<string | null> {
  try {
    return (await resolve(tenantId)) ?? null;
  } catch {
    throw new RecipientKeyIdError(tenantId);
  }
}

/**
 * The hash a sync of `tenantId` would store right now. The hash depends on the
 * chain and its content, and on the recipient's key id when there is one, so
 * tenants that share those share one computation (memoised for the life of the
 * returned function). Rejects with `RecipientKeyIdError` when that key id cannot
 * be looked up.
 */
export function createExpectedHash(
  deps: Pick<
    RolloutDeps,
    | "adapters"
    | "controlPlaneTenantId"
    | "resolveControlPlane"
    | "maxDepth"
    | "recipientKeyId"
  >,
): (tenantId: string) => Promise<string> {
  const memo = new Map<string, Promise<string>>();

  return async (tenantId) => {
    const legacyControlPlane = await resolveLegacyParent(deps, tenantId);
    const chain = await resolveTenantChain({
      tenantId,
      getTenant: (id) => deps.adapters.tenants.get(id),
      legacyControlPlane,
      maxDepth: deps.maxDepth,
    });
    // Only a tenant with its own worker is pushed to. The others share this
    // database and are synced as stored.
    const recipientKeyId =
      deps.recipientKeyId &&
      (await deps.adapters.tenants.get(tenantId))?.deployment_type === "wfp"
        ? await lookUpKeyId(deps.recipientKeyId, tenantId)
        : undefined;
    const key = JSON.stringify([chain, recipientKeyId]);

    let hash = memo.get(key);
    if (!hash) {
      hash = buildResolvedConfigBlock(deps.adapters, tenantId, {
        legacyControlPlane,
        maxDepth: deps.maxDepth,
        recipientKeyId,
      }).then((block) => block.hash);
      memo.set(key, hash);
    }
    return hash;
  };
}
