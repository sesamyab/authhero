---
title: Rate Limit Adapter
description: Interface reference for the rate-limit adapter, the brute-force protection points it gates, and per-tenant management API limits.
---

# Rate Limit Adapter

The `RateLimitAdapter` is an optional adapter on `DataAdapters` that provides short-window abuse protection for auth flows and the management API. AuthHero never ships rate limits in-band — the package is stateless by design, and short-window counters belong in a layer with shared, fast state (e.g. Cloudflare Workers Rate Limiter bindings, Redis, an upstream WAF). When this adapter is not configured, AuthHero skips throttling entirely; **deployments are expected to provide a rate-limit adapter, an upstream WAF, or both.**

## RateLimitAdapter Interface

```typescript
type RateLimitScope =
  | "pre-login"
  | "pre-user-registration"
  | "brute-force"
  // e.g. "management-api:standard:write"
  | `management-api:${string}:${"read" | "write" | "heavy"}`;

interface RateLimitDecision {
  /** True if the request is allowed; false if the limit was exceeded. */
  allowed: boolean;
  /** Optional retry-after hint in seconds (omitted if the backend can't tell). */
  retryAfterSeconds?: number;
}

interface RateLimitAdapter {
  consume(scope: RateLimitScope, key: string): Promise<RateLimitDecision>;
}
```

The numeric threshold and window are **backend-specific** — the Cloudflare Workers Rate Limiter binding bakes them in at deploy time and cannot honor a per-tenant override. Callers that need per-tenant `max_attempts` must layer their own counter on top.

## Where AuthHero calls `consume`

| Scope | Key shape | Triggered by | When configured |
|---|---|---|---|
| `pre-login` | `${tenant_id}:${ip}` | Password grant pre-check ([`password.ts`](https://github.com/markusahlstrand/authhero/blob/main/packages/authhero/src/authentication-flows/password.ts)) | Honors `tenant.attack_protection.suspicious_ip_throttling.enabled` and its allowlist |
| `brute-force` | `passwordless:${tenant_id}:${normalized_username}` | Passwordless OTP verify — both `/oauth/token` (OTP grant) and `/passwordless/verify_redirect` ([`passwordless.ts`](https://github.com/markusahlstrand/authhero/blob/main/packages/authhero/src/authentication-flows/passwordless.ts)) | Always, when the adapter is present |
| `pre-user-registration` | — | Reserved for future use | — |
| `management-api:{tier}:{group}` | `${tenant_id}` | Every authenticated `/api/v2` request of the tenant's own callers | When the tenant has a `management_api_rate_limit` tier, see [Management API limits](#management-api-limits) |

A `consume()` call that returns `{ allowed: false }` causes the auth flow or management request to answer `429 Too Many Requests`.

## Fail-open behavior

If `consume()` throws (a misbehaving backend, a network blip, a misconfigured binding), AuthHero **logs the error and proceeds as if the call returned `{ allowed: true }`**. A broken rate-limit layer must never lock real users out of their accounts. Defense in depth (account lockout, post-failure tracking, upstream WAF rules) is expected to compensate.

## Management API limits

A tenant's management API calls are limited when both of these are in place:

1. The tenant has a tier: its `management_api_rate_limit` field holds a name such as `standard`.
2. The adapter has a limit for that tier's scopes.

**Nothing is limited by default.** A tenant without a tier is never limited, so existing tenants are unaffected until you give them one. Tier names are your own (lowercase letters, digits, `-` and `_`, at most 32 characters), and the numbers live in the adapter. A tier name the adapter has no limit for limits nothing, so check the spelling.

Each tier has three groups with a limit of their own:

| Group | Requests |
|---|---|
| `read` | `GET` and `HEAD` |
| `write` | Every other method |
| `heavy` | Tenant export and import, user imports, and directory synchronizations. These count here only, not as `read` or `write` |

- **The quota is the tenant's.** All its clients and users share it, so adding clients does not raise it.
- **The control plane is exempt.** Requests with a control-plane token are neither limited nor counted. Organization-scoped tokens, which a tenant's admins use, do count. A deployment without a control plane has no exempt callers.
- **Only authenticated requests count.** A request without a valid token, or without the scope it needs, does not use up the quota. Limit those at your edge.
- **MCP calls count too**, since the MCP endpoint calls the management API.

A refused request gets a `429` with a `Retry-After` header (60 seconds when the backend gives no hint) and [Auth0's error shape](/api/error-codes#management-api). It writes no failed-operation (`fapi`) log entry. Instead the tenant gets an `api_limit` log entry, about once a minute while it is over the limit (each Worker isolate keeps its own count).

A tenant's tier is kept in memory for a minute, so a change can take that long to apply. The memory belongs to the app that `init` returns: call `init` once per isolate, as the WFP tenant template does. A deployment that calls it per request reads the tenant on every request.

### Giving a tenant a tier

Only the control plane can set, change or clear it. A tenant that tries through `/tenants/settings` gets a `403`.

```http
PATCH /api/v2/tenants/{id}
Content-Type: application/json

{ "management_api_rate_limit": "standard" }
```

`null` removes the limit. To choose it in the admin UI instead, on a tenant's **Operations** page, list your tiers in `initMultiTenant({ managementApiRateLimitTiers: ["standard"] })`. Saving there also starts the operation that delivers the tier to a tenant with its own Worker.

To start every new tenant on a tier, set it in [`tenantDefaults`](/customization/multi-tenancy/control-plane#default-settings-for-new-tenants); only an operator can override it in the create request.

### Tenants with their own Worker

A tenant with `deployment_type: "wfp"` is limited by its own Worker, which needs both the bindings and the tier.

**The bindings** come from the provisioner:

```typescript
const provisioner = createCloudflareWfpD1Provisioner({
  // ...
  managementApiRateLimits: {
    standard: {
      read: { limit: 600, period: 60, namespaceId: "1010" },
      write: { limit: 120, period: 60, namespaceId: "1011" },
      heavy: { limit: 5, period: 60, namespaceId: "1012" },
    },
  },
});
```

- Every tenant Worker gets every tier's bindings, and `createWfpTenantApp` uses them without more setup. A tenant without a tier is still not limited.
- If the Worker's data adapter has a `rateLimit` of its own, that one is used and these bindings are ignored.
- Cloudflare counts each `limit` per location and approximately, so a tenant whose traffic is spread over several locations can exceed it in total. Treat it as a guard against bursts, not as an exact quota.
- Tier names cannot contain `_` here. The provisioner refuses them, and these bindings do not limit a tenant with such a tier. Use `-` instead.
- Each `namespaceId` is a positive integer that no other rate limit in your Cloudflare account uses, or they share counters. All tenants can share it, as each has its own counter.
- A Worker gets its bindings when its script is uploaded. After adding or changing a limit, upgrade the existing tenants.
- A Worker you deploy with Wrangler needs the bindings in its own configuration, named `RATE_LIMIT_MGMT_<TIER>_<GROUP>` in capitals with `-` written as `_`.

**The tier** reaches the tenant's own database when the tenant is provisioned, and with every [`sync-defaults` operation](/customization/multi-tenancy/tenant-operations#syncing-a-tenant-s-config-sync-defaults). `PATCH /tenants/{id}` does not start a sync, and a changed tier does not show as drift, so run one after changing it. For a tenant that is not on `config_sync: "synced"`, run an `upgrade` instead: it delivers the tier too, while a sync would also copy the config the tenant inherits. Each sync replaces the tenant's copy with the control plane's value. A `detached` tenant is not synced and keeps the tier it has until its next `upgrade`.

::: warning Check it in a test environment first
The bindings have been confirmed to work for Workers in a dispatch namespace (December 2026), but Cloudflare's Workers for Platforms documentation does not mention them. A binding that does not work limits nothing, so go over the limit on a test tenant and check that it gets a `429`.
:::

## Not covered in-band

These vectors are intentionally **not** rate-limited by `RateLimitAdapter` inside the package — handle them at your edge / WAF:

- **`/passwordless/start`** — anyone can request an OTP code to be sent to an arbitrary email or phone. AuthHero does not throttle this in-band because the realistic abuse vector (an attacker spraying delivery costs onto your account) is better addressed by an upstream rate limiter that can see total request volume per IP/ASN, not just per `(tenant, identifier)`.
- **`/oauth/authorize`, `/oauth/token` (non-OTP grants), `/userinfo`** — standard OAuth endpoints. Use your edge layer (Cloudflare WAF, AWS WAF, an ingress rate limiter) for blanket request-rate protection.

## Tenant `attack_protection` settings

The `pre-login` check is gated by the tenant's `attack_protection.suspicious_ip_throttling` setting (manageable via the management API or the admin UI). When `enabled: false`, AuthHero skips the `consume()` call entirely — the binding is bypassed even if configured. IPs in the `allowlist` are also skipped. So enabling throttling end-to-end requires **both** a configured `RateLimitAdapter` and `suspicious_ip_throttling.enabled = true` on the tenant.

## Wiring it up on Cloudflare Workers

The `@authhero/cloudflare-adapter` package ships a built-in factory — you don't need to implement `RateLimitAdapter` by hand. Setup is three steps.

### 1. Declare the bindings in `wrangler.toml`

Each scope gets its own binding so limit and period can differ per scope. The Workers Rate Limiter only supports `period: 10` or `period: 60`.

```toml
[[unsafe.bindings]]
name = "RATE_LIMIT_PRE_LOGIN"
type = "ratelimit"
namespace_id = "1001"
simple = { limit = 30, period = 60 }

[[unsafe.bindings]]
name = "RATE_LIMIT_BRUTE_FORCE"
type = "ratelimit"
namespace_id = "1002"
simple = { limit = 10, period = 60 }

[[unsafe.bindings]]
name = "RATE_LIMIT_PRE_REGISTRATION"
type = "ratelimit"
namespace_id = "1003"
simple = { limit = 10, period = 60 }
```

For [management API limits](#management-api-limits), add one binding per tier and group you want to limit:

```toml
[[unsafe.bindings]]
name = "RATE_LIMIT_MGMT_STANDARD_READ"
type = "ratelimit"
namespace_id = "1010"
simple = { limit = 600, period = 60 }

[[unsafe.bindings]]
name = "RATE_LIMIT_MGMT_STANDARD_WRITE"
type = "ratelimit"
namespace_id = "1011"
simple = { limit = 120, period = 60 }

[[unsafe.bindings]]
name = "RATE_LIMIT_MGMT_STANDARD_HEAVY"
type = "ratelimit"
namespace_id = "1012"
simple = { limit = 5, period = 60 }
```

The numbers are examples. Cloudflare counts per location and approximately, so treat a limit as a guard against bursts, not as an exact quota.

Any scope you omit returns a permissive (`allowed: true`) decision — you can roll out one scope at a time.

### 2. Pass `rateLimitBindings` to `createAdapters`

`createAdapters` from `@authhero/cloudflare-adapter` accepts a `rateLimitBindings` field. When at least one binding is present it attaches a `rateLimit` adapter to the returned object; otherwise it stays `undefined`.

```typescript
import createCloudflareAdapters from "@authhero/cloudflare-adapter";

const cloudflare = createCloudflareAdapters({
  // ...other cloudflare config (customDomains, cache, logs, ...)
  rateLimitBindings: {
    "pre-login": env.RATE_LIMIT_PRE_LOGIN,
    "brute-force": env.RATE_LIMIT_BRUTE_FORCE,
    "pre-user-registration": env.RATE_LIMIT_PRE_REGISTRATION,
    "management-api:standard:read": env.RATE_LIMIT_MGMT_STANDARD_READ,
    "management-api:standard:write": env.RATE_LIMIT_MGMT_STANDARD_WRITE,
    "management-api:standard:heavy": env.RATE_LIMIT_MGMT_STANDARD_HEAVY,
  },
});
```

### 3. Merge `rateLimit` into the data adapter passed to `init`

AuthHero reads `rateLimit` from the `dataAdapter` you hand to `init`:

```typescript
import createKyselyAdapters from "@authhero/kysely-adapter";
import { init } from "authhero";

const dataAdapter = {
  ...createKyselyAdapters(db),
  ...cloudflare, // contributes rateLimit, customDomains, cache, ...
};

const { app } = init({ dataAdapter });
```

Without this merge, `rateLimit` is `undefined` and nothing is limited.

## Implementing a custom backend

For non-Cloudflare deployments (Redis, an upstream WAF API, a Durable Object, etc.), implement `RateLimitAdapter` directly:

```typescript
const rateLimit: RateLimitAdapter = {
  async consume(scope, key) {
    // Look up your per-scope limit/window, increment your counter,
    // return { allowed, retryAfterSeconds? }.
  },
};

const data: DataAdapters = {
  ...createAdapters(db),
  rateLimit,
};
```

## Choosing keys

The key passed to `consume()` is the abuse-detection bucket. The current built-in keys are tuned for the most common attack patterns:

- **`brute-force`** uses `(tenant, username)` — guards the 6-digit OTP keyspace per victim, even from a distributed attacker.
- **`pre-login`** uses `(tenant, ip)` — guards the password-grant from a single source.
- **`management-api:*`** uses `(tenant)` — a key per client could be avoided by creating more clients.

If your backend supports multi-key consumes, you can run both checks in your `consume()` implementation and reject if either is exceeded.
