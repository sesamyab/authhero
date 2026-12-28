import { Context, MiddlewareHandler } from "hono";
import {
  ManagementApiRateLimitGroup,
  RateLimitAdapter,
  RateLimitDecision,
} from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../types";
import { managementErrorBody } from "../errors/management-api-error";
import { callerIsControlPlane } from "../helpers/control-plane-caller";

type ManagementContext = Context<{ Bindings: Bindings; Variables: Variables }>;

/**
 * Sent as `Retry-After` when the backend gives no hint. The Cloudflare binding
 * never does; its longest window is 60 seconds.
 */
const DEFAULT_RETRY_AFTER_SECONDS = 60;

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
 * Fails open when the tenant or the limiter cannot be read.
 */
export function managementRateLimitMiddleware({
  rateLimit: fallback,
  isHeavy,
}: ManagementRateLimitOptions): MiddlewareHandler<{
  Bindings: Bindings;
  Variables: Variables;
}> {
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

    let decision: RateLimitDecision = { allowed: true };
    try {
      const tenant = await data.tenants.get(tenantId);
      const tier = tenant?.management_api_rate_limit;
      if (tier) {
        decision = await rateLimit.consume(
          `management-api:${tier}:${requestGroup(ctx, isHeavy)}`,
          tenantId,
        );
      }
    } catch (error) {
      console.error("Management API rate limit check failed:", error);
    }
    if (decision.allowed) return next();

    ctx.set("managementRateLimited", true);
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
