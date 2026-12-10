---
"@authhero/drizzle": patch
"@authhero/kysely-adapter": patch
---

User groups storage fixes (#1883):

- Removing a tenant also removes its `groups`, `user_groups` and `group_roles` rows (the group tables have no foreign key to `tenants`).
- Removing a user also removes the group memberships of the user and its linked identities.
- Kysely: tenant and user removal run their cascade in one transaction (or the caller's), so a failed delete no longer leaves the tenant or user in place with its group rows, linked identities or credentials already removed. Where the driver cannot begin a transaction (kysely-d1 on D1, with `useTransactions: false` or the defaults) both run as plain statements, group rows first, as before; user removal with outbox events still needs a transaction, as before.
- Kysely: group `search` on SQLite and D1 uses `instr()` like drizzle, so a non-ASCII value finds itself and a long search term no longer exceeds D1's 50-byte `LIKE` pattern limit. MySQL keeps the escaped `LIKE`.
- Kysely: the `groups` migration picks its column types from the configured dialect's compiler instead of probing `SELECT VERSION()`, so `export-sql` (SQLite and D1) no longer emits MySQL-only `CHARACTER SET … COLLATE` clauses.
