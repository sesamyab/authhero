---
"@authhero/admin": minor
"@authhero/multi-tenancy": minor
---

Choose a tenant's Management API rate limit tier in the admin UI, on its Operations page.

- List your tiers in the new `initMultiTenant` option `managementApiRateLimitTiers`, e.g. `["standard"]`. `GET /tenants/deployment-options` returns them as `management_api_rate_limit_tiers`. Without it the setting is hidden, unless the tenant already has a tier.
- Only operators with `update:tenants` on the control plane see it.
- For a tenant with its own Worker, saving also starts the operation that delivers the tier: a sync for a synced tenant, a redeploy for any other.
