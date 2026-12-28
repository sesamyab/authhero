---
"@authhero/multi-tenancy": minor
"@authhero/cloudflare-adapter": minor
"create-authhero": patch
---

Management API rate limits for tenants with their own Worker (`deployment_type: "wfp"`).

- `createCloudflareWfpD1Provisioner` takes `managementApiRateLimits`, with limits per tier and group. They become rate limit bindings on every tenant Worker, and `createWfpTenantApp` uses them without more setup. Without the option nothing changes.
- A Worker gets its bindings when its script is uploaded, so upgrade existing tenants after adding or changing a limit.
- The tier is written to the tenant's own database when it is provisioned, and by every `sync-defaults` operation. The control plane's value replaces the tenant's, and an unset tier clears it.
- Changing the tier does not start a sync, and does not show as drift. Run a `sync-defaults` operation after changing it.
- Upgrade both packages together, and redeploy the tenant Workers. An older tenant Worker ignores the tier.
