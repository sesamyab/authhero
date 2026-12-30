import type { DataAdapters } from "@authhero/adapter-interfaces";
import {
  buildControlPlaneDefaultsPayload,
  createRecipientEncryptor,
  operatorTenantSettings,
  type ControlPlaneDefaultsApplyResult,
  type DefaultsPayloadEntities,
  type OperatorTenantSettings,
  type RecipientEncryption,
} from "@authhero/multi-tenancy";
import type { DispatchNamespace } from "../code-executor";

export const DEFAULT_SCRIPT_NAME_TEMPLATE = "tenant-{tenant_id}-auth";
export const DEFAULT_TIMEOUT_MS = 30_000;
const SYNC_PATH = "/internal/sync-defaults";
/**
 * Where a payload with secrets encrypted for the recipient goes. A path of its
 * own, so a tenant worker that does not know such payloads answers 404 instead
 * of storing secrets it was never checked to be able to read.
 */
const ENCRYPTED_SYNC_PATH = "/internal/sync-defaults/encrypted";

export interface DispatchSyncDefaultsOptions {
  /** The dispatch namespace binding the tenant workers live in. */
  dispatcher: DispatchNamespace;
  /** Script-name convention. Supports `{tenant_id}`. */
  scriptNameTemplate?: string;
  /**
   * Shared secret the tenant worker checks on `/internal/sync-defaults`
   * (`WFP_INTERNAL_SYNC_SECRET`). Sent as a bearer token.
   */
  internalSecret: string;
  /** The control-plane tenant id whose defaults are projected. */
  controlPlaneTenantId: string;
  /** Adapters for reading the control plane's rows (secrets decrypted). */
  controlPlaneAdapters: DataAdapters;
  /**
   * Send every secret encrypted with the recipient tenant's own key. Without it
   * they are sent as `controlPlaneAdapters` returns them. The adapters may then
   * be either layer: values that are still encrypted are opened with
   * `sourceKeyRing`. Needs tenant workers that support it, see
   * `createWfpTenantApp`. Nothing is sent to a tenant without a key.
   */
  recipientEncryption?: RecipientEncryption;
  /** Which entities to include in the payload. Defaults to all. */
  entities?: DefaultsPayloadEntities;
  /** Per-push timeout. Defaults to 30s. */
  timeoutMs?: number;
}

/** Explains a 404 of an encrypted push, which an older tenant worker answers. */
export function missingRouteHint(status: number, encrypted: boolean): string {
  return encrypted && status === 404
    ? " (this worker does not accept secrets encrypted for it: upgrade it first)"
    : "";
}

export function fillTemplate(template: string, tenantId: string): string {
  return template.replace(/\{tenant_id\}/g, tenantId);
}

const MAX_TIER_RESENDS = 3;

/**
 * Makes sure a push did not leave the tenant with an outdated rate limit tier.
 * A push carries the tier that was read before it was sent, so when two overlap,
 * the older one can land last. Whichever lands last also checks last: it sees
 * that the tier has changed since, and sends the current one.
 *
 * `push` sends once and returns the settings it sent (`undefined`: none).
 */
export async function resendChangedTier(
  controlPlaneAdapters: DataAdapters,
  tenantId: string,
  sent: OperatorTenantSettings | undefined,
  push: () => Promise<OperatorTenantSettings | undefined>,
): Promise<void> {
  let last = sent;
  for (let resends = 0; last; resends++) {
    const tenant = await controlPlaneAdapters.tenants.get(tenantId);
    if (
      !tenant ||
      operatorTenantSettings(tenant).management_api_rate_limit ===
        last.management_api_rate_limit
    ) {
      return;
    }
    if (resends === MAX_TIER_RESENDS) {
      throw new Error(
        `The management_api_rate_limit of "${tenantId}" kept changing while it was synced: sync it again`,
      );
    }
    last = await push();
  }
}

/**
 * Builds a **push** function that projects the control plane's defaults into a
 * single tenant's database over a dispatch namespace.
 *
 * Pure push: the control plane builds the payload with
 * `buildControlPlaneDefaultsPayload` and POSTs it to the tenant worker's
 * `/internal/sync-defaults` route (which applies it). The tenant worker never
 * calls back to the control plane. Use the returned function as the
 * provision-time seed and for on-change / rotation re-syncs.
 *
 * Resolves with the tenant worker's {@link ControlPlaneDefaultsApplyResult} so
 * the caller can act on what actually landed — warn when an entity's `received`
 * is `0`, surface per-entity `errors`, or assert the signing keys projected.
 * Rejects (does not resolve) when the push fails or the worker returns non-2xx.
 */
export function createDispatchSyncDefaults(
  options: DispatchSyncDefaultsOptions,
): (tenantId: string) => Promise<ControlPlaneDefaultsApplyResult> {
  const {
    dispatcher,
    scriptNameTemplate = DEFAULT_SCRIPT_NAME_TEMPLATE,
    internalSecret,
    controlPlaneTenantId,
    controlPlaneAdapters,
    recipientEncryption,
    entities,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = options;

  const push = async (
    tenantId: string,
  ): Promise<{
    result: ControlPlaneDefaultsApplyResult;
    sent?: OperatorTenantSettings;
  }> => {
    // Before anything is read: a tenant without a key is not sent anything.
    const recipient =
      recipientEncryption &&
      (await createRecipientEncryptor(recipientEncryption, tenantId));
    const defaults = await buildControlPlaneDefaultsPayload(
      controlPlaneAdapters,
      controlPlaneTenantId,
      entities,
      // Include the target tenant's own FK-target row alongside the
      // control-plane row, so the tenant's own writes resolve their FK too.
      tenantId,
    );
    const payload = recipient ? await recipient.encrypt(defaults) : defaults;
    const path = recipient ? ENCRYPTED_SYNC_PATH : SYNC_PATH;

    const scriptName = fillTemplate(scriptNameTemplate, tenantId);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      response = await dispatcher
        .get(scriptName)
        .fetch(`https://tenant.internal${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${internalSecret}`,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      // The tenant worker tags structured failures with `X-Authhero-Error`;
      // include it so the caller sees the error code, not just the status.
      const code = response.headers.get("x-authhero-error");
      throw new Error(
        `sync-defaults push to "${scriptName}" failed: ${response.status}` +
          `${code ? ` (${code})` : ""}${missingRouteHint(response.status, !!recipient)} ${body.slice(0, 256)}`,
      );
    }

    return {
      result: (await response.json()) as ControlPlaneDefaultsApplyResult,
      sent: payload.tenants.find((seed) => seed.id === tenantId)
        ?.operatorSettings,
    };
  };

  return async (tenantId: string): Promise<ControlPlaneDefaultsApplyResult> => {
    // The last push is the one to report: each applies everything again, and
    // returns the rows it could not write instead of failing.
    let latest = await push(tenantId);
    await resendChangedTier(
      controlPlaneAdapters,
      tenantId,
      latest.sent,
      async () => {
        latest = await push(tenantId);
        return latest.sent;
      },
    );
    return latest.result;
  };
}
