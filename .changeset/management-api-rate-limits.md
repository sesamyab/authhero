---
"authhero": minor
"@authhero/adapter-interfaces": minor
"@authhero/multi-tenancy": minor
"@authhero/kysely-adapter": minor
"@authhero/drizzle": minor
"@authhero/aws-adapter": minor
"@authhero/cloudflare-adapter": minor
---

Add per-tenant rate limits for the Management API.

- A tenant's new `management_api_rate_limit` field names a tier, such as `standard`. The tier's limits come from the `rateLimit` adapter, in the scopes `management-api:{tier}:read`, `:write` and `:heavy` (exports and imports).
- **Nothing changes until you set it.** A tenant without a tier, or a deployment without a `rateLimit` adapter, is not limited.
- Only the control plane can set or change the tier, with `PATCH /tenants/{id}` or `tenantDefaults`. Control-plane callers are not limited.
- A refused request gets a `429` with `Retry-After` and writes no `fapi` log entry.
- Tenants that run in their own Worker (`deployment_type: "wfp"`) are not limited yet.
- The Management API now exposes `Retry-After` to browsers through CORS.

Apply the migration before deploying: `0037_tenant_management_api_rate_limit` for drizzle, `2026-12-28T12:00:00_tenant_management_api_rate_limit` for kysely.
