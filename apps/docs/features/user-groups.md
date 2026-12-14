---
title: User Groups
description: Group users, nest groups, assign roles to a group, and let every member inherit them in tokens and Actions. Follows Auth0's Groups API, with documented extensions.
---

# User Groups

A group is a set of users. Roles assigned to a group are inherited by every member: they appear in the members' access tokens and in `event.authorization.roles` in Actions, alongside the roles assigned to each user directly. Groups can be nested: members of a group also inherit the roles of every group above it.

AuthHero follows Auth0's Groups Management API. Groups belong to the tenant; a role assignment on a group is either tenant-level or tied to one organization, exactly like a role assigned to a user.

## Group types

| `type`         | Created by                                            | Members managed by                 |
| -------------- | ----------------------------------------------------- | ---------------------------------- |
| `connection`   | The connection's SCIM client, or directory sync       | The identity provider              |
| `tenant`       | `POST /api/v2/groups` or the admin UI (AuthHero only) | The Management API or the admin UI |
| `organization` | Reserved by Auth0's schema, not used                  | –                                  |

Connection groups are provisioned on an enterprise connection, over [SCIM](./scim-provisioning.md) or by [Google Workspace directory sync](./directory-sync.md). Their name, external id and members belong to the identity provider: the Management API refuses to change them (`400`), and the admin UI shows them read-only. Their roles and description are managed in AuthHero, since the identity provider has no notion of them.

Group names are 1–128 printable Unicode characters, unique among the groups of a connection (or among tenant groups). Names and external ids compare exactly on every database: `Eng` and `eng` are two different groups, and the `name` and `external_id` filters match exactly. `search` is case-insensitive for ASCII letters on every database; on SQLite and D1 a non-ASCII letter matches only its own case.

### Group names

_Differs from Auth0._ Auth0 allows only printable ASCII in group names. AuthHero accepts any printable Unicode, so `Säljare`, `営業` and `🚀 Launch` are valid names, through SCIM and the Management API alike. Such a group cannot be moved to Auth0 as it is: rename it to ASCII first. Every name Auth0 accepts is accepted here.

- **Length** is 1–128 characters, or up to 150 for a group from [Google Workspace directory sync](./directory-sync.md), counted in Unicode code points: an emoji or a Japanese character counts as one, as in the database column. A flag or a family emoji is several code points.
- **Rejected** with `400`: control characters (including tab and line breaks), the Unicode line and paragraph separators, unpaired surrogates, and invisible format characters. These include the bidi overrides and isolates (U+202A–U+202E, U+2066–U+2069), which make a name display in a different order than it is stored, and the zero-width space, soft hyphen and byte-order mark, which make two names look the same.
- **Allowed** among the format characters: the zero-width joiner and non-joiner (U+200D, U+200C), which emoji sequences and scripts such as Persian and Hindi need, and the tag characters of subdivision flag emoji.
- **Stored exactly as sent.** AuthHero doesn't trim, case-fold or normalize a name, and returns it byte for byte, because a SCIM client compares the `displayName` it reads back with the one it sent. Uniqueness compares the stored spelling, so `ä` written as one character (U+00E4) and as `a` plus a combining diaeresis (U+0308) are two different names that look the same. Identity providers send the composed form, so this rarely matters; spaces and look-alike letters from other scripts are not checked either.

## Nested groups

_AuthHero extension. Auth0 groups cannot be nested._

A group can sit inside one other group, its **parent**. Roles flow down: a member of _Backend_, nested in _Engineering_, nested in _Company_, gets the roles of all three groups. Membership does not flow up: members of _Backend_ are not listed as members of _Engineering_.

- Only **tenant** groups can contain groups. A connection group can be nested in a tenant group, which is how you give an identity provider's group the roles of a wider team. SCIM still manages only the user members of a connection group and never changes nesting.
- A group has at most one parent. Moving a group moves everything below it.
- Cycles are refused (`400`), and so is a tree deeper than the limit: by default a group can have at most 5 groups above it. Set the limit with `init({ groupsMaxDepth })`.
- A group with child groups cannot be deleted (`409`) unless you pass `?recursive=true`, which deletes the whole subtree with its memberships and role assignments.

Nest a group by adding it as a member of its new parent, or by setting `parent_id`:

```http
POST /api/v2/groups/grp_engineering/members
Content-Type: application/json

{ "members": ["grp_backend"] }
```

```http
PATCH /api/v2/groups/grp_backend
Content-Type: application/json

{ "parent_id": "grp_platform" }
```

Adding a group that already has a parent answers `409`; move it with `PATCH` instead. `{ "parent_id": null }`, or `DELETE /groups/{parent}/members` with the child's id, moves a group back to the top level. Group ids start with `grp_` and user ids always contain `|`, so one `members` list can hold both.

`GET /groups/{id}/members` lists child groups first, then users. A child group appears in Auth0's member shape, `{ "id": "grp_…", "member_type": "group", "type": "tenant", "created_at": "…" }`, where `type` (and `connection_id`) describe that group and `created_at` is when that group was created; AuthHero does not record when a group was nested.

## How group roles reach tokens

When a token is issued, AuthHero resolves the user's roles in one query: roles assigned to the user, plus roles assigned to every group the user is a direct member of and to every group above those. Permissions of those roles for the requested audience end up in the token's `permissions` claim (with RBAC enabled on the API), just as for direct roles.

The scope rule is the same for direct and group assignments:

- A **tenant-level** assignment applies to every token of the user.
- An **organization** assignment applies only to tokens issued for that organization, and never to tokens for another organization or without one.
- A user must be a **member of the organization** to get a token for it, unless they may access every organization (see [Access to every organization](../entities/identity/organizations.md#access-to-every-organization)). Being in a group that has a role in an organization does not make the user a member of it, and such a user gets the group's roles in that organization without joining it, so an organization role is not proof of membership.

See [Permission Resolution](../security/rbac.md#permission-resolution) for the full rule.

Changes to groups and their roles apply to the next token issued; existing tokens keep their claims until they expire or are refreshed.

## Group roles in Actions

In a post-login Action, `event.authorization.roles` lists the names of the user's roles in the login's scope, whether assigned directly, through a group, or through a group that group is nested in: the **tenant-level** roles and, for an organization login, that **organization's** roles. These are the roles the login's tokens draw permissions from. The list doesn't depend on the audience: a role whose permissions are all for another API is listed but adds nothing to the token.

`event.authorization.role_assignments` (an AuthHero extension) lists each assignment with its `source` (`direct` or `group`), so an Action can tell which roles come from a group. For a group role, `group_id` is the group that holds the role, which may be an ancestor of the user's own group, and `depth` is how far above the user's group it is (`0` for the user's own group). See [`event.authorization`](./actions.md#event-authorization-in-post-login-actions).

```js
exports.onExecutePostLogin = async (event, api) => {
  if (event.authorization?.roles.includes("support-agent")) {
    api.accessToken.setCustomClaim("https://example.com/support", true);
  }
};
```

## Effective permissions

_AuthHero extension._ Two endpoints list a user's effective assignments, direct and inherited, and where each one comes from:

```http
GET /api/v2/users/auth0%7Calice/effective-permissions?audience=https://api.example.com
```

```json
{
  "permissions": [
    {
      "resource_server_identifier": "https://api.example.com",
      "permission_name": "read:reports",
      "sources": [
        { "type": "direct" },
        {
          "type": "role",
          "role_id": "rol_analyst",
          "group_id": "grp_engineering",
          "depth": 1
        }
      ]
    }
  ]
}
```

`GET /api/v2/users/{id}/effective-roles` returns `{ "roles": [{ "id", "name", "sources" }] }` the same way, with sources `{ "type": "direct" }` or `{ "type": "group", "group_id", "depth" }`.

- They resolve assignments with the same sources and scope rule as token issuance for the chosen audience and organization. They report assignment data, not token claims. A token also keeps only permissions the API defines as scopes, is refused for an organization the user may not access (these endpoints don't check that), can have `roles` instead of `permissions` above the [token size cap](#token-size-cap), and can have claims changed by an Action. See [Effective-access endpoints](../architecture/groups-and-rbac.md#effective-access-endpoints).
- `sources` lists every assignment that grants the item: `direct`, a `role` (for permissions), or a `group`. `group_id` is the group the role is assigned to and `depth` how far it sits above the user's own group (0 = a group the user is a member of, 1 = its parent).
- `audience` limits the result to one API, compared exactly. On `effective-roles` it keeps only roles that grant at least one permission on that API.
- `organization_id` adds that organization's assignments, as in a token issued for it. Without it, only tenant-level assignments apply. Organization membership is not checked, so you can see what a user would get before adding them.
- Both page with checkpoints (`from`/`take`, `take` 1–100, default 50) and need `read:users`. An unknown user or organization answers `404`.

The admin UI shows the same data on the user's _Effective access_ tab.

## Groups claim

_AuthHero extension._ An access token can carry a `groups` claim ([RFC 9068 §2.2.3.1](https://www.rfc-editor.org/rfc/rfc9068#section-2.2.3.1)) with the names of the user's groups and every group above them, deduplicated and sorted:

```json
{ "groups": ["Backend", "Company", "Engineering"] }
```

- Turn it on per API with `options.include_groups_claim: true`, or for every API of the tenant with the tenant flag `flags.include_groups_claim`. The API's value wins when it is set, so an API can opt out of a tenant-wide default with `false`; `null` clears it so it follows the tenant again.
- It is added to user access tokens only, not to client-credentials tokens or ID tokens, and does not depend on RBAC.
- Groups belong to the tenant, so the claim is the same for every organization.
- An Action can still set a custom `groups` claim; when the feature is on for the token, AuthHero's value replaces it.

## Token size cap

_AuthHero extension._ A user with many roles can push an access token past header size limits. `options.max_permissions_in_token` on an API caps the `permissions` claim (it applies with `token_dialect: access_token_authz`):

- At or below the cap, the token is unchanged.
- Above it, the token has **no** `permissions` claim. It carries a `roles` claim instead, with the names of the user's roles (direct and inherited, same organization rule) that grant permissions on the API. The API then reads the full list from `GET /api/v2/users/{id}/effective-permissions`: call it with the token's `aud` and `org_id`, read every page (follow `next`), accept only permissions the API defines as scopes, and for an organization token check that the user may still access the organization, since the endpoint doesn't check membership. Permissions assigned to the user directly have no role, so above the cap they are only visible there. Because the API reads the endpoint at request time, group and role changes, including newly granted or revoked permissions, apply to an existing capped token as soon as the API reads it again. Uncapped tokens keep the permissions in their claims until they expire or are refreshed.
- `null` removes the cap. The cap is never applied to the Management API: it accepts a permission from the `permissions` or the `scope` claim, but never from `roles`.

As with `groups`, AuthHero's `roles` value replaces a custom claim of the same name only when the cap is exceeded.

## Performance

Token issuance resolves permissions, including nested groups, in a single SQL statement. A benchmark on 100,000 users, 1,000 groups and nesting depth 5 (SQLite through the drizzle adapter, in memory) measured p50 0.90 ms and p95 1.23 ms per resolution, against 4.24 ms and 5.12 ms for resolving role by role. The `groups` claim adds about 0.7 ms (p50). That is fast enough that AuthHero does not cache resolved permissions: a change to a group, a membership or a role applies to the next token. See [`packages/drizzle/bench`](https://github.com/sesamyab/authhero/tree/main/packages/drizzle/bench) for the setup and full results.

## Upgrading an existing installation

The groups endpoints have their own scopes (`read:groups`, `create:group_members` and so on). A new installation has them. One that existed before groups did does not, and answers `Insufficient scope, expected any of: read:groups`. Add them right after the database migrations:

```typescript
await syncManagementApi(adapters, { tenantId: "control_plane" });
```

Then log out and in again: a token keeps the permissions it was issued with. See [Sync the Management API](/database/migration#after-an-upgrade-sync-the-management-api).

## Management API

| Method   | Path                                                 | Scope                                     | Notes                                                                                          |
| -------- | ---------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GET`    | `/api/v2/groups`                                     | `read:groups`                             | Filters `connection_id`, `name`, `external_id`, `search`                                       |
| `POST`   | `/api/v2/groups`                                     | `create:groups`                           | **Extension.** Creates a `tenant` group                                                        |
| `GET`    | `/api/v2/groups/{id}`                                | `read:groups`                             |                                                                                                |
| `PATCH`  | `/api/v2/groups/{id}`                                | `update:groups`                           | **Extension.** Name and external id: tenant groups only. `parent_id` moves the group           |
| `DELETE` | `/api/v2/groups/{id}`                                | `delete:groups`                           | Removes memberships and role assignments too. `409` with child groups unless `?recursive=true` |
| `GET`    | `/api/v2/groups/{id}/members`                        | `read:group_members`                      | Child groups first (**extension**), then users                                                 |
| `POST`   | `/api/v2/groups/{id}/members`                        | `create:group_members`                    | **Extension.** 1–100 user or group ids, tenant groups only                                     |
| `DELETE` | `/api/v2/groups/{id}/members`                        | `delete:group_members`                    | **Extension.** 1–100 user or group ids, tenant groups only                                     |
| `GET`    | `/api/v2/groups/{id}/roles`                          | `read:group_roles`                        | Tenant-level roles                                                                             |
| `POST`   | `/api/v2/groups/{id}/roles`                          | `create:group_roles`                      | 1–10 role ids                                                                                  |
| `DELETE` | `/api/v2/groups/{id}/roles`                          | `delete:group_roles`                      | 1–10 role ids                                                                                  |
| `GET`    | `/api/v2/users/{id}/groups`                          | `read:groups`                             | Groups the user is a direct member of                                                          |
| `GET`    | `/api/v2/users/{id}/effective-permissions`           | `read:users`                              | **Extension.** See [Effective permissions](#effective-permissions)                             |
| `GET`    | `/api/v2/users/{id}/effective-roles`                 | `read:users`                              | **Extension.** See [Effective permissions](#effective-permissions)                             |
| `GET`    | `/api/v2/roles/{id}/groups`                          | `read:group_roles`                        | Groups with the role at tenant level                                                           |
| `GET`    | `/api/v2/organizations/{id}/groups`                  | `read:organization_groups`                |                                                                                                |
| `GET`    | `/api/v2/organizations/{id}/groups/{group_id}/roles` | `read:organization_group_roles`           | The group's roles in this organization                                                         |
| `POST`   | `/api/v2/organizations/{id}/groups/{group_id}/roles` | `create:organization_group_roles`         | 1–10 role ids                                                                                  |
| `DELETE` | `/api/v2/organizations/{id}/groups/{group_id}/roles` | `delete:organization_group_roles`         | 1–10 role ids                                                                                  |
| `GET`    | `/api/v2/organizations/{id}/roles/{role_id}/groups`  | `read:organization_groups` + `read:roles` |                                                                                                |

`GET /groups` and `GET /users/{id}/groups` page with `page`/`per_page` (with `include_totals`) or with checkpoints (`from`/`take`); the other lists page with checkpoints only. `take` and `per_page` are 1–100. Errors use Auth0's bodies, for example `404` with `errorCode: "inexistent_group"`.

Existing endpoints keep their direct-only meaning: `GET /users/{id}/roles` and `GET /roles/{id}/users` list direct assignments, not roles inherited through groups. `GET /users/{id}/groups` lists the groups the user is a direct member of, not the groups above them. Use the effective endpoints for the inherited view.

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

**Identity → Groups** lists every group with its type and connection. A group's page has tabs for its details, its members (add and remove for tenant groups), its roles per scope (pick _Tenant_ or an organization to see and change the roles assigned in that scope), and _Nesting_: the parent group, with buttons to nest the group in another one or move it back to the top level, and for tenant groups the child groups, which you can add and remove. The user page has a _Groups_ tab with the user's groups and an _Effective access_ tab with every role and permission the user gets and where each comes from, per API and organization. The role page has a _Groups_ tab with the groups that hold the role at tenant level.

The groups claim and the token cap are on an API's _RBAC_ tab (_Groups claim_, _Maximum permissions in a token_); the tenant default for the groups claim is under **Settings → Feature flags**.

## Differences from Auth0

- **Tenant groups.** `POST /groups`, `PATCH /groups/{id}` and `POST`/`DELETE /groups/{id}/members` are AuthHero extensions. Auth0 creates and fills groups only through SCIM.
- **Roles in Actions.** `event.authorization.roles` includes roles inherited from groups, and an organization login's organization roles. Auth0 reportedly leaves group roles out. `event.authorization.role_assignments` is an AuthHero extension.
- **Organization tokens and tenant-level direct permissions.** A token for an organization includes the user's tenant-level direct permissions as well as that organization's.
- **No totals limits.** Auth0 documents only the per-request limits (1–10 role ids per request), which AuthHero enforces. No per-group or per-tenant totals are enforced.
- **Only token issuance, Actions and the effective endpoints use group roles.** Other authorization checks that look at a user's roles (organization access bypass, impersonation, the multi-tenancy tenant-admin check) still use direct assignments only.
- **Nesting.** Groups can contain groups, and roles flow down the tree. Auth0 groups hold users only.
- **Effective permissions.** `GET /users/{id}/effective-permissions` and `/effective-roles` have no Auth0 equivalent.
- **Groups claim and token cap.** `options.include_groups_claim`, `flags.include_groups_claim` and `options.max_permissions_in_token` are AuthHero options with no Auth0 counterpart. Both are off by default.
