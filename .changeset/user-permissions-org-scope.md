---
"@authhero/adapter-interfaces": patch
"@authhero/drizzle": patch
"@authhero/aws-adapter": patch
"authhero": patch
---

Make every adapter read the `organization_id` argument of `userPermissions.list` / `listCheckpoint` the same way as `userRoles.list`: `undefined` returns every scope, `""` tenant-level only, `"<id>"` that organization only (#1885).

- drizzle: `""` now filters to tenant-level permissions instead of returning every scope.
- aws: `undefined` now reads every scope for both `userPermissions` and `userRoles` (previously only the tenant-level partition). New writes are indexed under GSI1 per user; organization-scoped assignments written before this release show up in the every-scope read once they are written again.
- drizzle and aws: `userPermissions.create` falls back to `permission.organization_id` when no organization argument is given (as kysely already did), so tenant import keeps the scope.
- Tenant export writes `organization_id` on organization-scoped `user_roles` rows (read per scope: tenant-level plus each organization the user belongs to), and import restores it. Before, an organization role came back as a tenant-level role after export and import.
- Tokens without an organization, impersonation and page hooks now read tenant-level direct permissions only. Org tokens keep reading that organization's direct permissions.
