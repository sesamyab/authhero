/**
 * Logical buckets that consumers can rate-limit against. Backends decide
 * how each scope is enforced (e.g. mapping to a separate Cloudflare Workers
 * Rate Limiter binding with its own deploy-time limit/period).
 */
export type RateLimitScope =
  | "pre-login"
  | "pre-user-registration"
  | "brute-force"
  | ManagementApiRateLimitScope;

/**
 * What a management API request counts as:
 *
 * - `read`: `GET` and `HEAD`.
 * - `write`: every other method.
 * - `heavy`: work far larger than one request, such as a tenant export or a
 *   user import.
 */
export type ManagementApiRateLimitGroup = "read" | "write" | "heavy";

/**
 * The bucket for one tier (the tenant's `management_api_rate_limit`) and group,
 * e.g. `management-api:standard:write`. Tier names are the deployment's own.
 */
export type ManagementApiRateLimitScope =
  `management-api:${string}:${ManagementApiRateLimitGroup}`;

export interface RateLimitDecision {
  /** True if the request is allowed; false if the limit was exceeded. */
  allowed: boolean;
  /** Optional retry-after hint in seconds (omitted if the backend can't tell). */
  retryAfterSeconds?: number;
}

export interface RateLimitAdapter {
  /**
   * Consume one unit of quota for the given scope and key.
   *
   * The numeric threshold and window are backend-specific; the
   * Cloudflare Workers Rate Limiter binding bakes them in at deploy
   * time and cannot honor a per-tenant override. Callers that need
   * per-tenant `max_attempts` should layer their own counter on top.
   *
   * Returns `{ allowed: true }` if the scope is not configured, so
   * callers can opt in by configuring backends without changing call
   * sites.
   */
  consume(scope: RateLimitScope, key: string): Promise<RateLimitDecision>;
}
