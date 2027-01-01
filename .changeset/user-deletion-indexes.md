---
"@authhero/kysely-adapter": minor
"@authhero/drizzle": minor
---

New indexes that let a deletion find a user's rows without reading the other rows of the tenant. Run the migrations before you upgrade to a version that deletes linked accounts with their primary user. Without the indexes everything works, but a deletion takes longer in a tenant with many users, and on MySQL it locks the tenant's external ids until it commits.

- kysely: `2026-12-30T12:00:00_scim_external_ids_user_index` adds an index on `scim_external_ids (tenant_id, user_id)`. MySQL builds it online.
- drizzle: `0039_user_deletion_indexes` adds indexes on `(tenant_id, user_id)` to `codes`, `passwords` and `scim_external_ids`.
