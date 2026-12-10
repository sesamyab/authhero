---
"@authhero/drizzle": patch
"@authhero/kysely-adapter": patch
---

User groups storage fixes (#1883):

- Removing a tenant also removes its `groups`, `user_groups` and `group_roles` rows (the group tables have no foreign key to `tenants`).
- Removing a user also removes the group memberships of the user and its linked identities.
- Kysely: group `search` on SQLite and D1 uses `instr()` like drizzle, so a non-ASCII value finds itself and a long search term no longer exceeds D1's 50-byte `LIKE` pattern limit. MySQL keeps the escaped `LIKE`.
- Kysely: the `groups` migration picks its column types from the configured dialect's compiler instead of probing `SELECT VERSION()`, so `export-sql` (SQLite and D1) no longer emits MySQL-only `CHARACTER SET … COLLATE` clauses.
