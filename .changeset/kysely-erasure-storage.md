---
"@authhero/kysely-adapter": minor
"@authhero/adapter-interfaces": patch
"@authhero/drizzle": patch
---

Add `createErasureStorage(db)`, the storage for wrapped per-user keys and permanent erasure (#1979), for MySQL databases that several tenants share. The migration `2026-12-29T12:00:00_erasure_storage` creates five empty tables and locks no existing one. Nothing uses the storage yet: it is not part of the data adapters, and login, user deletion and the Management API are unchanged.
