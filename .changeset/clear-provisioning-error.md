---
"@authhero/adapter-interfaces": patch
"@authhero/kysely-adapter": patch
"@authhero/drizzle": patch
"@authhero/cloudflare-adapter": patch
"@authhero/admin": patch
---

Clear a tenant's `provisioning_error` when a later provision or upgrade succeeds. The error of the failed attempt used to stay on the tenant after it was `ready` again.

- `tenants.update` now clears `provisioning_error` when it is `null`. An `undefined` value still leaves it as it is.
- A tenant that already shows an old error keeps it until its next provision or upgrade: success clears it, a failure replaces it.
- Upgrade the packages together: an older database adapter ignores the `null`.
