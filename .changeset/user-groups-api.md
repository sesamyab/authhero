---
"@authhero/adapter-interfaces": minor
"@authhero/drizzle": minor
"@authhero/kysely-adapter": minor
"authhero": minor
---

Add the user groups Management API and group roles in tokens (#1883).

- Auth0's group endpoints: `GET /groups`, `GET|PATCH|DELETE /groups/{id}`, `GET /groups/{id}/members`, `GET|POST|DELETE /groups/{id}/roles`, `GET /users/{id}/groups`, `GET /roles/{id}/groups`, `GET /organizations/{id}/groups`, `GET|POST|DELETE /organizations/{id}/groups/{group_id}/roles` and `GET /organizations/{id}/roles/{role_id}/groups`, with Auth0's scopes and `from`/`take` pagination. AuthHero extensions: `POST /groups` (creates `type: "tenant"` groups), `PATCH /groups/{id}` and `POST|DELETE /groups/{id}/members` for tenant groups. The routes answer 501 when the data adapter has no groups.
- New management scopes are seeded: `read|create|update|delete:groups`, `read|create|delete:group_members`, `read|create|delete:group_roles`, `read:organization_groups` and `read|create|delete:organization_group_roles`.
- Token issuance resolves permissions in one statement (`userGroups.listEffectivePermissions`) instead of one `rolePermissions.list` per role. Group roles follow the scope rule of direct roles: tenant-level roles always, organization roles only in that organization's tokens. Org tokens still require membership.
- Organization tokens now also carry the user's tenant-level direct permissions, the same rule as for roles.
- `event.authorization.roles` lists tenant-level roles inherited from groups as well as direct ones.
