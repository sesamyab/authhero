---
title: RBAC, Scopes & Permissions
description: How role-based access control works in AuthHero — resource servers, scopes, roles, and permission resolution.
---

# RBAC, Scopes & Permissions

AuthHero provides Role-Based Access Control (RBAC) through resource servers, scopes, roles, and permissions. This model is compatible with Auth0's RBAC system.

## Resource Servers

Resource servers represent your APIs. Each defines an identifier (audience) and the scopes available:

```json
{
  "identifier": "https://api.example.com",
  "scopes": [
    { "value": "read:users", "description": "Read user data" },
    { "value": "write:users", "description": "Modify user data" },
    { "value": "impersonate", "description": "Impersonate other users" }
  ],
  "options": {
    "enforce_policies": true,
    "token_dialect": "access_token"
  }
}
```

### RBAC Configuration

- `enforce_policies: true` — Enables RBAC; only granted scopes appear in tokens
- `enforce_policies: false` — All requested scopes are granted without checks
- `token_dialect: "access_token"` — Permissions appear as scopes
- `token_dialect: "access_token_authz"` — Permissions appear in a separate `permissions` array

## Scopes

There are two types of scopes:

### OIDC Scopes (Always Granted)

| Scope | Claims Returned |
|-------|----------------|
| `openid` | `sub` |
| `profile` | `name`, `given_name`, `family_name`, `nickname`, `picture` |
| `email` | `email`, `email_verified` |

### Custom API Scopes

Defined on resource servers. Follow the `action:resource` convention:

```
read:users
write:users
delete:users
admin:billing
```

### Scope Behavior with RBAC Enabled

| Scope Type | Behavior |
|------------|----------|
| OIDC scopes | Always granted |
| Defined on resource server | Only granted if user has permission |
| NOT defined on resource server | Always granted (pass-through) |

This lets you define only the sensitive scopes that need restriction while letting general-purpose scopes pass through.

## Roles

Roles group permissions. Assign roles to users globally or per-organization:

```http
POST /api/v2/roles
{ "name": "Editor", "description": "Can edit content" }

POST /api/v2/roles/{roleId}/permissions
{ "permissions": [
    { "resource_server_identifier": "https://api.example.com", "permission_name": "read:posts" },
    { "resource_server_identifier": "https://api.example.com", "permission_name": "write:posts" }
] }

POST /api/v2/users/{userId}/roles
{ "roles": ["{roleId}"] }
```

### Organization-Specific Roles

```http
POST /api/v2/organizations/{orgId}/members/{userId}/roles
{ "roles": ["{roleId}"] }
```

These permissions only apply when the user authenticates with that organization's context and may get tokens for it: as a member, or as a user allowed into every organization (see [Access to every organization](/entities/identity/organizations#access-to-every-organization)). Such a user gets their grants scoped to the organization without joining it, so an organization-scoped permission is not proof of membership.

### Group Roles

Roles can also be assigned to a group. Every member of the group then holds
the role, under the same rule as a role assigned to the user directly:

```http
# Tenant-level: applies in every token of every member
POST /api/v2/groups/{groupId}/roles
{ "roles": ["{roleId}"] }

# Organization-level: applies only in that organization's tokens
POST /api/v2/organizations/{orgId}/groups/{groupId}/roles
{ "roles": ["{roleId}"] }
```

## Permission Resolution

When generating an access token, permissions are resolved from:

1. **Direct user permissions**
2. **Role permissions**: roles assigned to the user directly, roles assigned to groups the user is a member of, and roles assigned to every group those groups are nested in

The final token contains the union of all sources. To see the result for a
user, and which assignment grants each permission, call
`GET /api/v2/users/{id}/effective-permissions` (an AuthHero extension; see
[Effective permissions](../features/user-groups.md#effective-permissions)).

An API can cap the number of permissions in a token with
`options.max_permissions_in_token`. Above the cap the token carries a `roles`
claim instead of `permissions`; see
[Token size cap](../features/user-groups.md#token-size-cap).

See [User Groups](../features/user-groups.md) for managing groups and how
their roles reach tokens and Actions, and
[Groups & Effective RBAC](../architecture/groups-and-rbac.md) for how the
resolution works.

### Tenant-level and organization-level grants

Every grant (a direct permission, a role assigned to the user, or a role
assigned to one of the user's groups) is either **tenant-level** or tied to
**one organization**:

| Grant                     | Token without an organization | Token for organization A                     | Token for organization B |
| ------------------------- | ----------------------------- | -------------------------------------------- | ------------------------ |
| Tenant-level              | Included                      | Included                                     | Included                 |
| Scoped to organization A  | Not included                  | Included, if the user may access A ¹          | Not included             |

- A **tenant-level** grant applies in every context, including organization
  tokens.
- An **organization-scoped** grant applies only in tokens for that
  organization, and only when the user is a member of it (or may access every
  organization, see
  [Access to every organization](/entities/identity/organizations#access-to-every-organization)).
  Organization tokens already require that.
- The rule is the same for direct permissions, direct roles and group roles.

¹ A member of A, or a user allowed into every organization. Such a user gets
their organization-A grants (for example through a group) in A's tokens and
in `event.authorization.roles` without being a member, so an organization
grant is not proof of membership.

::: info Differences from Auth0
Auth0's documentation is ambiguous about whether permissions and roles
assigned **directly to a user at tenant level** are included in organization
tokens. AuthHero includes them, for direct grants and group grants alike. If
your APIs assume that an organization token carries only that organization's
grants, keep tenant-level assignments to what a user may do in every
organization, or check the `org_id` claim in your API.
:::

### Roles in post-login Actions

Post-login Actions see the roles a login's permissions are drawn from in
`event.authorization.roles`: tenant-level roles plus, for an organization
login, that organization's roles, assigned directly or through groups. The
list doesn't depend on the audience; the token only gets the permissions of
those roles that are for the requested API. `event.authorization.role_assignments` (an AuthHero extension) says
where each one comes from. See
[`event.authorization`](/features/actions#event-authorization-in-post-login-actions).

## Best Practices

1. **Define only restricted scopes** — Only scopes needing RBAC enforcement need to be on the resource server
2. **Use roles, not direct permissions** — Easier to manage at scale
3. **Principle of least privilege** — Grant minimum needed permissions
4. **Use organization context for B2B** — Always include `organization` parameter
5. **Validate `org_id` in your API** — Verify the claim matches the requested resource
