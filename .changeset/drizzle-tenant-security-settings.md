---
"@authhero/drizzle": patch
---

Store a tenant's `attack_protection` and `mfa` settings. The `tenants` table had no columns for them, so `PATCH /api/v2/attack-protection/*` and the `/api/v2/guardian` settings appeared to succeed but the values were dropped: suspicious IP throttling never ran, and an MFA policy was never enforced. Apply the `0036_tenant_attack_protection_mfa` migration before deploying this version. Settings saved earlier were never stored and have to be saved again.
