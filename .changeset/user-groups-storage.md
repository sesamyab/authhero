---
"@authhero/adapter-interfaces": minor
"@authhero/drizzle": minor
"@authhero/kysely-adapter": minor
---

Add storage for user groups (#1883): the `groups`, `user_groups` and `group_roles` tables, the `Group` / `UserGroup` / `GroupRole` schemas, and optional `groups`, `userGroups` and `groupRoles` adapters on `DataAdapters`, implemented by drizzle (migration `0031_groups`) and kysely (migration `2026-12-11T12:00:00_groups`).

Group ids follow Auth0's `grp_` format. Names are unique per connection (tenant groups share connection `''`), and so are external ids. Both compare exactly (case- and accent-sensitive) on every engine; on MySQL the two columns (and the mixed-case base58 group id, `parent_id` and the `group_id` columns that join to it) use the NO PAD `utf8mb4_0900_bin` collation (MySQL 8.0.17+), so trailing spaces count too. Values that differ only by case are different groups, so an IdP that pushes `Eng` and `eng` is not rejected. The `search` filter stays case-insensitive and matches `%` and `_` literally. A connection group must have a `connection_id` and any other group must not (400 otherwise). `group_roles.organization_id` follows `user_roles`: `''` is a tenant-level assignment, `'<org>'` applies only in that organization. Removing a group removes its memberships and role assignments in the same atomic write, also inside `data.transaction` (kysely runs it behind a savepoint there). `groups.createWithMembers` and `groups.updateWithMembers` write a group and its membership changes as one atomic write on every engine, including D1, where `data.transaction` is not atomic and drizzle sends a single batch instead; a rename that conflicts (409) leaves the members untouched. The aws adapter does not implement groups yet.
