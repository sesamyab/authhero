---
"@authhero/adapter-interfaces": minor
"@authhero/drizzle": minor
"@authhero/kysely-adapter": minor
---

Add storage for user groups (#1883): the `groups`, `user_groups` and `group_roles` tables, the `Group` / `UserGroup` / `GroupRole` schemas, and optional `groups`, `userGroups` and `groupRoles` adapters on `DataAdapters`, implemented by drizzle (migration `0031_groups`) and kysely (migration `2026-12-11T12:00:00_groups`).

Group ids follow Auth0's `grp_` format. Names are unique per connection (tenant groups share connection `''`), and so are external ids. Both compare exactly (case- and accent-sensitive) on every engine; on MySQL the two columns use `utf8mb4_bin`. Values that differ only by case are different groups, so an IdP that pushes `Eng` and `eng` is not rejected. Search (`q`) stays case-insensitive. `group_roles.organization_id` follows `user_roles`: `''` is a tenant-level assignment, `'<org>'` applies only in that organization. Removing a group removes its memberships and role assignments in the same atomic write. The aws adapter does not implement groups yet.
