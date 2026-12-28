import type {
  ManagementApiRateLimitGroup,
  RateLimitAdapter,
  RateLimitScope,
} from "@authhero/adapter-interfaces";
import type { ScriptBinding } from "../wfp-provisioner/cf-api";
import {
  createCloudflareRateLimitAdapter,
  type CloudflareRateLimitBinding,
} from ".";

/**
 * The management API limits of tenants with their own Worker. The provisioner
 * turns {@link ManagementApiRateLimits} into bindings on each tenant's script,
 * and `createWfpTenantApp` finds them again by name. Both sides use
 * {@link managementRateLimitBindingName}, so nothing has to be mapped by hand.
 */

const PREFIX = "RATE_LIMIT_MGMT_";
const GROUPS = [
  "read",
  "write",
  "heavy",
] as const satisfies readonly ManagementApiRateLimitGroup[];

export interface ManagementApiRateLimit {
  /** Requests a tenant may make per period, counted per Cloudflare location. */
  limit: number;
  /** Seconds. Cloudflare supports no other values. */
  period: 10 | 60;
  /**
   * Identifies the counters in your Cloudflare account: a positive integer as a
   * string, used by no other rate limit there. Limits that share one share their
   * counters. All tenants use the same one, each with a counter of its own.
   */
  namespaceId: string;
}

/**
 * Limits per tier (a tenant's `management_api_rate_limit`) and group. Tier
 * names cannot contain `_` here, see {@link managementRateLimitBindingName}.
 */
export type ManagementApiRateLimits = Record<
  string,
  Partial<Record<ManagementApiRateLimitGroup, ManagementApiRateLimit>>
>;

/**
 * E.g. `RATE_LIMIT_MGMT_STANDARD_READ`. Binding names cannot contain `-`, so it
 * becomes `_`. Tiers with a `_` of their own are not supported: `pro_plus` would
 * get the limits of `pro-plus`.
 */
export function managementRateLimitBindingName(
  tier: string,
  group: ManagementApiRateLimitGroup,
): string {
  return `${PREFIX}${tier.replace(/-/g, "_")}_${group}`.toUpperCase();
}

/**
 * The bindings to put on a tenant's script. Throws on limits that would not
 * work as written, as a tenant without a working binding is simply not limited.
 */
export function managementRateLimitBindings(
  limits: ManagementApiRateLimits = {},
): ScriptBinding[] {
  const bindings: Extract<ScriptBinding, { type: "ratelimit" }>[] = [];
  const invalid = (what: string) =>
    new Error(`Invalid managementApiRateLimits: ${what}`);

  for (const [tier, groups] of Object.entries(limits)) {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(tier)) {
      throw invalid(
        `"${tier}" is not a valid tier name (lowercase letters, digits and "-")`,
      );
    }
    for (const group of Object.keys(groups)) {
      if (!GROUPS.some((known) => known === group)) {
        throw invalid(`"${tier}" has an unknown group "${group}"`);
      }
    }
    for (const group of GROUPS) {
      const rule = groups[group];
      if (!rule) continue;
      const where = `${tier}.${group}`;
      if (!Number.isInteger(rule.limit) || rule.limit < 1) {
        throw invalid(`${where} needs a limit of at least 1`);
      }
      if (rule.period !== 10 && rule.period !== 60) {
        throw invalid(`${where} needs a period of 10 or 60 seconds`);
      }
      if (!/^[1-9]\d*$/.test(rule.namespaceId)) {
        throw invalid(`${where} needs a positive integer as namespaceId`);
      }
      if (bindings.some((other) => other.namespace_id === rule.namespaceId)) {
        throw invalid(`namespaceId ${rule.namespaceId} is used twice`);
      }
      bindings.push({
        type: "ratelimit",
        name: managementRateLimitBindingName(tier, group),
        namespace_id: rule.namespaceId,
        simple: { limit: rule.limit, period: rule.period },
      });
    }
  }
  return bindings;
}

function isRateLimitBinding(
  value: unknown,
): value is CloudflareRateLimitBinding {
  return (
    typeof value === "object" &&
    value !== null &&
    "limit" in value &&
    typeof value.limit === "function"
  );
}

function bindingNameOf(scope: RateLimitScope): string | undefined {
  const [area, tier, group] = scope.split(":");
  const known = GROUPS.find((candidate) => candidate === group);
  return area === "management-api" && tier && !tier.includes("_") && known
    ? managementRateLimitBindingName(tier, known)
    : undefined;
}

/**
 * A rate limit adapter over the management API bindings in a Worker's `env`, or
 * `undefined` when it has none. Every other scope is allowed.
 */
export function createManagementRateLimitAdapter(
  env: Record<string, unknown>,
): RateLimitAdapter | undefined {
  const hasBinding = Object.entries(env).some(
    ([name, value]) => name.startsWith(PREFIX) && isRateLimitBinding(value),
  );
  if (!hasBinding) return undefined;

  return {
    async consume(scope, key) {
      const name = bindingNameOf(scope);
      const binding = name ? env[name] : undefined;
      const adapter = isRateLimitBinding(binding)
        ? createCloudflareRateLimitAdapter({ [scope]: binding })
        : undefined;
      return adapter ? adapter.consume(scope, key) : { allowed: true };
    },
  };
}
