import { Context, MiddlewareHandler } from "hono";
import {
  LogTypes,
  ManagementApiRateLimitGroup,
  RateLimitAdapter,
  RateLimitDecision,
} from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../types";
import { managementErrorBody } from "../errors/management-api-error";
import { callerIsControlPlane } from "../helpers/control-plane-caller";
import { logMessage } from "../helpers/logging";

type ManagementContext = Context<{ Bindings: Bindings; Variables: Variables }>;

/**
 * Sent as `Retry-After` when the backend gives no hint. The Cloudflare binding
 * never does; its longest window is 60 seconds.
 */
const DEFAULT_RETRY_AFTER_SECONDS = 60;

/** How long a tenant's tier is kept, and so how late a change can apply. */
const TIER_TTL_MS = 60_000;

/** At most one `api_limit` log per tenant in this time. */
const LOG_INTERVAL_MS = 60_000;

/** Entries kept in each map below before it starts over. */
const MAX_ENTRIES = 5_000;

/**
 * When each tenant's last `api_limit` log was written. Module scope, since a
 * deployment that calls `init` per request would otherwise log every refused
 * request. Sharing it between apps can only cost a log entry.
 */
const lastLogged = new Map<string, number>();

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.size >= MAX_ENTRIES && !map.has(key)) map.clear();
  map.set(key, value);
}

/** Lets the tenant see that it hit its limit, without a log per request. */
async function logLimitReached(
  ctx: ManagementContext,
  tenantId: string,
  group: ManagementApiRateLimitGroup,
): Promise<void> {
  const now = Date.now();
  const last = lastLogged.get(tenantId);
  if (last !== undefined && now - last < LOG_INTERVAL_MS) return;
  remember(lastLogged, tenantId, now);
  try {
    await logMessage(ctx, tenantId, {
      type: LogTypes.API_LIMIT,
      description: `Management API rate limit exceeded (${group})`,
    });
  } catch (error) {
    console.warn("Failed to write api_limit log:", error);
  }
}

export interface ManagementRateLimitOptions {
  /** The limiter to use when the request's own data adapter has none. */
  rateLimit?: RateLimitAdapter;
  /** True for requests that start work far larger than one request. */
  isHeavy: (ctx: ManagementContext) => boolean;
}

function requestGroup(
  ctx: ManagementContext,
  isHeavy: ManagementRateLimitOptions["isHeavy"],
): ManagementApiRateLimitGroup {
  if (isHeavy(ctx)) return "heavy";
  return ctx.req.method === "GET" || ctx.req.method === "HEAD"
    ? "read"
    : "write";
}

/**
 * Limits how fast a tenant's own callers may use the management API. Only
 * tenants with a `management_api_rate_limit` tier are limited, and only when a
 * rate limit adapter is configured.
 *
 * Mount it after authentication: the tenant is then proven by the token, so
 * nobody else can use up its quota. The quota is shared by all the tenant's
 * clients and users, as one per client could be avoided by adding clients.
 * Control-plane callers are neither limited nor counted.
 *
 * A tenant's tier is kept in memory for a minute, for as long as the app
 * instance lives, so most requests read nothing.
 *
 * Fails open when the tenant or the limiter cannot be read.
 */
export function managementRateLimitMiddleware({
  rateLimit: fallback,
  isHeavy,
}: ManagementRateLimitOptions): MiddlewareHandler<{
  Bindings: Bindings;
  Variables: Variables;
}> {
  const tiers = new Map<string, { tier?: string; expiresAt: number }>();

  async function getTier(
    ctx: ManagementContext,
    tenantId: string,
  ): Promise<string | undefined> {
    const cached = tiers.get(tenantId);
    if (cached && cached.expiresAt > Date.now()) return cached.tier;
    const tenant = await ctx.var.data.tenants.get(tenantId);
    const tier = tenant?.management_api_rate_limit ?? undefined;
    remember(tiers, tenantId, { tier, expiresAt: Date.now() + TIER_TTL_MS });
    return tier;
  }

  return async (ctx, next) => {
    const { data, tenant_id: tenantId, user } = ctx.var;
    const rateLimit = data.rateLimit ?? fallback;
    // Without a user the route is public, and the tenant only a claim.
    if (!rateLimit || !tenantId || !user) return next();

    // `callerIsControlPlane` is also true when there is no control plane. Such
    // a deployment has no operators to exempt.
    if (
      data.multiTenancyConfig?.controlPlaneTenantId &&
      callerIsControlPlane(ctx)
    ) {
      return next();
    }

    const group = requestGroup(ctx, isHeavy);
    let decision: RateLimitDecision = { allowed: true };
    try {
      const tier = await getTier(ctx, tenantId);
      if (tier) {
        decision = await rateLimit.consume(
          `management-api:${tier}:${group}`,
          tenantId,
        );
      }
    } catch (error) {
      console.error("Management API rate limit check failed:", error);
    }
    if (decision.allowed) return next();

    ctx.set("managementRateLimited", true);
    await logLimitReached(ctx, tenantId, group);
    return ctx.json(
      managementErrorBody(
        429,
        "Global limit has been reached",
        "too_many_requests",
      ),
      429,
      {
        "Retry-After": String(
          Math.max(
            1,
            Math.ceil(
              decision.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS,
            ),
          ),
        ),
      },
    );
  };
}
