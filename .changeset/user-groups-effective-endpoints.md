---
"authhero": minor
"@authhero/adapter-interfaces": minor
"@authhero/drizzle": patch
"@authhero/kysely-adapter": patch
---

Effective permissions and roles of a user (#1883 phase 2, AuthHero extensions):

- `GET /api/v2/users/{id}/effective-permissions` lists the permissions a token for the user would carry (direct permissions, permissions of direct roles, and permissions of roles assigned to the user's groups and their ancestor groups), each with every source: `{ type: "direct" }` or `{ type: "role", role_id, group_id?, depth? }`. Filters: `audience` (exact, case-sensitive) and `organization_id` (adds that organization's assignments, as in an organization token). Ordered by `resource_server_identifier`, then `permission_name`, with `from`/`take` checkpoint pagination. Scope `read:users`.
- `GET /api/v2/users/{id}/effective-roles` lists the roles that apply to the user, each with its sources: `{ type: "direct" }` or `{ type: "group", group_id, depth }`. Same filters; `audience` keeps roles that grant at least one permission on it. Ordered by `name`, then `id`.
- `userGroups.listEffectivePermissions` accepts a missing `audience` and then returns every resource server's permissions.
