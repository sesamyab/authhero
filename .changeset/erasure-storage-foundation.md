---
"@authhero/adapter-interfaces": minor
"@authhero/drizzle": minor
---

Storage for wrapped per-user data keys and permanent erasure, the first step of #1979. Nothing uses it yet, and login, user deletion, the Management API and the tenant export work as before.

`@authhero/adapter-interfaces` gets the `ErasureStorage` contract. `@authhero/drizzle` implements it with `createErasureStorage(db)` and adds migration `0035_erasure_storage`, which only creates new tables: `user_keys`, `user_subjects`, `tombstones`, `erasure_steps` and `tenant_generations`. They stay empty unless a host creates the storage, and it is not a member of `DataAdapters`. Create it only on a tenant's own database, never on the control plane's.

The kysely and DynamoDB adapters do not support it.
