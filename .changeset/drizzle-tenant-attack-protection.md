---
"@authhero/drizzle": patch
---

Store a tenant's `attack_protection` settings. The `tenants` table had no column for them, so `PATCH /api/v2/attack-protection/*` appeared to succeed but the values were dropped and suspicious IP throttling never ran. Apply the `0036_tenant_attack_protection` migration before deploying this version. Settings saved earlier were never stored and have to be saved again.
