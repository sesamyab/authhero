---
title: Groups & Effective RBAC
description: How user groups are stored, how nested groups are kept consistent, and how a user's effective roles and permissions are resolved for tokens, Actions and the effective-access endpoints.
---

# Groups & Effective RBAC

This page explains how user groups work inside AuthHero: the tables behind them, how the Drizzle and Kysely adapters keep nested groups consistent, and how a user's **effective** roles and permissions are put together from direct and inherited assignments. Read it if you are changing the resolver, writing an adapter, or need to know exactly what lands in a token.

The user-facing guides cover the rest:

- [User Groups](../features/user-groups.md): group types, the Management API, the admin UI.
- [RBAC, Scopes & Permissions](../security/rbac.md): resource servers, roles and the tenant-level/organization rule.
- [Actions: `event.authorization`](../features/actions.md#event-authorization-in-post-login-actions): roles in post-login Actions.
- [SCIM Provisioning](../features/scim-provisioning.md): connection groups provisioned by an identity provider.
- [Google Workspace Directory Sync](../features/directory-sync.md): connection groups fetched from Google.

## The model in one paragraph

A user holds a role **directly** (`user_roles`) or **through a group** (`group_roles`). Groups can be nested: a member of a group is also a member of every group above it and inherits those groups' roles. Every assignment, direct or on a group, has an organization scope: `""` for **tenant-level**, or one organization id. A token reads the tenant-level scope always, plus its own organization when it has one. Everything below (tokens, Actions, the effective-access endpoints) runs this one rule in one resolver.

## Storage

Groups add four tables. They exist in both the Drizzle (SQLite/D1) and Kysely (MySQL/SQLite) adapters with the same columns.

| Table           | Primary key                                       | Holds                                                                                                               |
| --------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `groups`        | `(tenant_id, id)`                                 | The group: `type`, `connection_id`, `name`, `external_id`, `description`, `metadata`, and `parent_id` for nesting   |
| `user_groups`   | `(tenant_id, user_id, group_id)`                  | Direct memberships. Only users: a nested group is a `parent_id`, never a row here                                   |
| `group_roles`   | `(tenant_id, group_id, role_id, organization_id)` | Roles assigned to a group. `organization_id` is `''` for a tenant-level assignment, the organization's id otherwise |
| `group_closure` | `(tenant_id, ancestor_id, descendant_id)`         | Transitive closure of `groups.parent_id`, with `depth`. One self-row (depth 0) per group                            |

```mermaid
erDiagram
    groups ||--o{ user_groups : "has members"
    groups ||--o{ group_roles : "holds roles"
    groups ||--o{ group_closure : "ancestor of"
    groups ||--o{ group_closure : "descendant of"
    groups |o--o{ groups : "parent_id"
    group_roles }o--|| roles : "role_id"
    user_groups }o--|| users : "user_id"
```

Details worth knowing:

- **Same shape as `user_roles`.** `group_roles.organization_id` uses the same `''`-means-tenant convention as `user_roles` and `user_permissions`, so a group role and a direct role follow one scope rule. Groups themselves belong to the tenant, not to an organization; only the role assignment is scoped.
- **Uniqueness.** `name` and `external_id` are unique per `(tenant_id, connection_id)`; tenant groups use `connection_id = ''`. They compare exactly: on MySQL the group's `id`, `name`, `external_id`, `connection_id` and `parent_id` columns (and the `group_id` columns that join to them) use the binary `utf8mb4_0900_bin` collation, so `Eng` and `eng`, or `grp_a…` and `grp_A…`, stay different.
- **`parent_id` is the source of truth.** `group_closure` is derived from it and only ever written by the groups adapter. Users never appear in the closure, so moving a group rewrites only the rows of the groups below it, however many members they have.
- **Depth limit.** A group may have at most `groupsMaxDepth` ancestors (`init({ groupsMaxDepth })`, default `DEFAULT_GROUP_MAX_DEPTH = 5`), so a tree has at most six levels. Only tenant groups can contain other groups; a connection group can be nested in a tenant group.
- **Dangling rows are ignored on read.** Every read joins `roles` and `groups`, so an assignment to a deleted role or group never reaches a token. Deleting a user removes their `user_groups` rows, deleting a tenant removes all four tables, and deleting a group removes its memberships, role assignments and closure rows in the same atomic write.

## Adapter contract

The contract lives in `@authhero/adapter-interfaces` (`adapters/Groups.ts`, `UserGroups.ts`, `GroupRoles.ts`). Everything about groups is **optional** on `DataAdapters`:

| Adapter method                            | When missing                                                                              |
| ----------------------------------------- | ----------------------------------------------------------------------------------------- |
| `groups`, `userGroups`, `groupRoles`      | All three are needed. Without them the group routes answer `501` and tokens ignore groups |
| `groups.setParent`, `groups.listChildren` | The nesting routes answer `501`; flat groups keep working                                 |
| `userGroups.listEffectiveRoles`           | Roles are resolved by listing per scope and per group (the fallback path below)           |
| `userGroups.listEffectivePermissions`     | Permissions are resolved with one `rolePermissions` read per distinct role                |

`listEffectivePermissions` sits on `userGroups` rather than `userPermissions` on purpose: the auth API caches `userPermissions` reads, and this read has to see a role or group change as soon as it is written. A change to groups or their roles therefore applies to the **next** token issued; tokens already issued keep their claims until they expire or are refreshed.

The AWS (DynamoDB) adapter doesn't implement groups yet.

## Atomic writes

Group writes span several rows (a group and its closure self-row, a group and its first members, a move that rewrites part of the closure), so each group adapter call is all-or-nothing. The two adapters get there differently because their databases do.

### Drizzle: `runAtomic` and `runAtomicWrites`

`packages/drizzle/src/adapters/atomic.ts` has two helpers, and every multi-statement group write goes through one of them. That is a property of the writes that call them, not of the adapter as a whole: `passwords.create`, for example, runs its update and insert as separate statements.

- **`runAtomic(db, statements)`**. On **D1** it calls `db.batch()`, which D1 runs as one atomic unit; interactive `BEGIN`/`COMMIT` is not atomic on D1. On **better-sqlite3** (Node, Docker, tests) it falls back to `BEGIN … COMMIT` on the single shared connection, queued behind any open transaction. Inside a `transaction()` callback it joins that transaction behind a `SAVEPOINT`, so a failed write rolls back on its own even if the caller catches the error and commits the rest.
- **`runAtomicWrites(db, statements)`**. The same guarantee, but on better-sqlite3 the transaction runs **synchronously** from `BEGIN` to `COMMIT`. `runAtomic` awaits each statement, and since direct single-statement writes from other requests are not queued, one of them could run inside the open `BEGIN` and be rolled back with it. `runAtomicWrites` never yields, so nothing else can land in its transaction. Group creation and tree changes use it; D1, single statements and transaction-bound adapters take the `runAtomic` path, which is already safe for them.

Nesting rules are enforced **inside** the batch, not by reading first. `groups.setParent` (in `group-tree.ts`) starts the batch with **guard statements**: each one inserts a row of `NULL`s into `group_closure` when its rule is broken (group missing, parent missing, parent inside the group's own subtree, too deep, already has a parent). The `NOT NULL` constraint then fails the batch and rolls everything back. Because D1 runs batches one at a time and every statement reads the current state, two concurrent moves can't together create a cycle. After a failed batch, `diagnoseMove` reads the state once to report which rule was broken (`404`, `400` or `409`). The closure's primary key is a second line of defence: nesting a group under its own descendant would link it to itself twice and collide with its self-row.

A move is then: delete the links between the moved subtree and its old ancestors, insert the cross product of the new parent's ancestors and the subtree (`depth = a.depth + d.depth + 1`), and update `groups.parent_id`, all in the same batch.

### Kysely: transactions and a tenant tree lock

Kysely has interactive transactions, so `packages/kysely/src/groups/` uses them directly:

- **`inTransaction`** opens a transaction, or, inside a caller's `data.transaction`, runs behind a savepoint. Savepoints of one transaction are queued so two concurrent writes from the same caller can't release or roll back each other's.
- **Tree lock.** Every tree change first runs `SELECT … FOR UPDATE` on the tenant row (MySQL only), so changes to one tenant's tree run one at a time and each sees the result of the one before. The reads the rules depend on are locking reads too, which see the latest committed rows rather than the transaction's snapshot.
- **Lock order.** Tenant row, then the `groups` rows a change touches, then `group_closure`, then (on removal) `user_groups` and `group_roles`. Flat group writes lock the group row first and never lock the tenant row or the closure, so the two can't deadlock.
- MySQL rejects a delete that selects from its own table, so ids are read under the lock and deleted by value. SQLite has a single writer and needs neither the lock nor locking reads.

Both adapters run the same conformance suite (`packages/adapter-interfaces/test-utils/group-tree-conformance.ts`).

## Effective role resolution

`packages/authhero/src/helpers/effective-authorization.ts` is the one place that decides which roles and permissions apply to a user. Tokens, post-login Actions and the effective-access endpoints all call it.

```mermaid
flowchart TD
    U(["User"]) --> D["user_roles<br/>direct roles"]
    U --> M["user_groups<br/>own groups, depth 0"]
    M --> C["group_closure<br/>ancestor groups, depth 1+"]
    M --> GR["group_roles"]
    C --> GR
    D --> S{"Scope filter<br/>organization_id is tenant-level<br/>or the token's organization"}
    GR --> S
    S --> R["Effective role assignments<br/>one row per path"]
    R --> P["role_permissions<br/>plus direct user_permissions"]
    P --> A{"Audience filter<br/>exact match"}
    A --> T["Token: permissions or scope<br/>or a roles claim above the cap"]
    R --> E["event.authorization.roles<br/>and role_assignments"]
    R --> X["GET /users/{id}/effective-roles"]
    P --> Y["GET /users/{id}/effective-permissions"]
```

### The scope rule

`tokenScopes(organizationId)` returns `[""]` without an organization and `["", organizationId]` with one. Every source (direct permissions, direct roles, group roles at any depth) is filtered with it, which gives these guarantees:

- A **tenant-level** grant applies in **every** context, including organization tokens. The older `inherit_global_permissions_in_organizations` tenant flag is no longer needed for this; it only still matters for the `admin:organizations` membership bypass.
- An **organization** grant applies only to tokens for that organization, never to another organization's or to tokens without one.
- Organization grants only count once the caller has passed the organization gate: `userCanAccessOrganization` (membership, or `access:all_organizations`) runs before resolution on the token path and in the post-login hook. A group role in an organization does **not** make the user a member of it.

### One statement, or the fallback

With `listEffectiveRoles` / `listEffectivePermissions`, the adapter resolves everything in **one SQL statement**. The user's groups come from a `UNION ALL` of the user's own groups (`user_groups`, depth 0) and their ancestors (`user_groups` joined to `group_closure` where `depth > 0`). Reading depth 0 from `user_groups` rather than the closure keeps a group that is missing its self-row (for example one written before the closure migration) working. That set is joined to `group_roles`, `groups` and `roles` (and `role_permissions` for permissions) under the scope filter, then `UNION ALL`ed with the direct assignments.

Adapters without those methods take the **fallback**: list direct roles per scope, walk each of the user's groups up through `groups.get` (a repeated id stops the walk, so a corrupt `parent_id` cycle can't loop), list each group's roles per scope, then read each **distinct** role's permissions once. Both paths return the same result; the drizzle benchmark (`pnpm --filter @authhero/drizzle bench:groups`, results under [User Groups — Performance](../features/user-groups.md#performance)) compares them and reports the statement count, which is what matters on D1, where each statement is a network round trip.

### Three resolvers for three callers

The rows come back **one per assignment path**: a role held directly and through a group, or through two groups, appears more than once. What each caller does with that differs:

| Resolver                      | Used by                               | Returns                                                                                                                                                                                                                                                       |
| ----------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resolveUserPermissionNames`  | Token issuance (hot path)             | **Distinct** permission names for one audience. With `listEffectivePermissions` the adapter returns one row per source and the names are deduplicated in code; the fallback reads each distinct role's permissions once and never expands them per assignment |
| `resolveUserRoles`            | Post-login Actions, `effective-roles` | One row per assignment, with `group_id` and `depth` for inherited ones                                                                                                                                                                                        |
| `resolveEffectivePermissions` | `effective-permissions`, roles claim  | One row per source (direct, or `role_id` + `group_id` + `depth`), optionally for one audience                                                                                                                                                                 |

Audiences compare **exactly**. An adapter on a case-insensitive collation may return rows stored under another spelling of the identifier, so the resolver filters them out again, keeping both paths identical.

`resolveLoginAuthorization` shapes `resolveUserRoles` for Actions (`toLoginAuthorization`): `roles` is the deduplicated, sorted list of names, and `role_assignments` keeps one entry per (organization, role, group). When the user reaches the same group through two memberships (a group and a group nested in it), the entry is kept once with the **nearest** depth.

### What still uses direct assignments only

Group roles reach tokens, Actions and the effective-access endpoints. Other authorization checks that look at a user's roles still read direct assignments only: the organization-access bypass (`access:all_organizations`, `admin:organizations`), impersonation and the multi-tenancy tenant-admin check. `GET /users/{id}/roles` and `GET /roles/{id}/users` also keep their Auth0 meaning and list direct assignments.

## Token claims

`calculateScopesAndPermissions` (`helpers/scopes-permissions.ts`) builds the user part of an access token. Groups touch it in three places:

1. **Permissions.** With RBAC on (`enforce_policies`, or any Management API audience), it calls `resolveUserPermissionNames` for the token's audience and organization, then keeps the names the resource server defines as scopes. With `access_token_authz` those go into `permissions`; with the default `access_token` dialect the requested ones go into `scope`. Only `permissions` is limited to the resource server's catalogue. Unless the tenant sets `restrict_undefined_scopes`, a requested scope the resource server doesn't define passes through into `scope` under either dialect, whether or not the user holds anything for it (Auth0's behaviour). On Management API audiences such a scope is kept only when the user holds it. An API that authorizes from `scope` should define every scope it checks, or the tenant should turn on `restrict_undefined_scopes`.
2. **`groups` claim** (optional). When `resource_server.options.include_groups_claim` is on, or unset/`null` and the tenant's `flags.include_groups_claim` is on, the token gets a `groups` claim ([RFC 9068 §2.2.3.1](https://www.rfc-editor.org/rfc/rfc9068#section-2.2.3.1)): the names of the user's groups **and** of every group they are nested in, deduplicated and in ordinal order. It describes the user, so it is independent of RBAC, and since groups are tenant-wide it is the same for every organization. Off by default.
3. **Permission cap** (optional). `resource_server.options.max_permissions_in_token` caps the `permissions` claim for `access_token_authz`. Above the cap the token carries **no** `permissions` claim and a `roles` claim instead: the names of the user's effective roles that grant at least one of the allowed permissions on that audience (`resolveRolesClaim`). The API then reads the full list from `GET /users/{id}/effective-permissions`, called with the token's audience and organization and filtered to the resource server's scopes (see [Effective-access endpoints](#effective-access-endpoints)). `null` or unset means no cap.

The **Management API is exempt** from the cap. Its authentication middleware accepts a required permission from either the `permissions` or the `scope` claim, but never from a `roles` claim, so a capped token would lose its grants. For Management API audiences `max_permissions_in_token` is ignored. The resource server's `token_dialect` still decides which claim carries the grants. With `access_token_authz`, every held permission goes into `permissions`. With the default `access_token`, the requested scopes the user holds go into `scope` and the `permissions` claim is empty or absent (see below).

An **empty `permissions` list** is emitted differently per flow. Tokens from `/oauth/token`, including the authorization-code exchange, omit the claim. Tokens returned directly from `/authorize` (implicit and hybrid responses) and from silent authentication carry `"permissions": []`. This applies whenever no permission is granted: RBAC off, the `access_token` dialect, or a user without permissions on the API. Consumers should check for a non-empty list rather than for the claim's presence. Above the cap the claim is always absent, since `roles` replaces it.

`groups` and `roles` are not reserved claims: an Action can still set them on resource servers that leave both features off. When AuthHero emits one of them, its value wins over the Action's.

## Effective-access endpoints

Two read-only **AuthHero extensions** list a user's effective **assignments** and where each one comes from (`routes/management-api/user-effective-authorization.ts`). They report assignment data, not a reconstruction of a token's claims:

| Endpoint                                       | Returns                                                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /api/v2/users/{id}/effective-permissions` | Each permission once, with every `source`: `{type: "direct"}` or `{type: "role", role_id, group_id?, depth?}` |
| `GET /api/v2/users/{id}/effective-roles`       | Each role once, with every `source`: `{type: "direct"}` or `{type: "group", group_id, depth}`                 |

Both take `audience` (exact match; on `effective-roles` it keeps only roles that grant at least one permission on that API), `organization_id` (adds that organization's assignments, as in a token issued for it; membership is **not** checked), and checkpoint pagination (`from`/`take`). They need `read:users`, like the other user reads.

They share the token path's resolution of assignments: the same sources, scope rule and exact audience match. Token issuance then applies filters these endpoints don't, so a permission listed here can be missing from a token:

- **Resource-server scopes.** A token's `permissions` claim only carries names the resource server defines in its `scopes`. A stored permission whose name isn't defined there is listed by `effective-permissions`, but never appears in `permissions`. The `scope` claim is no such allowlist: an undefined requested scope can pass through into it without any assignment (see [Token claims](#token-claims)).
- **RBAC and dialect.** With RBAC off the token's `permissions` claim is empty or absent, depending on the flow (see [Token claims](#token-claims)), and the requested scopes are echoed into `scope`. With the default `access_token` dialect the `permissions` claim is empty or absent in the same way: the requested defined scopes the user holds go into `scope`, next to any undefined requested scopes that pass through.
- **Organization access.** Token issuance refuses an organization the user may not access (`userCanAccessOrganization`). These endpoints don't check membership, so `organization_id` lists that organization's assignments either way.
- **No audience.** Without `audience`, the endpoints return permissions for every API.

An API that uses `effective-permissions` as the fallback for a capped token (one with a `roles` claim and no `permissions`) must therefore:

1. Call it with the token's own context: `audience` = the token's `aud`, and `organization_id` = the token's `org_id` (or no `organization_id` for a token without one). Read every page: the endpoint returns 50 entries by default (`take` up to 100) and a `next` cursor while more remain, so follow `next` (as `from`), keeping the same `audience` and `organization_id`, until it is absent. Filter only the complete list.
2. Accept only permissions the resource server defines as scopes, the same filter token issuance applies. The token's `roles` claim is built from the filtered list, so it never names a role for an undefined permission.
3. For an organization token, check that the user may still access that organization. The endpoint doesn't enforce this. A user who has left the organization can still hold an organization-scoped assignment, for example through a group, and the endpoint keeps returning it. Token issuance would refuse a fresh token at `userCanAccessOrganization`. Membership can be checked with `GET /api/v2/users/{id}/organizations`; a user with the global `access:all_organizations` permission (or `admin:organizations` with the tenant flag `inherit_global_permissions_in_organizations`) may access every organization without membership. See [Access to every organization](/entities/identity/organizations#access-to-every-organization).

Read this way, the result matches what an uncapped token would carry in `permissions` if it were issued now, **provided** the user is still eligible for the token's organization. Without step 3 that equivalence doesn't hold for organization tokens. Because the endpoint is read at request time, group and role changes made after the token was issued, including newly granted or revoked permissions, apply to an existing capped token as soon as the API reads the endpoint again. An uncapped token keeps the permissions in its claims until it expires or is refreshed.

## Roles in post-login Actions

The post-login event is built in `hooks/post-user-login.ts`. It resolves the login's organization, passes it through `userCanAccessOrganization`, then calls `resolveLoginAuthorization`, the same code and scope rule the login's tokens use:

- `event.authorization.roles` is Auth0's shape: names of the user's **effective** roles in the login's scope (tenant-level, plus the login organization's), direct and inherited, at any depth. It is **audience-independent**: a role whose permissions are all for another API is listed, but adds nothing to the token.
- `event.authorization.role_assignments` is an **AuthHero extension**: one entry per assignment with `source` (`direct`/`group`), `group_id` (the group that holds the role, which can be an ancestor) and `depth`.

A resolution error is logged and leaves both lists empty rather than failing the login. See [`event.authorization`](../features/actions.md#event-authorization-in-post-login-actions) for the shape.

## SCIM groups

Connection groups are created and filled by an identity provider over SCIM `/Groups` on an enterprise connection (`type: "connection"`, `connection_id` set). SCIM owns their name, external id and members; the Management API refuses to change those (`400`), but roles and description are managed in AuthHero because SCIM has no roles. SCIM members are users of the same connection only: SCIM can't nest groups. A connection group can still be nested **in a tenant group** through the Management API, which is how an IdP-managed team inherits roles from a broader AuthHero group.

Large membership changes are staged as a durable tenant operation and applied in chunks; small ones are written inline with `updateWithMembers`, one atomic write for the attributes and the members. See [SCIM Provisioning — Groups](../features/scim-provisioning.md#groups).

## Admin UI

**Identity → Groups** in the admin UI lists groups. A group's page has tabs for its details, members (editable for tenant groups), roles per scope (_Tenant_ or an organization) and _Nesting_ (its parent, and for tenant groups its child groups). The user page has a _Groups_ tab and an _Effective access_ tab, which reads the effective-access endpoints per API and organization. The role page has a _Groups_ tab. The groups claim and the permission cap are on an API's _RBAC_ tab, and the tenant default for the groups claim is under **Settings → Feature flags**. The admin UI only calls the Management API, so everything here also works without it. See [User Groups — Admin UI](../features/user-groups.md#admin-ui).

## Where AuthHero goes beyond Auth0

Auth0's Groups API creates groups only through inbound SCIM, has no nesting and leaves group roles out of `event.authorization.roles`. AuthHero follows its API and adds:

| Extension                                                      | Where                                                                               |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Tenant groups created and filled through the Management API    | `POST /groups`, `PATCH /groups/{id}`, `POST/DELETE /groups/{id}/members`            |
| Nested groups (`parent_id`, `member_type: "group"`)            | `PATCH /groups/{id}`, group ids in `/groups/{id}/members`, `DELETE ?recursive=true` |
| Group roles (at any depth) in `event.authorization.roles`      | Post-login Actions                                                                  |
| `event.authorization.role_assignments` with `group_id`/`depth` | Post-login Actions                                                                  |
| Effective-access endpoints                                     | `GET /users/{id}/effective-permissions`, `/effective-roles`                         |
| `groups` claim and permission cap with `roles` fallback        | Resource server options, tenant flag                                                |

## Code map

```text
packages/adapter-interfaces/src/
├── adapters/Groups.ts, UserGroups.ts, GroupRoles.ts   # contract
└── types/Group.ts                                      # Group, DEFAULT_GROUP_MAX_DEPTH

packages/adapter-interfaces/test-utils/
└── group-tree-conformance.ts                           # shared nesting tests

packages/drizzle/src/
├── schema/sqlite/groups.ts                             # four tables
├── adapters/groups.ts                                  # CRUD + effective reads
├── adapters/group-tree.ts                              # setParent/remove with guards
└── adapters/atomic.ts                                  # runAtomic / runAtomicWrites

packages/drizzle/bench/
└── group-resolution.bench.ts                           # one statement vs fallback

packages/kysely/src/groups/
├── index.ts                                            # CRUD, inTransaction, effective reads
└── tree.ts                                             # tenant tree lock + closure writes

packages/authhero/src/
├── helpers/effective-authorization.ts                  # the resolver
├── helpers/scopes-permissions.ts                       # token claims, org gate
├── hooks/post-user-login.ts                            # event.authorization
├── routes/management-api/groups.ts                     # groups + nesting routes
└── routes/management-api/user-effective-authorization.ts
```
