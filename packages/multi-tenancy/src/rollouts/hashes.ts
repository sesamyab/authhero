import { resolveTenantChain } from "../inheritance/chain";
import { buildResolvedConfigBlock } from "../rollout/resolved-sync";
import type { RolloutDeps } from "./types";

/** The tenant the sync would treat as the implicit parent of `tenantId`. */
export async function resolveLegacyParent(
  deps: Pick<RolloutDeps, "controlPlaneTenantId" | "resolveControlPlane">,
  tenantId: string,
): Promise<string | undefined> {
  if (!deps.resolveControlPlane) return deps.controlPlaneTenantId;
  return (await deps.resolveControlPlane({ tenant_id: tenantId }))?.tenantId;
}

/**
 * There is no key id for one tenant: the host's `recipientKeyId` failed or
 * returned none. A sync of that tenant sends nothing. What the host threw is
 * left out: it comes from the host's key handling.
 */
export class RecipientKeyIdError extends Error {
  constructor(tenantId: string, reason: "failed" | "missing") {
    super(
      reason === "failed"
        ? `Looking up the key id of tenant "${tenantId}" failed`
        : `Tenant "${tenantId}" has no key to encrypt its secrets with`,
    );
    this.name = "RecipientKeyIdError";
  }
}

/**
 * The id of the key `tenantId` is sent secrets under. `undefined` when secrets
 * are sent as stored: without `recipientKeyId`, and for a tenant without its own
 * worker, which shares this database. Rejects with `RecipientKeyIdError` when the
 * tenant should have a key id but none can be found.
 */
export async function lookUpKeyId(
  deps: Pick<RolloutDeps, "adapters" | "recipientKeyId">,
  tenantId: string,
): Promise<string | undefined> {
  if (!deps.recipientKeyId) return undefined;
  const tenant = await deps.adapters.tenants.get(tenantId);
  if (tenant?.deployment_type !== "wfp") return undefined;
  let keyId: string | null | undefined;
  try {
    keyId = await deps.recipientKeyId(tenantId);
  } catch {
    throw new RecipientKeyIdError(tenantId, "failed");
  }
  if (!keyId) throw new RecipientKeyIdError(tenantId, "missing");
  return keyId;
}

/**
 * The hash a sync of `tenantId` would store right now. The hash depends on the
 * chain and its content, and on the recipient's key id when there is one, so
 * tenants that share those share one computation (memoised for the life of the
 * returned function). Rejects with `RecipientKeyIdError` when that key id is
 * missing or cannot be looked up.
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
    const recipientKeyId = await lookUpKeyId(deps, tenantId);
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
