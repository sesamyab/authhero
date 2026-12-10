---
"authhero": minor
"@authhero/adapter-interfaces": minor
---

Groups and roles claims in user access tokens (#1883 phase 2, AuthHero extensions):

- `resource_servers.options.include_groups_claim` adds a `groups` claim (RFC 9068 §2.2.3.1) with the names of the user's groups and of every group they are nested in, deduplicated and sorted. Unset falls back to the new tenant flag `flags.include_groups_claim`; off by default. Independent of RBAC.
- `resource_servers.options.max_permissions_in_token` caps the `permissions` claim (with `token_dialect: access_token_authz`). Above the cap the token has no `permissions` claim and carries a `roles` claim with the names of the roles behind those permissions; direct user permissions are then only visible through `GET /api/v2/users/{id}/effective-permissions`. Ignored for the Management API audience. Unset means no cap.
- Neither claim name is reserved: hooks can still set `groups` / `roles` on resource servers that leave these features off. When AuthHero emits them, its value wins.
