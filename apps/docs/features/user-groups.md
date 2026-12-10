---
title: User Groups
description: Group users, assign roles to the group, and let every member inherit them in tokens and Actions. Follows Auth0's Groups API, with a few documented extensions.
---

# User Groups

A group is a set of users. Roles assigned to a group are inherited by every member: they appear in the members' access tokens and in `event.authorization.roles` in Actions, alongside the roles assigned to each user directly.

AuthHero follows Auth0's Groups Management API. Groups belong to the tenant; a role assignment on a group is either tenant-level or tied to one organization, exactly like a role assigned to a user.

## Group types

| `type`         | Created by                                            | Members managed by                 |
| -------------- | ----------------------------------------------------- | ---------------------------------- |
| `connection`   | The connection's SCIM client (`POST /Groups`)         | SCIM (Okta, Microsoft Entra ID, …) |
| `tenant`       | `POST /api/v2/groups` or the admin UI (AuthHero only) | The Management API or the admin UI |
| `organization` | Reserved by Auth0's schema, not used                  | –                                  |

Connection groups are provisioned over [SCIM](./scim-provisioning.md) on an enterprise connection. Their name, external id and members belong to the identity provider: the Management API refuses to change them (`400`), and the admin UI shows them read-only. Their roles and description are managed in AuthHero, since SCIM has no notion of roles.

Group names are 1–128 printable ASCII characters, unique among the groups of a connection (or among tenant groups). Names and external ids compare exactly on every database: `Eng` and `eng` are two different groups, and the `name` and `external_id` filters match exactly. `search` is case-insensitive.

## How group roles reach tokens

When a token is issued, AuthHero resolves the user's roles in one query: roles assigned to the user, plus roles assigned to every group the user is a direct member of. Permissions of those roles for the requested audience end up in the token's `permissions` claim (with RBAC enabled on the API), just as for direct roles.

The scope rule is the same for direct and group assignments:

- A **tenant-level** assignment applies to every token of the user.
- An **organization** assignment applies only to tokens issued for that organization, and never to tokens for another organization or without one.
- A user must be a **member of the organization** to get a token for it, unless they may access every organization (see [Access to every organization](../entities/identity/organizations.md#access-to-every-organization)). Being in a group that has a role in an organization does not make the user a member of it, and such a user gets the group's roles in that organization without joining it, so an organization role is not proof of membership.

See [Permission Resolution](../security/rbac.md#permission-resolution) for the full rule.

Changes to groups and their roles apply to the next token issued; existing tokens keep their claims until they expire or are refreshed.

## Group roles in Actions

In a post-login Action, `event.authorization.roles` lists the names of the user's roles in the login's scope, whether assigned directly or through a group: the **tenant-level** roles and, for an organization login, that **organization's** roles. These are the roles the login's tokens draw permissions from. The list doesn't depend on the audience: a role whose permissions are all for another API is listed but adds nothing to the token.

`event.authorization.role_assignments` (an AuthHero extension) lists each assignment with its `source` (`direct` or `group`) and `group_id`, so an Action can tell which roles come from a group. See [`event.authorization`](./actions.md#event-authorization-in-post-login-actions).

```js
exports.onExecutePostLogin = async (event, api) => {
  if (event.authorization?.roles.includes("support-agent")) {
    api.accessToken.setCustomClaim("https://example.com/support", true);
  }
};
```

## Management API

| Method   | Path                                                 | Scope                                     | Notes                                                    |
| -------- | ---------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------- |
| `GET`    | `/api/v2/groups`                                     | `read:groups`                             | Filters `connection_id`, `name`, `external_id`, `search` |
| `POST`   | `/api/v2/groups`                                     | `create:groups`                           | **Extension.** Creates a `tenant` group                  |
| `GET`    | `/api/v2/groups/{id}`                                | `read:groups`                             |                                                          |
| `PATCH`  | `/api/v2/groups/{id}`                                | `update:groups`                           | **Extension.** Name and external id: tenant groups only  |
| `DELETE` | `/api/v2/groups/{id}`                                | `delete:groups`                           | Removes memberships and role assignments too             |
| `GET`    | `/api/v2/groups/{id}/members`                        | `read:group_members`                      |                                                          |
| `POST`   | `/api/v2/groups/{id}/members`                        | `create:group_members`                    | **Extension.** 1–100 user ids, tenant groups only        |
| `DELETE` | `/api/v2/groups/{id}/members`                        | `delete:group_members`                    | **Extension.** 1–100 user ids, tenant groups only        |
| `GET`    | `/api/v2/groups/{id}/roles`                          | `read:group_roles`                        | Tenant-level roles                                       |
| `POST`   | `/api/v2/groups/{id}/roles`                          | `create:group_roles`                      | 1–10 role ids                                            |
| `DELETE` | `/api/v2/groups/{id}/roles`                          | `delete:group_roles`                      | 1–10 role ids                                            |
| `GET`    | `/api/v2/users/{id}/groups`                          | `read:groups`                             | Groups the user is a direct member of                    |
| `GET`    | `/api/v2/roles/{id}/groups`                          | `read:group_roles`                        | Groups with the role at tenant level                     |
| `GET`    | `/api/v2/organizations/{id}/groups`                  | `read:organization_groups`                |                                                          |
| `GET`    | `/api/v2/organizations/{id}/groups/{group_id}/roles` | `read:organization_group_roles`           | The group's roles in this organization                   |
| `POST`   | `/api/v2/organizations/{id}/groups/{group_id}/roles` | `create:organization_group_roles`         | 1–10 role ids                                            |
| `DELETE` | `/api/v2/organizations/{id}/groups/{group_id}/roles` | `delete:organization_group_roles`         | 1–10 role ids                                            |
| `GET`    | `/api/v2/organizations/{id}/roles/{role_id}/groups`  | `read:organization_groups` + `read:roles` |                                                          |

`GET /groups` and `GET /users/{id}/groups` page with `page`/`per_page` (with `include_totals`) or with checkpoints (`from`/`take`); the other lists page with checkpoints only. `take` and `per_page` are 1–100. Errors use Auth0's bodies, for example `404` with `errorCode: "inexistent_group"`.

Existing endpoints keep their direct-only meaning: `GET /users/{id}/roles` and `GET /roles/{id}/users` list direct assignments, not roles inherited through groups.

### Creating a tenant group

Auth0 only creates groups through inbound SCIM. AuthHero also lets you create groups yourself, for teams that have no identity provider:

```http
POST /api/v2/groups
Content-Type: application/json

{ "name": "Support agents", "description": "First-line support" }
```

```http
POST /api/v2/groups/grp_7Hq2kL9mPzR4tW8x/members
Content-Type: application/json

{ "members": ["auth0|alice", "auth0|bob"] }
```

```http
POST /api/v2/groups/grp_7Hq2kL9mPzR4tW8x/roles
Content-Type: application/json

{ "roles": ["rol_support"] }
```

## Admin UI

**Identity → Groups** lists every group with its type and connection. A group's page has tabs for its details, its members (add and remove for tenant groups), and its roles per scope: pick _Tenant_ or an organization to see and change the roles assigned in that scope. The user page has a _Groups_ tab with the user's groups, and the role page a _Groups_ tab with the groups that hold the role at tenant level.

## Differences from Auth0

- **Tenant groups.** `POST /groups`, `PATCH /groups/{id}` and `POST`/`DELETE /groups/{id}/members` are AuthHero extensions. Auth0 creates and fills groups only through SCIM.
- **Roles in Actions.** `event.authorization.roles` includes roles inherited from groups, and an organization login's organization roles. Auth0 reportedly leaves group roles out. `event.authorization.role_assignments` is an AuthHero extension.
- **Organization tokens and tenant-level direct permissions.** A token for an organization includes the user's tenant-level direct permissions as well as that organization's.
- **No totals limits.** Auth0 documents only the per-request limits (1–10 role ids per request), which AuthHero enforces. No per-group or per-tenant totals are enforced.
- **Only token issuance uses group roles.** Other authorization checks that look at a user's roles (organization access bypass, impersonation, the multi-tenancy tenant-admin check) still use direct assignments only.
- **No nesting.** Groups hold users only; a group cannot be a member of another group.
