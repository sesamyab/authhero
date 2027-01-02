# @authhero/kysely-adapter

## 12.34.0

### Minor Changes

- 39d1bf9: Erasure block service (pilot, #1979): a permit whose holder is gone no longer holds up an erasure or the opening of a tenant.
  - `claimPermit` replaces `permitHolds`. A permit is claimed once, right before its result is handed over. Permits that were never claimed hold nothing back.
  - A claim that isn't given back still blocks. `settleClaim` records a person's decision about it, and `claims` lists them. Nothing is settled by time.
  - `ErasureStorage.subjects.raiseGenerations` raises a subject's generations, so writes that were approved earlier change nothing. An intent names the generation to reach, `confirmWritesFenced` checks it against what the tenant's current database answers, and `decide` and both confirmations require it. After a close it has to be confirmed again.
  - A Durable Object with existing state is upgraded when it starts. Permits it already holds count as claimed.

  **Breaking for code that uses `@authhero/cloudflare-adapter/erasure`:** `openPermit` takes a list of subjects with their generations, `closePermit` takes the claim id, `open` takes `installed_generation`, and `links_changing` is replaced by `writes_fenced`. **Breaking for code that implements `ErasureStorage`:** `subjects.raiseGenerations` is new.

  There is no database migration. Nothing in AuthHero uses the service yet, so nothing changes unless a host calls it.

- de5fdcd: Add `createErasureStorage(db)`, the storage for wrapped per-user keys and permanent erasure (#1979), for MySQL databases that several tenants share. The migration `2026-12-29T12:00:00_erasure_storage` creates five empty tables and locks no existing one. Nothing uses the storage yet: it is not part of the data adapters, and login, user deletion and the Management API are unchanged.
- 5e8ab0c: New indexes that let a deletion find a user's rows without reading the other rows of the tenant. Run the migrations before you upgrade to a version that deletes linked accounts with their primary user. Without the indexes everything works, but a deletion takes longer in a tenant with many users, and on MySQL it locks the tenant's external ids until it commits.
  - kysely: `2026-12-30T12:00:00_scim_external_ids_user_index` adds an index on `scim_external_ids (tenant_id, user_id)`. MySQL builds it online.
  - drizzle: `0039_user_deletion_indexes` adds indexes on `(tenant_id, user_id)` to `codes`, `passwords` and `scim_external_ids`.

### Patch Changes

- 00a22b0: Fix `q` filters that contain `OR`. With the kysely adapter, `GET /api/v2/users` answered 500 for them. Every clause now means the same inside and outside an `OR`: negation, `_exists_`, ranges and free text are applied, and `AND` binds tighter than `OR`.

  `NOT field:value` now works like `-field:value`. With the database adapters, grouping with parentheses, which is not supported, and `NOT` on a bare term now answer 400 instead of changing which rows match. A quoted bare term is searched for without its quotes.

  `GET /api/v2/users/{user_id}/logs` applies `q` to every linked identity, not only the last one.

- 9cc08e6: The erasure storage on MySQL repeats a write that lost a deadlock or a short lock wait, a bounded number of times and always as a whole transaction or statement. Installing a tenant generation and completing an erasure step are now a single statement each, so competing calls queue instead of deadlocking.
- f1301e2: A users-import job with `upsert` keeps the id of the user it updates.
  - The job writes only what the file contains. `user_id`, the provider and the connection of an existing user stay as they are, and `name`, `email_verified` and `phone_verified` keep their value when the file leaves them out. A new email address or phone number still starts as unverified unless the file says otherwise.
  - `users.update` ignores `user_id`, `tenant_id` and `created_at` in the kysely and aws adapters, as the drizzle adapter already did.

- 558220c: Add descriptions and keywords to the npm packages, and point links at `www.authhero.net` and `docs.authhero.net`. The READMEs of the AGPL-3.0 packages no longer say MIT.
- 00a22b0: Follow-up fixes for `q` filters:
  - In an `OR` query, a part with a field that cannot be filtered on now matches nothing, instead of matching on its remaining clauses.
  - `NOT _exists_:linked_to` at the start of a users query means the same as `-_exists_:linked_to`.
  - The user logs endpoint accepts quoted text that mentions `user_id`, and keeps whitespace inside quoted values.
  - A negated filter on Analytics Engine logs leaves out logs where the field is empty, like the database adapters.

- 5ce38e2: Look up users by id, email, username and phone number in the same way on every database, whatever its collation. This also holds for `q` filters with `OR` and `NOT`. Changing a user's email or username to one that is taken now answers 409.
- Updated dependencies [00a22b0]
- Updated dependencies [5ce38e2]
- Updated dependencies [39d1bf9]
- Updated dependencies [00a22b0]
- Updated dependencies [f1301e2]
- Updated dependencies [de5fdcd]
- Updated dependencies [558220c]
- Updated dependencies [00a22b0]
- Updated dependencies [00a22b0]
- Updated dependencies [772474d]
  - @authhero/adapter-interfaces@5.0.0
  - @authhero/proxy@0.11.39

## 12.33.1

### Patch Changes

- 9d53586: Clear a tenant's `provisioning_error` when a later provision or upgrade succeeds. The error of the failed attempt used to stay on the tenant after it was `ready` again.
  - `tenants.update` now clears `provisioning_error` when it is `null`. An `undefined` value still leaves it as it is.
  - A tenant that already shows an old error keeps it until its next provision or upgrade: success clears it, a failure replaces it.
  - Upgrade the packages together: an older database adapter ignores the `null`.

- Updated dependencies [9d53586]
  - @authhero/adapter-interfaces@4.50.1
  - @authhero/proxy@0.11.38

## 12.33.0

### Minor Changes

- 66c0724: Add per-tenant rate limits for the Management API.
  - A tenant's new `management_api_rate_limit` field names a tier, such as `standard`. The tier's limits come from the `rateLimit` adapter, in the scopes `management-api:{tier}:read`, `:write` and `:heavy` (exports and imports).
  - **Nothing changes until you set it.** A tenant without a tier, or a deployment without a `rateLimit` adapter, is not limited.
  - Only the control plane can set or change the tier, with `PATCH /tenants/{id}` or `tenantDefaults`. Control-plane callers are not limited.
  - A refused request gets a `429` with `Retry-After` and writes no `fapi` log entry.
  - The Management API now exposes `Retry-After` to browsers through CORS.

  Apply the migration before deploying: `0037_tenant_management_api_rate_limit` for drizzle, `2026-12-28T12:00:00_tenant_management_api_rate_limit` for kysely.

- 561c911: SCIM `/Groups`: validate members and build list pages with a few queries instead of one or more per item, so large requests fit D1's per-invocation query limit. Adds two optional adapter methods, `users.getConnectionsByIds` and `userGroups.listMembersOfGroups`. Adapters without them keep working.

### Patch Changes

- adf2fac: Store long log entries on MySQL. The kysely adapter now keeps every value within its `logs` column, counts characters the way MySQL does, and keeps shortened `details` valid JSON. A migration widens `logs.type`, `logs.user_id` and `logs.details`; the adapter works before and after it. A failed log write for a webhook that failed no longer reaches the request.
- 20074df: `fetchAll` returns the whole list or throws. Several adapter lists ignored the sort or the position it pages by, so with more than 100 rows it could leave rows out, and a config sync with pruning could then remove rows that are still shared.
  - The kysely, drizzle and aws lists now honor `sort` by their unique field and `>` / `<` on it in `q`. For kysely this concerns actions, connections, resource servers, roles, flows, forms, codes, clients, organizations and a user's organizations; for drizzle resource servers, forms, organizations and a user's organizations; for aws every list `fetchAll` is used with.
  - In the aws adapter, a membership whose organization was deleted no longer makes a page of a user's organizations shorter than asked for.
  - In the kysely adapter, `sort` now also takes effect on the Management API lists of those entities that ignored it. An unknown sort field is ignored. Without a sort, the lists that had no defined order are ordered by id.
  - Before `fetchAll` reads a second page it checks, with one extra request, that the list sorts and filters by the cursor field, and throws when it does not.
  - The parent check of a tenant update reads the tenant list once instead of once for each tenant below it.
  - `fetchAll` throws when there are more than `maxItems` items (10,000 by default) instead of returning the first ones with a warning. Set `maxItems: -1` to read everything, or the new `allowTruncated: true` where a part of the list is good enough.
  - `fetchAll` also throws when the response has no array under the given key, or when an item on a full page has no value for the cursor field.

  Upgrade the adapter together with `authhero`: with an older adapter, `fetchAll` throws for the affected lists once they have 100 rows or more.

- Updated dependencies [213e796]
- Updated dependencies [66c0724]
- Updated dependencies [20074df]
- Updated dependencies [561c911]
- Updated dependencies [f19df6a]
  - @authhero/adapter-interfaces@4.50.0
  - @authhero/proxy@0.11.37

## 12.32.4

### Patch Changes

- Updated dependencies [e827663]
- Updated dependencies [0abfa4a]
- Updated dependencies [0abfa4a]
  - @authhero/adapter-interfaces@4.49.0
  - @authhero/proxy@0.11.36

## 12.32.3

### Patch Changes

- ef0994f: Fix `branding.set` failing on an empty update. A `PATCH /api/v2/branding` with `{}` (what the admin sends when only the theme changed) answered 500: drizzle threw "No values to set" and kysely built `UPDATE ... SET WHERE` when the row existed. It now creates the row if missing and otherwise leaves it unchanged.

## 12.32.2

### Patch Changes

- Updated dependencies [c9d9837]
  - @authhero/adapter-interfaces@4.48.0
  - @authhero/proxy@0.11.35

## 12.32.1

### Patch Changes

- Updated dependencies [6145aa4]
  - @authhero/adapter-interfaces@4.47.0
  - @authhero/proxy@0.11.34

## 12.32.0

### Minor Changes

- 2ebba43: Directory sync makes far fewer database round trips per user, so a run gets through about three times as many users before its deadline. A page's users and their claims are read in a few queries instead of three or four per user, the hooks, connections and provisioning that the user hooks read for every user are read once per run, and the users of a page are synced four at a time (never more at once than the run has writes left). Creating 20 users went from 259 adapter calls to 84 and updating them from 120 to 62. Hooks, outbox events and logs run for every user as before.

  `ScimExternalIdsAdapter` gets an optional `listByUserIds`, implemented by the kysely and drizzle adapters.

  The drizzle adapter stores a user's `profileData` as the JSON string it is given instead of encoding it a second time, and returns it with the user as the kysely adapter does (rows written before are unwrapped when read). Directory sync on drizzle wrote every user again on every sync because it never saw the profile it had stored.

### Patch Changes

- Updated dependencies [8b3d70e]
- Updated dependencies [2ebba43]
  - @authhero/adapter-interfaces@4.46.0
  - @authhero/proxy@0.11.33

## 12.31.2

### Patch Changes

- Updated dependencies [3a5654f]
- Updated dependencies [bad3ac4]
  - @authhero/adapter-interfaces@4.45.0
  - @authhero/proxy@0.11.32

## 12.31.1

### Patch Changes

- Updated dependencies [f3106ea]
  - @authhero/adapter-interfaces@4.44.0
  - @authhero/proxy@0.11.31

## 12.31.0

### Minor Changes

- 77a1340: Google Workspace Directory Sync, compatible with Auth0.
  - A `google-apps` enterprise strategy: sign-in with Google Workspace, locked to the connection's domains.
  - A setup link (`provisioning_ticket_url`) where the customer's Google administrator allows read access to the directory.
  - Auth0's `/connections/{id}/directory-provisioning` and `/connections-directory-provisionings` routes, with the four `*:directory_provisionings` scopes. `syncManagementApi` adds the scopes to existing installations.
  - `runDirectorySync` brings users, groups and memberships into AuthHero. **Call it from a cron every five minutes**; nothing is synced automatically without it.

  Run the database migrations before deploying: `directory_provisionings`, `directory_synchronized_groups`, `scim_external_ids.status` and a wider `groups.name`.

  A connection's `updated_at` is now its revision: every update sets it after the stored value, also within the same millisecond, so no two writes leave the same value. `connections.update` takes an optional `{ updated_at }` condition: the update is applied only while the connection is unchanged since it was read, and resolves `false` otherwise (also when there is no such connection). Adapters outside this repository should do the same; `writeWithNextRevision` in `@authhero/adapter-interfaces` does the work.

  `PATCH /connections/{id}` writes options only while the connection is as it was read, and answers 409 when another write came in between. The Google administrator's tokens (`admin_access_token`, `admin_access_token_expiresin`, `admin_refresh_token`) are ignored in Management API writes: only the setup stores them.

  A SCIM update that moves a user to an email address that is taken now answers 409 `uniqueness` instead of 500.

- 516e2f7: Let users revoke the applications they have granted access to, and make revoking a grant take effect.
  - New `/u2/account/apps` page, linked from the account hub, lists the user's grants (application, granted scopes, last use) with a Revoke button. It fires `pre-screen` as `account-apps` with the `revoke-grant` operation.
  - Revoking a grant, from that page or through `DELETE /api/v2/grants/{id}` and `DELETE /api/v2/grants?user_id=`, now also revokes the refresh tokens the user holds for the grant's client.
  - `GrantsAdapter` gains `getById`, implemented in the kysely and drizzle adapters. Custom grants adapters need to add it.
  - Fix the action buttons on the account pages, which did nothing when clicked: Unlink on linked accounts, Remove on security settings, and Rename and Remove on passkeys. Buttons rendered in rich text sit outside the widget's form, so they now submit through a shared script that posts via the widget.

### Patch Changes

- Updated dependencies [77a1340]
- Updated dependencies [1e64f3f]
- Updated dependencies [516e2f7]
  - @authhero/adapter-interfaces@4.43.0
  - @authhero/proxy@0.11.30

## 12.30.0

### Minor Changes

- f9974be: Users provisioned through SCIM now get the same `user_id` as a login on the connection, instead of a random one. On a SAML connection, a provisioned user was never matched at login and a duplicate was created, without the provisioned user's groups, roles and blocked state.

  The id is built from the SCIM attribute named by the configuration's `user_id_attribute`, with the same helper logins use: `{strategy}|{connection}|{value}` for SAML, OIDC, Okta and OAuth2 connections, and `{strategy}|{value}` for other strategies. Login ids don't change. On OIDC, Okta and OAuth2 connections, `POST /Users` answers `409` when a user of the connection already has the older `{strategy}|{value}` id, which logins still accept.

  What to know when upgrading:
  - **`POST /Users` requires the `user_id_attribute` value.** Without it the request is answered `400` with `scimType: invalidValue`. On OIDC, Okta and Entra ID connections that means the identity provider must send `externalId`, unless you configure another attribute.
  - **The default `user_id_attribute` is now `userName` for SAML connections.** Other strategies keep `externalId`. A migration also changes stored SAML configurations from `externalId` to `userName`, but only in tenants that have no SAML users at all. In other tenants, check the attribute and change it yourself if needed. If you chose `externalId` on purpose and it was changed, set it back with `PATCH /api/v2/connections/{id}/scim-configuration` before the identity provider provisions anyone. Users provisioned before that keep a `userName` based id.
  - **Existing SCIM users keep their random ids.** Only users provisioned after the upgrade get the new ids, so run the migrations and deploy while no identity provider is provisioning.

  Also fixed:
  - `meta.location` and the `Location` header of SCIM users are now URL-encoded.
  - A failed `externalId` mapping no longer leaves a half-created user behind.
  - A user deleted outside SCIM can be provisioned again with the same `externalId`.
  - When account linking attaches a provisioned user to an existing one, the SCIM response now describes the provisioned identity instead of the primary user.
  - A deactivated linked identity can no longer sign in.
  - Deactivating or deleting a linked identity through SCIM also ends the sign-ins made with it. The sessions and refresh tokens of the linked account that came through the identity's connection are revoked; its other sign-ins stay.
  - Creating a user whose `user_id` exists is now a `409` instead of a `500` on SQLite with the kysely adapter, and on D1 with the drizzle adapter.

  In `@authhero/adapter-interfaces`, `scimConfigurationInsertSchema` no longer defaults `user_id_attribute`: the caller passes it, since the default depends on the connection's strategy. `ScimExternalIdsAdapter` has a new required method, `removeOrphaned`, which removes the mapping of a user that no longer exists. Custom adapters that support SCIM have to add it.

### Patch Changes

- Updated dependencies [0c40e39]
- Updated dependencies [f9974be]
- Updated dependencies [9b234e2]
  - @authhero/adapter-interfaces@4.42.0
  - @authhero/proxy@0.11.29

## 12.29.0

### Minor Changes

- d6f58d2: Add the user groups Management API and group roles in tokens (#1883).
  - Auth0's group endpoints: `GET /groups`, `GET|PATCH|DELETE /groups/{id}`, `GET /groups/{id}/members`, `GET|POST|DELETE /groups/{id}/roles`, `GET /users/{id}/groups`, `GET /roles/{id}/groups`, `GET /organizations/{id}/groups`, `GET|POST|DELETE /organizations/{id}/groups/{group_id}/roles` and `GET /organizations/{id}/roles/{role_id}/groups`, with Auth0's scopes and `from`/`take` pagination. AuthHero extensions: `POST /groups` (creates `type: "tenant"` groups), `PATCH /groups/{id}` and `POST|DELETE /groups/{id}/members` for tenant groups. The routes answer 501 when the data adapter has no groups.
  - New management scopes are seeded: `read|create|update|delete:groups`, `read|create|delete:group_members`, `read|create|delete:group_roles`, `read:organization_groups` and `read|create|delete:organization_group_roles`.
  - Token issuance resolves permissions in one statement (`userGroups.listEffectivePermissions`) instead of one `rolePermissions.list` per role. Group roles follow the scope rule of direct roles: tenant-level roles always, organization roles only in that organization's tokens. Org tokens still require membership.
  - Organization tokens now also carry the user's tenant-level direct permissions, the same rule as for roles.
  - `event.authorization.roles` lists tenant-level roles inherited from groups as well as direct ones.

- 2dc517b: Nested user groups in the Management API and in tokens (#1883 phase 2, AuthHero extensions):
  - `GET /api/v2/groups/{id}/members` lists child groups first, in Auth0's member shape with `member_type: "group"`, then users. One `from`/`take` cursor pages through both; a `next` issued before nesting still resumes the users.
  - `POST` / `DELETE /api/v2/groups/{id}/members` accept group ids (`grp_…`) next to user ids: adding nests the group in this tenant group (409 when it already has another parent, 400 on a cycle or past the depth limit), removing moves it back to the top level.
  - `PATCH /api/v2/groups/{id}` accepts `parent_id` (a tenant group, or `null`) to move a group with everything below it. The move and the PATCH's other fields are written atomically (`groups.setParent` takes them as `updates`), so a name conflict answers 409 and leaves the group where it was. Groups expose `parent_id` when nested.
  - `DELETE /api/v2/groups/{id}` answers 409 when the group has child groups, unless `?recursive=true`, which deletes the whole subtree.
  - Members of a nested group inherit the roles of every ancestor group in tokens and in `event.authorization.roles` (tenant-level roles always, an ancestor's organization roles in that organization's logins), through the same resolution as token issuance. `event.authorization.role_assignments` entries for inherited roles name the ancestor group that holds the role in `group_id` and add `depth` (0 for the user's own group, 1 for its parent, …; the nearest when a group is reached through two memberships). The single-statement resolution (`userGroups.listEffectiveRoles` / `listEffectivePermissions`) now also reads the groups the user is nested in from `group_closure` and returns the `depth` of the group a role comes from. The user's own groups are read from `user_groups` directly, so a group missing its closure self-row (written by a worker that predates the closure migration) keeps its roles. The fallback path walks `parent_id`.
  - New `init({ groupsMaxDepth })` (default 5).

- 44f25f5: Add storage for nested user groups (#1883 phase 2): a `group_closure` table derived from `groups.parent_id` (drizzle migration `0032_group_closure`, kysely migration `2026-12-12T12:00:00_group_closure`, both backfilling a self-row for existing groups) and an index on `groups (tenant_id, parent_id, id)`.

  `GroupsAdapter` gets optional `setParent` and `listChildren`, and `remove` takes `{ recursive }`. Every group has a closure self-row written together with it. Moving a group (with its subtree) is one atomic write that re-checks the rules against the current state: it rejects cycles (including a group under itself) with 400, nesting deeper than `maxDepth` ancestors (default `DEFAULT_GROUP_MAX_DEPTH` = 5) with 400, and supports `requireNoParent` (409) and `ifParentId` (no-op) conditions. Concurrent moves can't create a cycle: drizzle checks the rules with guard statements inside the D1 batch, kysely serialises tree changes per tenant (a tenant-row lock on MySQL). Removing a group with child groups throws 409 unless `recursive` is set, which removes the whole subtree with its memberships and role assignments. Groups now expose `parent_id` when they are nested. On MySQL, `group_closure.ancestor_id` / `descendant_id` use the binary `utf8mb4_0900_bin` collation, like `groups.id` and `groups.parent_id`, so ids that differ only by case stay different groups. `createPassthroughAdapter` mirrors a `setParent` the primary applied, without its conditions.

- fe53636: Add storage for user groups (#1883): the `groups`, `user_groups` and `group_roles` tables, the `Group` / `UserGroup` / `GroupRole` schemas, and optional `groups`, `userGroups` and `groupRoles` adapters on `DataAdapters`, implemented by drizzle (migration `0031_groups`) and kysely (migration `2026-12-11T12:00:00_groups`).

  Group ids follow Auth0's `grp_` format. Names are unique per connection (tenant groups share connection `''`), and so are external ids. Both compare exactly (case- and accent-sensitive) on every engine; on MySQL the two columns (and the mixed-case base58 group id, `parent_id` and the `group_id` columns that join to it) use the NO PAD `utf8mb4_0900_bin` collation (MySQL 8.0.17+), so trailing spaces count too. Values that differ only by case are different groups, so an IdP that pushes `Eng` and `eng` is not rejected. The `search` filter stays case-insensitive (Unicode on MySQL; ASCII letters only on SQLite and D1, so a non-ASCII value matches its own spelling) and matches `%` and `_` literally. A connection group must have a `connection_id` and any other group must not (400 otherwise). `group_roles.organization_id` follows `user_roles`: `''` is a tenant-level assignment, `'<org>'` applies only in that organization. Removing a group removes its memberships and role assignments in the same atomic write, also inside `data.transaction` (kysely runs it behind a savepoint there, and runs every group write of one transaction in turn, so a rolled-back write cannot undo a concurrent one). `groups.createWithMembers` and `groups.updateWithMembers` write a group and its membership changes as one atomic write on every engine, including D1, where `data.transaction` is not atomic and drizzle sends a single batch instead; a rename that conflicts (409) leaves the members untouched, and `updateWithMembers` returns `false` without adding members when the group was deleted concurrently (on D1 the additions are guarded by the group's existence inside the batch). `update` and `updateWithMembers` take an optional `GroupWriteCondition` (`name` and `external_id` the caller saw): the write applies only while the group still has them and resolves `false` otherwise, so callers can do compare-and-set renames. The aws adapter does not implement groups yet.

### Patch Changes

- 117470c: User groups storage fixes (#1883):
  - Removing a tenant also removes its `groups`, `user_groups` and `group_roles` rows (the group tables have no foreign key to `tenants`).
  - Removing a user also removes the group memberships of the user and its linked identities.
  - Kysely: tenant and user removal run their cascade in one transaction (or the caller's), so a failed delete no longer leaves the tenant or user in place with its group rows, linked identities or credentials already removed. Where the driver cannot begin a transaction (kysely-d1 on D1, with `useTransactions: false` or the defaults) both run as plain statements, group rows first, as before; user removal with outbox events still needs a transaction, as before.
  - Kysely: group `search` on SQLite and D1 uses `instr()` like drizzle, so a non-ASCII value finds itself and a long search term no longer exceeds D1's 50-byte `LIKE` pattern limit. MySQL keeps the escaped `LIKE`.
  - Kysely: the `groups` migration picks its column types from the configured dialect's compiler instead of probing `SELECT VERSION()`, so `export-sql` (SQLite and D1) no longer emits MySQL-only `CHARACTER SET … COLLATE` clauses.

- a150754: Database connections get two new options, both stored in the connection options (no migration):
  - `options.non_interactive`: the connection's users are created only by server-side flows (custom token exchange, including its action profiles, and the Management API) and sign in through session transfer. The connection is never offered for password login, signup or password reset, whatever its place in an application's connection list, and `/authorize?connection=`, the `/co/authenticate` realm and `/dbconnections` refuse it like a connection the application doesn't enable. Enabling it on an application lets that application accept session transfers for its users.
  - `options.disable_self_service_change_password` (Auth0): hides the "Forgot password" link, sends no reset email and makes `/dbconnections/change_password` answer `400 invalid_request`.

  Auth0 parity for `disable_signup`: `screen_hint=signup` no longer overrides it on the universal-login signup screens, and custom token exchange creates users in a connection with `disable_signup` (or `non_interactive`) whether or not the exchange application enables that connection. When a validate-registration hook, action or webhook, or a pre-registration hook or action, refuses a user created by custom token exchange, the token endpoint answers with an OAuth error body (`access_denied`).

  Both options are available in the admin UI's database connection settings.

- e2c3191: Effective permissions and roles of a user (#1883 phase 2, AuthHero extensions):
  - `GET /api/v2/users/{id}/effective-permissions` lists the permissions a token for the user would carry (direct permissions, permissions of direct roles, and permissions of roles assigned to the user's groups and their ancestor groups), each with every source: `{ type: "direct" }` or `{ type: "role", role_id, group_id?, depth? }`. Filters: `audience` (exact, case-sensitive) and `organization_id` (adds that organization's assignments, as in an organization token). Ordered by `resource_server_identifier`, then `permission_name`, with `from`/`take` checkpoint pagination. Scope `read:users`.
  - `GET /api/v2/users/{id}/effective-roles` lists the roles that apply to the user, each with its sources: `{ type: "direct" }` or `{ type: "group", group_id, depth }`. Same filters; `audience` keeps roles that grant at least one permission on it. Ordered by `name`, then `id`.
  - `userGroups.listEffectivePermissions` accepts a missing `audience` and then returns every resource server's permissions.

- Updated dependencies [a150754]
- Updated dependencies [523a760]
- Updated dependencies [d6f58d2]
- Updated dependencies [e2c3191]
- Updated dependencies [2dc517b]
- Updated dependencies [44f25f5]
- Updated dependencies [fe53636]
- Updated dependencies [ddde38f]
- Updated dependencies [507e2e4]
  - @authhero/adapter-interfaces@4.41.0
  - @authhero/proxy@0.11.28

## 12.28.0

### Minor Changes

- f2ff306: Branding gets `powered_by_logo_link_url`, where the powered-by mark in the login page footer links to (opens in a new tab). Only an absolute http(s) URL is used; anything else leaves the mark without a link. On the built-in AuthHero mark it replaces the authhero.net link. The kysely, drizzle and DynamoDB adapters store it, in a new nullable column: run the kysely migration `2026-12-10T12:00:00_branding_powered_by_logo_link` or the drizzle migration `0030_branding_powered_by_logo_link` before saving it.

  A child tenant inherits the link together with the powered-by logo: only while it has no powered-by logo of its own, so a child's logo never links to the control plane's site. The admin Branding page edits it as "Powered-by logo link" under the powered-by logos.

### Patch Changes

- Updated dependencies [f2ff306]
  - @authhero/adapter-interfaces@4.40.0
  - @authhero/proxy@0.11.27

## 12.27.0

### Minor Changes

- 5445b5c: Branding gets `powered_by_logo_url_dark`, the powered-by mark of the login footer in dark mode, stored by the kysely, drizzle and DynamoDB adapters. Adds a nullable column through a drizzle migration (`0029_branding_powered_by_logo_dark`) and a kysely migration (`2026-12-09T12:00:00_branding_powered_by_logo_dark`). A child tenant inherits it like the dark favicon: only while it has no powered-by logo of its own. The admin Branding page edits it under the powered-by logo; when empty it shows what dark mode uses (the light logo, or the AuthHero dark mark).

### Patch Changes

- 9e7ed9b: Inherit branding, themes and the universal login template from the control plane.
  - The runtime fallback adapter reads branding, the default theme and the universal login template child, then control plane, then built-in default. Branding merges field by field, so a child that overrides one value keeps inheriting the rest; the terms and privacy links and the publishing fields (`scope`, `override`, `enforce`) are not inherited. A theme is inherited as a whole row, and for a child without its own theme its own branding logo, primary colour, page background and font win over the inherited theme, so whatever a child sets itself wins. The defaults rollout and the config inheritance model carry the theme (and the rollout the template) next to branding.
  - Sharing is on by default. A control plane whose children each have their own look sets `scope: "local"` on its branding (admin: Branding > Style > Child tenants); its branding, theme and template are then not inherited.
  - The management API adds `GET /api/v2/branding/inherited`, which returns what a tenant inherits and which values it stores itself, and `DELETE /api/v2/branding/themes/{themeId}`. The theme and template GETs and the preview fall back to the inherited values before the built-in defaults.
  - `PATCH /api/v2/branding` accepts a sparse `colors` object (no `primary` needed) and `null` for `dark_mode` and `dark_mode_toggle` to unset them, so a child can go back to the inherited value. The kysely adapter stores a `null` `dark_mode_toggle` as unset.
  - A change to the control plane's branding or theme purges every cached client bundle (best effort on the Cloudflare Cache API).
  - Synced tenants: a theme the tenant already has is replaced by the sync only while the parent's branding is locked (`override: "none"` or `enforce: true`).
  - Admin marks each branding field "Inherited" or "Overridden", and "Reset" returns a field, the theme or the template to the inherited value.
  - The WFP tenant app gives its management API the tenant's own branding, theme and template, so a first theme PATCH creates the row, `/branding/inherited` reports `own` correctly and `GET /branding` does not return merged values.

  New `authhero` exports: `mergeInheritedFields`, `resolveInheritedBranding`, `resolveInheritedTheme`, `sharesBranding` and `NON_INHERITED_BRANDING_FIELDS`. `@authhero/multi-tenancy` now needs `authhero` 9.45 or later.

  Setups without multi-tenancy are unchanged.

  Rollout note for tenants with their own database (WFP): the theme and template are inherited only after both the control plane and the tenant worker run this version and a new defaults sync has run. Branding was already projected, so in the meantime a child can show the control plane's branding over the built-in default theme.

- c6c04d7: Persist `branding.powered_by_logo_url`. It was part of the branding schema but the SQL adapters had no column for it: drizzle dropped the value on save, and on kysely a save that included it failed with a SQL error. Adds a drizzle migration (`0028_branding_powered_by_logo`) and a kysely migration (`2026-12-07T12:00:00_branding_powered_by_logo`).
- aa02e66: Tenant members: list a team's invitations by filtering on `organization_id` in the query instead of reading the first 100 control-plane invites and filtering afterwards, so a team's invites no longer disappear once the control-plane tenant holds more than a page. The duplicate-invite check for team-change requests now looks through every page. A missing invitation client id is now a 501 that says what to configure, also when a WFP shard calls through the control plane. The kysely and drizzle `invites.list` now apply `q` to offset (`page`/`per_page`) paging, not only to `from`/`take`.
- Updated dependencies [5445b5c]
- Updated dependencies [e1cbf00]
  - @authhero/adapter-interfaces@4.39.0
  - @authhero/proxy@0.11.26

## 12.26.1

### Patch Changes

- d052812: Add the missing nullable theme logo placement column so theme updates can save `page_background.logo_placement` on SQL databases.

## 12.26.0

### Minor Changes

- 9e7fb96: Let tenants turn off the light/dark toggle on /u2 with the new `branding.dark_mode_toggle` setting (#1841). When it is `false`, the toggle is hidden in the settings chip, the phone footer and the `authhero:dark-mode-toggle` slot, and the `ah-dark-mode` cookie is ignored so `branding.dark_mode` always applies. Liquid templates get `page.dark_mode_toggle`, and full-document templates apply a fixed light/dark scheme too. Adds kysely and drizzle migrations, DynamoDB fields (which now also store `dark_mode`; partial branding updates now keep fields they omit, like the SQL adapters) and an admin switch. Unset keeps the current behaviour.

### Patch Changes

- Updated dependencies [9e7fb96]
  - @authhero/adapter-interfaces@4.38.0
  - @authhero/proxy@0.11.25

## 12.25.1

### Patch Changes

- Updated dependencies [5b0c6b8]
- Updated dependencies [e4f78ea]
  - @authhero/adapter-interfaces@4.37.0
  - @authhero/proxy@0.11.24

## 12.25.0

### Minor Changes

- 7eacf33: Make the per-login-session send caps atomic. `LoginSessionsAdapter` gains an optional `updateIfStateDataUnchanged` (compare-and-swap on `state_data`), implemented by the kysely, drizzle and aws adapters. The login OTP cap (`LOGIN_OTP_MAX_SENDS`) and the MFA SMS cap (`MFA_MAX_SMS_SENDS`) now reserve their slot through it, so concurrent requests on one login session can no longer exceed them. Login session context updates are written the same way, re-applied on a concurrent change, so they no longer write back stale state such as an older send counter. Adapters without the method keep the previous best-effort behaviour. `createPassthroughAdapter` mirrors an accepted `updateIfStateDataUnchanged` to secondaries as a plain `update` (new `conditionalSyncMethods` option); writes the primary rejects are not mirrored.

### Patch Changes

- Updated dependencies [90a194e]
- Updated dependencies [7eacf33]
  - @authhero/adapter-interfaces@4.36.0
  - @authhero/proxy@0.11.23

## 12.24.2

### Patch Changes

- cf1da4d: Connection `show_as_button` and `is_domain_connection` now round-trip as booleans. The drizzle adapter returned them as `0`/`1` and dropped them on update, and the kysely adapter failed to insert them on SQLite. Login screens can now hide a connection with `show_as_button: false`.
- Updated dependencies [546f80d]
- Updated dependencies [a94f12c]
- Updated dependencies [4c3426f]
  - @authhero/adapter-interfaces@4.35.0
  - @authhero/proxy@0.11.22

## 12.24.1

### Patch Changes

- Updated dependencies [3d07a99]
  - @authhero/adapter-interfaces@4.34.0
  - @authhero/proxy@0.11.21

## 12.24.0

### Minor Changes

- 2f19488: Optional dark-scheme overrides for themes (#1740, part of #1508). New AuthHero-only fields, all optional and ignored by Auth0-shaped clients: `colors_dark` (partial of `colors`), `widget.logo_url_dark`, `page_background.background_color_dark`, `page_background.background_image_url_dark`, and `branding.favicon_url_dark`. Existing payloads keep validating. The kysely adapter gets a migration (nullable columns on `themes`, `favicon_url_dark` on `branding`); drizzle ships `0022_theme_dark.sql`; DynamoDB stores `colors_dark` as JSON.

  The universal login page now resolves dark values as: explicit dark field, then the derived dark palette, then the light value. The page background, logo and form-control `color-scheme` are chosen by server-rendered CSS (no flash); black provider icons (Apple, GitHub) are inverted in dark. The derived dark palette now keeps the tenant's brand link colour (lightened to stay readable) instead of falling back to a stock blue. When a theme sets `widget.logo_url`, the page's logo chip uses it ahead of `branding.logo_url`, as the widget already did.

- 96d3b79: Separate terms and privacy links on the universal login page (#1735, part of #1508). A client's `client_metadata.tos_uri` and `policy_uri` (the DCR names) are now rendered as individual "Terms" and "Privacy Policy" links in the page chip and the phone footer. New optional `branding.terms_url` and `branding.privacy_url` act as tenant-wide defaults for clients that set neither. The existing `client_metadata.termsAndConditionsUrl` keeps working as the terms fallback, so existing tenants render exactly as before. The kysely adapter gets a migration (two nullable `branding` columns), drizzle ships `0025_branding_legal_links.sql`, DynamoDB stores the two strings. The admin gets "Terms of service URL" / "Privacy policy URL" fields on the client Details tab and a "Legal links" section on the Branding tab.

  Legal links accept only http(s) URLs and paths, so a `data:` or other unusable value falls through to the next source, and they are HTML-escaped once (a query string such as `?a=1&b=2` used to be double-escaped in the old terms link).

### Patch Changes

- 31d2094: Return theme `fonts` in the nested Auth0 shape (`fonts.body_text.bold` instead of `fonts.body_text_bold`) from `themes.get`, so stored themes pass `themeSchema` validation (e.g. the branding preview endpoint).
- Updated dependencies [d70e034]
- Updated dependencies [2f19488]
- Updated dependencies [3c1aae0]
- Updated dependencies [96d3b79]
  - @authhero/adapter-interfaces@4.33.0
  - @authhero/proxy@0.11.20

## 12.23.0

### Minor Changes

- 1db1dbe: Developer app invites (#1776): an outside developer can register and update their own OAuth app through time-limited links, without an account.
  - **Invites.** `POST /api/v2/client-registration-tokens` accepts a `preset` (`native`, `spa`, `regular_web`) with a `name`, optional `connections` and `is_first_party`, and returns a setup link in `ticket`. Presets pin the app type, grant types (`authorization_code`, `refresh_token`), client authentication (none for native and single-page apps, `client_secret_post` for web apps) and PKCE with S256. Invite and edit links last 7 days by default, at most 30.
  - **Setup page.** `/u2/self-service/app` registers the app (invite link) or updates it (edit link), with the tenant's branding and translations in every shipped locale. The client secret of a web app is shown once.
  - **Edit links.** `POST /api/v2/clients/{id}/registration-ticket` returns an edit link and revokes the client's previous ones. It also works for clients created by hand. Through an edit link, and for every invite-created app, updates are limited to the name, logo, callback, logout and web origin URLs and contact details, and `DELETE /oidc/register/{id}` returns `405`.
  - **Invite management.** `GET /api/v2/client-registration-tokens` (with `type`, `source`, `client_id`), `GET /{id}` and `POST /{id}/revoke`, with the new scopes `read:client_registration_tokens` and `delete:client_registration_tokens`. Tokens and hashes are never returned.
  - **Registration fixes.** Public clients (`token_endpoint_auth_method: none`) no longer get a client secret. RFC 7592 `PUT` keeps a constrained field the caller omits instead of resetting it. Registration accepts `application_type`, `post_logout_redirect_uris` and `web_origins`. Script and data URL schemes are rejected as redirect URIs; private-use schemes without a host (`com.example.app:/callback`) are accepted.
  - **Management API.** `DELETE /api/v2/clients/{id}` revokes the client's registration tokens.
  - **Storage.** `client_registration_tokens` gains `name`, `created_by` and `source`, plus `list()` on the adapter and an optional `client_id` on `markUsed()`. Migrations: drizzle `0023_client_registration_token_invites`, kysely `2026-11-23T12:00:00_client_registration_token_invites`.
  - **Admin UI.** "Invite a developer" on Applications, an App invites list, a "Registered by invite" badge, and a Developer Access tab with edit links and revoke.
  - Ticket ids of self-service links (SSO tickets and app links) share one helper, and `ticket` query parameters are redacted from logs.

### Patch Changes

- Updated dependencies [07ed74e]
- Updated dependencies [1db1dbe]
  - @authhero/adapter-interfaces@4.32.0
  - @authhero/proxy@0.11.19

## 12.22.0

### Minor Changes

- 96a2910: Add Self-Service SSO storage (#1763): self-service profiles (with their custom text) and SSO access tickets.
  - New optional adapters `selfServiceProfiles` and `ssoAccessTickets`, implemented by the drizzle and kysely adapters.
  - Custom text is a JSON column of the profile (language → page → texts), so it needs no table of its own and goes with the profile.
  - SSO access tickets are stored by a hash of the ticket id only; the ticket id itself (the bearer value in the ticket URL) is never stored.
  - Deleting a profile also deletes its tickets, atomically. In drizzle, deleting a tenant also deletes its profiles and tickets (cascading foreign keys, like the other drizzle tables).
  - A profile's stored `allowed_strategies` read back fail-closed: an unknown entry is dropped on its own, and an unreadable value reads as `[]` (nothing allowed). Only a profile that never set the field reads it as absent.
  - A self-service connection's email domains stay on the connection (`connections.self_service`, added in the previous release); there is no separate domains table.

  Migrations: drizzle `0022_self_service_sso` and kysely `2026-11-20T12:00:00_self_service_sso` create two new tables (`self_service_profiles`, `sso_access_tickets`). They only add tables, so they are safe to run before deploying the new code.

### Patch Changes

- Updated dependencies [a580312]
- Updated dependencies [96a2910]
  - @authhero/adapter-interfaces@4.31.0
  - @authhero/proxy@0.11.18

## 12.21.0

### Minor Changes

- a6e447d: Self-Service SSO (#1763), account-linking guard. Connections get an internal `self_service` field (a new nullable `self_service` column; run the drizzle and kysely migrations) recording that a connection is set up through Self-Service SSO and which email domains are verified for it. It is not part of the Auth0 connection object: the Management API neither accepts nor returns it, and tenant export, import and config sync do not copy it.

  For a self-service connection, an email is only trusted inside its verified domains. Outside verified domains, new users are stored with `email_verified: false`. The guard also clears a previously stored `true` outside verified domains in every root-attribute sync mode. Built-in linking, the `account-linking` template hook and code hooks' `link_candidates` exclude users whose email domain is unverified for their self-service connection. This keeps an identity provider configured by an outside admin from taking over existing accounts or capturing accounts created later with the same email. Ordinary connections are unchanged.

  The Management API rejects name changes for self-service connections so existing identities retain their domain trust checks. Display names remain editable.

### Patch Changes

- 9c185ad: Outgoing email is sent from the template's own `from` if it has one, then the email provider's `default_from_address`. When neither is set it now uses the tenant's `sender_email` and `sender_name`, then the new optional `DEFAULT_SENDER_EMAIL` binding, and last `login@` followed by the hostname of `ISSUER` instead of the whole URL, which gave an invalid address such as `login@https://localhost:3000/`. A sender name with punctuation is sent as a quoted display name. Settings > General in the admin edits `sender_email` and `sender_name` and shows the tenant's `audience` read-only. `sender_email` can now be cleared with `null` in a tenant update; the Kysely and Drizzle adapters store it as unset.
- Updated dependencies [b0cb2c3]
- Updated dependencies [a6e447d]
- Updated dependencies [9c185ad]
  - @authhero/adapter-interfaces@4.30.0
  - @authhero/proxy@0.11.17

## 12.20.1

### Patch Changes

- 1bdd870: Enforce resource-server identifier and organization name uniqueness per tenant at the storage layer (#1589).
  - `@authhero/drizzle`: migration `0020_resource_server_org_unique` adds unique indexes on `resource_servers (tenant_id, identifier)` and `organizations (tenant_id, name)`, matching the kysely schema. The migration fails if a tenant already has duplicates; resolve them before deploying. Resource-server create/update and organization update now throw a 409 on a unique violation.
  - `@authhero/kysely-adapter`: resource-server create/update and organization update throw a 409 on a unique violation instead of a raw driver error.
  - `@authhero/adapter-interfaces`: new `isUniqueViolation(err)` that recognizes unique/primary-key violations from SQLite, D1, MySQL, PlanetScale and Postgres drivers, including drizzle-wrapped errors.
  - `authhero`: `PATCH /api/v2/organizations/:id` returns 409 `organization_conflict` when the new name belongs to another organization, and `PATCH /api/v2/resource-servers/:id` returns 409 `resource_server_conflict` when the new identifier is taken. The duplicate checks on create and update, and resource-server lookup by identifier, now compare exactly across all pages instead of the first page of a substring search. Unique violations from a concurrent write map to the same 409 bodies.

- Updated dependencies [87f2e7a]
- Updated dependencies [1bdd870]
  - @authhero/adapter-interfaces@4.29.0
  - @authhero/proxy@0.11.16

## 12.20.0

### Minor Changes

- 087b9ba: Add session transfer tokens (Auth0's Native to Web SSO), so a signed-in user can be carried from one application to another in the same tenant, including between sites on different top-level domains.

  An application whose client has `session_transfer.can_create_session_transfer_token` exchanges its refresh token at `POST /oauth/token` with `audience=urn:{domain}:session_transfer` and gets a single-use, 60-second token back in Auth0's response shape (`issued_token_type: urn:auth0:params:oauth:token-type:session_transfer_token`, `token_type: N_A`). The receiving application sends it to `/authorize` as the `session_transfer_token` query parameter or the `auth0_session_transfer_token` cookie, whichever its `session_transfer.allowed_authentication_methods` allows, and the user is logged in without a prompt. A token that is reused, expired, presented from another IP address (`enforce_device_binding`, default `ip`), meant for another organization, or whose parent refresh token is gone falls through to the normal login page and writes a `w` log; it is never an error page. A browser session that belongs to a different user is revoked, and the user is asked to log in.

  `session_transfer` on clients is now typed and validated, and the Management API fills in Auth0's defaults when it is written. Beyond Auth0: any application type may create tokens, a token works on every domain of the tenant, `allow_onward_transfer` lets a transferred login pass the session on again, and `trust_forwarded_ip` lets an authenticated confidential client bind the token to the end user's address from the `auth0-forwarded-for` header. Sessions and refresh tokens created from a transfer record where they came from: revoking the parent refresh token ends them unless the sender turned `enforce_cascade_revocation` off, the receiver gets a refresh token only with `allow_refresh_token`, and that refresh token ends with its session while `enforce_online_refresh_tokens` is on. Post-login hooks receive `event.session_transfer_token` and `event.session.session_transfer`.

  Admin UI: applications that users log in through get a **Session Transfer** tab with the sending and receiving settings. It warns when tokens are accepted in the URL with no device check.

  Adapters: `sessions` and `refresh_tokens` gain a nullable `session_transfer` column (kysely and drizzle migrations included), and `refreshTokens` gains a required `isFamilyActive(tenant_id, family_id)` method, which custom adapters must implement.

### Patch Changes

- 488ee5a: Fix CIMD logins resuming in the wrong tenant when several tenants have a stub client for the same client_id URL (#1731). The state-keyed routes (`/callback`, `/authorize/resume` and the universal login screens) now take the tenant from the login session row when the request resolved no tenant, instead of from a lookup by client_id alone. A login session of another tenant than the request resolved is treated as missing on these routes, so one tenant's login screens are never served on another tenant's domain (kysely loads login sessions by id alone). `LoginSession` exposes an optional `tenant_id`, which the kysely, drizzle and AWS adapters set on read. `clients.getByClientId` returns null for a URL client_id that has rows in more than one tenant (kysely, drizzle; the AWS adapter, whose legacy client_id pointer can't detect that, returns null for every URL client_id), so `getEnrichedClient` no longer picks one of them: it uses the stub only when exactly one tenant has it, and otherwise throws the existing 400 "tenant_id is required to resolve a CIMD client". Host-scoped routes that take the client_id from the request (`/co/authenticate`, `/passwordless/*`, `/dbconnections/*`, `/v2/logout`, `/oidc/logout`, `/account`, SMS sending, u2 invitations and password-change tickets) pass the request's tenant for CIMD client_ids.
- Updated dependencies [488ee5a]
- Updated dependencies [087b9ba]
  - @authhero/adapter-interfaces@4.28.0
  - @authhero/proxy@0.11.15

## 12.19.1

### Patch Changes

- Updated dependencies [fb6746b]
  - @authhero/adapter-interfaces@4.27.0
  - @authhero/proxy@0.11.14

## 12.19.0

### Minor Changes

- e38186d: Store MFA completion on the browser session. Sessions get an optional `authentication.methods[]` field (Auth0's shape): each successful MFA challenge appends `{ name: "mfa", type, timestamp }`. SSO to another client on a session that completed MFA no longer asks for MFA again, and silent authentication (`prompt=none`) returns `interaction_required` when the tenant requires MFA but the session never completed it, for example a session from before MFA was enabled. Adds a nullable `sessions.authentication` column (kysely migration `2026-11-05T12:00:00_session_authentication`, drizzle `0017_session_authentication`).
- 254f94f: Reject reuse of a TOTP code within its validity window (RFC 6238 §5.2, #1666). `verifyTOTP` now returns the matched time step instead of a boolean, and the last accepted step is stored on the `totp` authentication method as `totp_last_step`. The MFA login challenge, the login enrollment confirmation and the account-security enrollment all reject a code whose step is not greater than the stored one, so a code that succeeded once fails on a second submit.

  Adapters must implement the new `authenticationMethods.consumeTotpStep(tenant_id, method_id, step)`, which records the step in a single conditional update (like `codes.consume`) and returns false on a replay. The kysely, drizzle and aws adapters implement it. Kysely and drizzle add a nullable `totp_last_step` column to `authentication_methods`. Run the migrations before deploying.

### Patch Changes

- Updated dependencies [08f89af]
- Updated dependencies [e38186d]
- Updated dependencies [254f94f]
  - @authhero/adapter-interfaces@4.26.0
  - @authhero/proxy@0.11.13

## 12.18.2

### Patch Changes

- Updated dependencies [278a5ea]
  - @authhero/adapter-interfaces@4.25.1
  - @authhero/proxy@0.11.12

## 12.18.1

### Patch Changes

- Updated dependencies [f4c7e55]
  - @authhero/adapter-interfaces@4.25.0
  - @authhero/proxy@0.11.11

## 12.18.0

### Minor Changes

- 820d44f: Support OAuth 2.0 Device Authorization Grant (RFC 8628) with u2 code entry, normal login and MFA, explicit approval or denial, and single-use token exchange. Add hashed device-code storage, atomic polling backoff, activation attempt limits, SQL migrations and DynamoDB TTL support, discovery metadata, and the Device Code grant option in the admin UI.

  Optionally return an SVG QR-code image for the complete verification URL, and add independent QR decoding plus browser-level RFC 8628 checks to the conformance runner.

- 3bcd1d4: Add the `tenantMemberRequests` adapter: team-change requests that a shard registers in its own database and the control plane writes the outcome back to (issue #1550). Adds the `tenant_member_requests` table to the drizzle core migrations (`0016`) and a kysely migration, a DynamoDB implementation, and the `tenant-members-request` tenant operation kind. The shard database migration has to be applied before code that writes requests is deployed.

### Patch Changes

- 1485753: Add a `detach` tenant operation: a synced tenant leaves its parent. The copies a sync delivered become the tenant's own rows (or are removed with `clean`), platform rows stay as copies, and the tenant gets the new `config_sync` mode `detached`, no parent and no sync state, so it neither inherits nor is synced again. The tenant Operations page gets _Preview detach_ and _Detach_. `tenants.update` in the kysely and drizzle adapters now clears `parent_tenant_id`, `config_sync_hash` and `config_synced_at` when given an explicit `null`. The tenant has to be `synced` (a tenant that inherits on read would lose what it inherits), email provider, branding and prompt settings are not touched, and a platform email provider stays hidden after a detach. The operation works on tenants in the control plane's database; a transport for tenants with their own database is a follow-up.
- 5e85ab2: Allow Actions to bind to Validate Registration Username. Run enabled Actions synchronously with the email, connection, client, tenant, request, and secrets; block signup on denial or execution failure and record the execution.

  Combine Hooks and Triggers into one Triggers page for Action, webhook, form, template, and page bindings. Keep the Actions library separate for code, use readable trigger and resource names, and provide one add/edit workflow with compatible binding types. Preserve old hook links and inherited binding protections.

  Search form names in the binding selector and keep priority moves adjacent when bindings share a priority, restoring applied updates if a later save fails. Load blocking Actions with a trigger filter.

- Updated dependencies [1485753]
- Updated dependencies [820d44f]
- Updated dependencies [cf6d9bf]
- Updated dependencies [02d3f45]
- Updated dependencies [5e85ab2]
- Updated dependencies [3bcd1d4]
- Updated dependencies [1a9d2a9]
  - @authhero/adapter-interfaces@4.24.0
  - @authhero/proxy@0.11.10

## 12.17.0

### Minor Changes

- 4ead040: Add a per-tenant `config_sync` mode (`inherit-on-read`, the default, or `synced`). In `synced` mode the runtime fallback adapters, system resource server scopes, client URL merging, inherited actions and control-plane service tokens read only the tenant's own database. The mode is looked up through one shared resolver with a 30 second per-isolate cache, exposed as `multiTenancyConfig.resolveControlPlane` even when the host passes none. Only a control-plane credential can change it (`403` for a tenant's own admin, unchanged values are accepted so the admin UI can round-trip the record); it can be set in the admin UI under Settings → Advanced. Shadow mode skips synced tenants. New nullable `tenants.config_sync` column (kysely migration, drizzle `0014`).
- df0cb5b: Add the resolved config block for tenant config sync. `buildResolvedConfigBlock` merges a tenant's parent chain (actions, code hooks with their hook code, connections, resource servers and more) and `applyResolvedConfigBlock` materialises it under the tenant's own id with deterministic row ids, a content hash stored in the new `tenants.config_sync_hash` / `config_synced_at` columns (an up-to-date push is a no-op), a dry run, explicit opt-in deletes and a key-ring check that refuses to write when the tenant cannot decrypt a key id in the payload. The drizzle adapter now honours `importMetadata.id` for actions and hook code. `config_sync_*` is ignored on tenant PATCH.
- bc2fc83: Add staged fleet rollouts of synced config. A `config-sync` rollout syncs every synced tenant below a root as one `sync-defaults` operation per tenant, in waves (a canary, then cumulative percentages), ordered by depth so parents go before children, with a failure-rate health gate that pauses the rollout, resume, and per-wave progress. New management routes `POST/GET /rollouts`, `GET /rollouts/{id}`, `POST /rollouts/{id}/pause|resume` (scopes `read:rollouts`, `create:rollouts`, `update:rollouts`) and a `rollout_id` filter on a tenant's operations. Triggers: management-API writes to actions, hooks, hook code, connections and resource servers record a coalesced rollout request (new `actions`, `hooks` and `hookCode` entity hooks; the entity hook wrapper now passes extra create arguments through), `reconcileConfigDrift` compares each synced tenant's applied hash with its chain's current hash, writes `cfgdrift` logs and starts a rollout for what drifted, and `advanceRollouts` moves open rollouts along from a scheduled handler. `initMultiTenant` returns the `rollouts` deps and accepts a `rolloutExecutor`. The `rollouts` table gains `config` and `paused_reason` (kysely migration, drizzle control-plane `0002`).

### Patch Changes

- Updated dependencies [4ead040]
- Updated dependencies [df0cb5b]
- Updated dependencies [bc2fc83]
- Updated dependencies [938f6eb]
  - @authhero/adapter-interfaces@4.23.0
  - @authhero/proxy@0.11.9

## 12.16.0

### Minor Changes

- 649cf6a: Add the schema for tenant config inheritance: `tenants.parent_tenant_id` and the publishing fields `scope` (local/shared/platform), `override` (none/secrets/fields) and `enforce` on connections, actions, hooks, resource servers, branding, prompt settings and email providers. All columns are nullable and unset reads as today's behaviour; existing `is_system` rows and hooks flagged `metadata.inheritable` are backfilled to `scope: shared`. Nothing reads the fields yet. `parent_tenant_id` is validated for existence, cycles and a maximum depth of 2 when a tenant is created or updated through the multi-tenancy tenants routes.

### Patch Changes

- Updated dependencies [f69bc42]
- Updated dependencies [649cf6a]
- Updated dependencies [a9316c6]
  - @authhero/adapter-interfaces@4.22.0
  - @authhero/proxy@0.11.8

## 12.15.1

### Patch Changes

- 56a0205: Fix list pagination. With `include_totals=true` the management API now follows Auth0: `length` is the number of items on the returned page and `total` is the overall match count (previously `length` carried the overall count and `total` was missing for most lists, e.g. `/users`). The tenants list now reports `total` too, and the drizzle/kysely tenants adapters return their counts under `totals` as the adapter interface specifies. The admin UI reads `total`, so all pages in tables such as users are reachable.
- a68f2c5: Tenant list free-text search (`q`) now matches the tenant id (slug) as well as friendly_name. The AWS adapter now implements `q` filtering.

## 12.15.0

### Minor Changes

- c352b2c: Add checkpoint pagination (`from`/`take` with an opaque `next` cursor) to `GET /hooks`, `/actions/actions`, `/forms`, `/flows` and `/grants`. The hooks, actions, forms, flows and grants adapters return `next` in checkpoint mode (newest first, id tiebreaker); `page`/`per_page` behaviour is unchanged. Part of #1543.
- 87a4bc7: Add checkpoint pagination (`from`/`take` with an opaque `next` cursor) to `GET /users/{id}/connected-clients` and `GET /failed-events`. `outbox.listFailed` returns `next` in checkpoint mode (most recently dead-lettered first, event id tiebreaker). Part of #1543.
- abb0d13: Add checkpoint pagination (`from`/`take` with an opaque `next` cursor) to `GET /organizations/{id}/invitations`, `/enabled_connections` and `/members/{user_id}/roles`. Organization connections get an optional `listCheckpoint` adapter method and `invites.list` returns `next` in checkpoint mode with the organization filter applied in the query. A malformed `from` cursor on `GET /users/{id}/permissions` now returns 400 instead of 500. Part of #1543.
- 4c889c4: Add checkpoint pagination (`from`/`take` with an opaque `next` cursor) to `GET /users/{id}/sessions`, `/logs`, `/organizations`, `/permissions` and `/roles`. User permissions and roles get optional `listCheckpoint` adapter methods, `sessions.list` and `userOrganizations.listUserOrganizations` return `next` in checkpoint mode, and the kysely user-permissions list now joins resource servers on `identifier`. Part of #1098.

### Patch Changes

- ac55cbf: Remove `loginSessionBump` from the refresh grant and from `refreshTokens.update`. Nothing resolves through the login session any more, so an exchange no longer extends its `expires_at`. The `login_id` revoke cascade is kept for legacy rows until they have aged out.
- d260b80: Fix `rolePermissions.list`: the drizzle adapter now honors `page`/`per_page` (it previously returned every permission), and the kysely adapter joins resource servers on `identifier` so `resource_server_name` is resolved correctly.
- Updated dependencies [87a4bc7]
- Updated dependencies [abb0d13]
- Updated dependencies [ac55cbf]
- Updated dependencies [f7c1e95]
- Updated dependencies [4c889c4]
  - @authhero/adapter-interfaces@4.21.0
  - @authhero/proxy@0.11.7

## 12.14.0

### Minor Changes

- 6f3c9c7: Add tenant-scoped prompt partial storage across the adapter interface, Drizzle, Kysely, and AWS, including tenant export/import support.

### Patch Changes

- Updated dependencies [29e1618]
- Updated dependencies [6f3c9c7]
- Updated dependencies [dec362c]
  - @authhero/adapter-interfaces@4.20.0
  - @authhero/proxy@0.11.6

## 12.13.0

### Minor Changes

- e988384: Add checkpoint pagination (`from`/`take` with an opaque `next` cursor) to `GET /api/v2/roles/{id}/permissions`, backed by a new optional `rolePermissions.listCheckpoint` adapter method. `page`/`per_page`/`include_totals` responses are unchanged. The DynamoDB connections list now returns its `next` cursor, so checkpoint walks over connections no longer stop after the first page.

### Patch Changes

- Updated dependencies [e988384]
  - @authhero/adapter-interfaces@4.19.0
  - @authhero/proxy@0.11.5

## 12.12.0

### Minor Changes

- 654154c: Operators can now permanently discard dead-lettered outbox events that will never succeed, either one at a time with `DELETE /api/v2/failed-events/{id}` or up to 100 at once with `POST /api/v2/failed-events/bulk-discard`. Both require the `update:logs` scope, are scoped to the caller's tenant, and only ever delete dead-lettered events. They rely on a new optional `discard(id, tenantId)` method on `OutboxAdapter`, implemented by the kysely and drizzle adapters; adapters without it answer 501.

### Patch Changes

- Updated dependencies [654154c]
  - @authhero/adapter-interfaces@4.18.0
  - @authhero/proxy@0.11.4

## 12.11.1

### Patch Changes

- Updated dependencies [1d80d07]
  - @authhero/adapter-interfaces@4.17.0
  - @authhero/proxy@0.11.3

## 12.11.0

### Minor Changes

- 00840fa: Add opaque cursor pagination to `GET /api/v2/roles` across SQL and DynamoDB adapters while preserving offset pagination.

### Patch Changes

- 9e0a479: Expose the original authorization URL to post-login Actions and webhooks so they can read UTM and attribution parameters. Preserve full authorization URLs in the login-session adapters now that SQL stores them as text.

## 12.10.0

### Minor Changes

- c0e67f1: Add `planMigrations` and `formatMigrationPlan`, a dry run of `migrateToLatest` that lists pending migrations and the SQL each would execute without writing to the database.

### Patch Changes

- 70af60d: Fix `sessions.remove`, `sessions.update`, and `refreshTokens.remove` to report whether a row was actually affected. They previously returned `!!results.length` on the result of `execute()`, which resolves to one result object per statement even when zero rows matched — so the adapter always reported success.

  **Behaviour change:** `DELETE /api/v2/sessions/{id}`, `POST /api/v2/sessions/{id}/revoke`, and `DELETE /api/v2/refresh-tokens/{id}` now answer `404` for an unknown id or an id belonging to another tenant, instead of `200`/`202`. They already answered `404` when the underlying adapter reported no row affected — only the (always-true) boolean was wrong.

- Updated dependencies [90cb85c]
- Updated dependencies [f94c944]
  - @authhero/adapter-interfaces@4.16.0
  - @authhero/proxy@0.11.2

## 12.9.0

### Minor Changes

- 83c941a: Add Auth0-compatible Custom Token Exchange. A client can now exchange a token signed by a trusted backend at `/oauth/token` (RFC 8693, with a customer-defined `subject_token_type`) for AuthHero tokens for one of your users.
  - New `/api/v2/token-exchange-profiles` management API and `tokenExchangeProfiles` adapter (kysely and drizzle, with migrations). A profile either runs an action on the new `custom-token-exchange` trigger (`api.authentication.setUserById` / `setUserByConnection`, `api.access.deny` / `rejectInvalidSubjectToken`), or verifies a JWT declaratively against a JWKS with no code (AuthHero extension).
  - New client field `token_exchange.allow_any_profile_of_type` opts a client in.
  - Admin UI: Custom Token Exchange profiles page, application toggle, and the new action trigger.

### Patch Changes

- Updated dependencies [83c941a]
- Updated dependencies [9fefea9]
  - @authhero/adapter-interfaces@4.15.0
  - @authhero/proxy@0.11.1

## 12.8.3

### Patch Changes

- Updated dependencies [d00506b]
  - @authhero/proxy@0.11.0

## 12.8.2

### Patch Changes

- Updated dependencies [9a4f195]
  - @authhero/proxy@0.10.15

## 12.8.1

### Patch Changes

- 6392dee: Support keyset (checkpoint) pagination on `GET /api/v2/connections`. Passing `from`/`take` now returns `{ connections, next }` with an opaque cursor, in fixed `created_at desc` order with an id tiebreaker. The existing `page`/`per_page` + `include_totals` offset mode is unchanged.
- 82fc9e6: Support keyset (checkpoint) pagination on `GET /api/v2/resource-servers`. Passing `from`/`take` now returns `{ resource_servers, next }` with an opaque cursor, in fixed `created_at desc` order with an id tiebreaker. The existing `page`/`per_page` + `include_totals` offset mode is unchanged.
- Updated dependencies [ea69698]
  - @authhero/proxy@0.10.14

## 12.8.0

### Minor Changes

- 6254b46: Batch the bulk user import's row writes, so a large migration is bounded by database throughput rather than round-trip latency. **Two behaviour changes come with it — see the end of this note.**

  `advanceUsersImport` processed staged rows strictly one at a time: up to four existence probes, then a user insert, then a password insert, each awaited in turn. Measured against a hosted PlanetScale database that is roughly 400 ms per row — almost entirely waiting — which puts a million-user import somewhere around 55 hours, and gets worse the further the database is from the worker.

  A chunk is now parsed and mapped in memory, every existence probe for a given field runs as a single query, and the rows that turn out to be new users are written with one batched insert. A 50-row chunk goes from about 200 queries to about five; a 20-user import now issues zero per-row `users.create` calls.

  Probes are deliberately one query per field rather than one query overall. MySQL will not `index_merge` across an `OR` spanning two columns and falls back to a full scan, but an `OR` over a single column resolves as a range scan on that column's index — so `email:"a" OR email:"b"` is fast while mixing fields would not be.

  Adds an optional `createMany` to `UserDataAdapter`, implemented by the kysely adapter. It is optional and callers fall back to looping `create`, so adapters that do not implement it keep working unchanged. It writes the users row and its companion password row only — identities, activity counters and outbox events still go through `create`, and a user carrying them is rejected rather than silently written without them.

  Three properties the sequential loop provided for free are now explicit, and covered by tests:
  - **In-chunk de-duplication.** Two rows sharing an email used to be impossible to double-insert because the second row's probe saw the first row's write. A batch probes everything before writing anything, so the chunk is de-duplicated in memory — on every identifier the probes cover, so a repeated username or phone number is caught too.
  - **Per-row error attribution.** Validation and conflict outcomes are decided before any write, so they stay attributed to their own row. If a batch insert fails, the whole chunk is retried row by row so each failure is recorded against the row that caused it.
  - **Resume after an interrupted driver.** Rows whose derived id already exists are still recognised as their own earlier write rather than reported as a spurious conflict.

  Upserts continue to use the per-row path, and skip chunk-level probing entirely: an upsert changes rows a later row in the same chunk may itself match, so a snapshot taken once per chunk is not equivalent to resolving identity per row. An `upsert: true` import therefore runs at the old cost — the speedup applies to `upsert: false`, which is the shape of a migration.

  Also fixes two problems in the existence probe itself, one of them pre-existing:
  - **Probe values are escaped properly.** They were interpolated with only their quotes escaped, so a value ending in a backslash could close its own clause and append an `OR` — widening the probe to match an unrelated user. On an `upsert` job that user's row was then overwritten with the imported row's values. Values now go through `escapeLuceneValue`, which escapes backslashes as well.
  - **A probe reads as many pages as it needs.** None of the probed fields is unique on its own (email and username are unique only per provider; phone numbers are not unique at all), so several rows can come back for one value and fill a page sized to the number of values, hiding a match for a later value and letting an existing user be treated as new.

  ## Scope

  The speedup requires an adapter that implements `createMany`. Only the kysely adapter does today; drizzle and aws fall back to looping the per-row write and are unchanged.

  ## Behaviour changes

  **A bulk import no longer runs the user registration hooks.** The fresh-user write now goes through `users.rawCreate` on both the batched and per-row paths, so pre-registration denial, hook metadata mutation, built-in email linking and the post-registration outbox event no longer fire for imported users. This matches Auth0, where a users-import job does not trigger Actions.

  It is also what keeps the two paths honest: `createMany` is not decorated by `addDataHooks`, so leaving the fallback on the decorated `create` would have made policy enforcement depend on whether the installed adapter implements `createMany`. If you rely on registration hooks firing during an import, this release changes that.

  **An imported password is now written in the same call as its user.** Previously the import wrote the user and then made a second `passwords.create` call, so an interrupted driver could leave a user who could not log in until a later sweep repaired them. The password now rides on the user insert and commits in the same transaction on both paths.

### Patch Changes

- 9c6d5d8: Bound and fairly schedule the session cleanup sweep. `createSessionCleanup` drained `refresh_tokens`, `sessions` and `login_sessions` one after another with unbounded loops, so on Cloudflare Workers a backlog in an earlier table could consume the whole subrequest budget and leave `login_sessions` unswept indefinitely. The three tables are now swept round-robin under a per-invocation budget of 300 batches, and an exhausted budget logs a `console.warn` naming the tables that did not drain instead of a success-shaped line.
- a42c6e6: Chunk the `codes` retention sweep on MySQL. Both deletes in `cleanupCodes` now run in 50,000-row passes until a pass comes up short, matching the `action_executions` sweep, so the first run against a large backlog no longer risks exceeding PlanetScale's per-statement limits and failing on every subsequent run. SQLite keeps the unchunked path since `DELETE ... LIMIT` needs a non-default build flag.
- 723fba3: Align the default `clientGrants.list` ordering across adapters: the offset path in drizzle now returns newest first (`created_at desc`), matching kysely, drizzle's own keyset path and Auth0's convention. Both adapters gained a test pinning the default.
- 742224a: Make session cleanup actually delete on MySQL. The `refresh_tokens` and `sessions` sweeps each ran one DELETE with `expires_at_ts < c OR idle_expires_at_ts < c`; MySQL will not index_merge across the OR, so both statements fell back to a full table scan and were killed by PlanetScale's statement timeout. Each expiry column now gets its own single-predicate statement, the same split `codes/cleanup.ts` already documents. Each sweep also has its own `try/catch`, so a statement that times out no longer aborts the whole run, and `login_sessions` is swept first because `login_sessions_session_fk` is `ON DELETE CASCADE` and draining the child table first makes the `sessions` batches far cheaper.
- Updated dependencies [6254b46]
  - @authhero/adapter-interfaces@4.14.0
  - @authhero/proxy@0.10.13

## 12.7.0

### Minor Changes

- b44cd0a: Add Auth0-compatible bulk user import (`POST /api/v2/jobs/users-imports`, `GET /api/v2/jobs/{id}`, `GET /api/v2/jobs/{id}/errors`) with bcrypt password-hash support.

  Users are staged as individual `tenant_operation_rows` checkpoints and processed in chunks that commit before advancing, so an import survives a driver dying mid-run: `resumeUsersImports()` picks up any unfinished job and resumes it from the last committed chunk. Wire it to a scheduled handler alongside `runRetention()`, which now also deletes finished jobs after 24 hours.

  bcrypt is the only importable algorithm, since it is the only one AuthHero can verify. Other Auth0 algorithms fail per row with `UNSUPPORTED_HASH_ALGORITHM` rather than rejecting the file, so a mixed export still imports its bcrypt majority.

  New `init()` options `usersImportMaxBytes` (default 500 KB) and `usersImportMaxConcurrentJobs` (default 2) match Auth0's limits out of the box and can be raised for a large migration. `runRetention()` accepts `usersImportRetentionHours` (default 24).

  `tenantOperations.engine` is widened from a closed enum to an open string, so a deployment can record its own driver instead of being limited to the two AuthHero ships. `tenant_operations` also gains `input`, `result`, and lease columns (`claimed_by`, `claim_expires_at`), plus `claim`/`release`/`listResumable` on the adapter.

### Patch Changes

- f6c4e9a: `organizations.remove` now reports whether a row was actually deleted. It
  returned `execute().length > 0`, which is `1` even when nothing matched, so
  `DELETE /api/v2/organizations/{id}` answered `200` for an unknown
  organization instead of Auth0's `404`.
- Updated dependencies [b44cd0a]
  - @authhero/adapter-interfaces@4.13.0
  - @authhero/proxy@0.10.12

## 12.6.2

### Patch Changes

- 8b0ed6f: Report the real pagination window from `actions.list` when `include_totals` is
  false. It previously returned `start: 0, limit: 0, length: 0` regardless of the
  requested page, so callers that paginate without totals could not tell where
  the page started or that it held any rows at all. `start`/`limit` now describe
  the requested window and `length` is the number of rows on the page, matching
  the `include_totals` branch.
- 4ff665a: Escape all values interpolated into Lucene `q` filters with `escapeLuceneValue`. Follow-up to the tokenize-before-OR-split fix (#1264): the remaining raw interpolations (emails, usernames, user ids, client ids, linked_to lookups, entity names in the multi-tenancy sync hooks, and the SCIM/DCR lookups) now go through the shared escaping helper, so a value containing whitespace, quotes or `OR` can never widen a query into extra clauses. The kysely resourceServers list's single-clause fast path now unquotes the operand (via `unquoteLuceneValue`) so quoted values keep matching.
- ae09a9b: Add `syncCustomDomains`, a cron-driven sweep that reconciles every custom hostname in the Cloudflare zone against the stored custom-domain rows.

  Custom-domain state only ever refreshed when a single domain was read by id: `list` and `getByDomain` are deliberately DB-only, so a hostname that finished validation at the edge stayed `pending` in the database until someone opened its detail page. The sweep enumerates Cloudflare-first (one paginated list call per 50 hostnames) and shares its merge/write-back logic with `get`, so the interactive and scheduled refresh paths cannot drift apart.

  Also fixes `verification` persistence, which the sweep depends on:
  - **drizzle**: `verification` was written to its text column as a raw object, so SQLite rejected the statement ("Too few parameter values were provided") and the accompanying `status` change was lost — a custom domain could never be marked `ready`. It is now stringified on write and parsed on read.
  - **kysely**: `getByDomain` returned `verification` as an unparsed JSON string while `get` returned an object. Both now parse it.

  The control-plane template now reads `CLOUDFLARE_ZONE_ENTERPRISE`, so a deployment on an Enterprise zone gets the tenant-ownership checks it has always been entitled to. Unset, behaviour is unchanged.

- f80567b: Release the outbox claim when replaying a dead-lettered event. `deadLetter` leaves `claimed_by` / `claim_expires_at` set from the relay pass that retired the event (unlike `markRetry`, which clears them), so replaying via `POST /api/v2/failed-events/{id}/retry` inside the 30-second lease window left the event invisible to `getUnprocessed` and the operator's retry appeared to do nothing.
- Updated dependencies [86e991b]
- Updated dependencies [bb9da90]
- Updated dependencies [90b21e4]
- Updated dependencies [b775994]
  - @authhero/adapter-interfaces@4.12.0
  - @authhero/proxy@0.10.11

## 12.6.1

### Patch Changes

- 5b5d019: Honour per-client refresh-token lifetimes instead of tenant session lifetimes.

  `client.refresh_token.token_lifetime` / `idle_token_lifetime` (seconds) now
  drive a refresh token's absolute and sliding expiry, with
  `infinite_token_lifetime`, `infinite_idle_token_lifetime` and
  `expiration_type: "non-expiring"` disabling the corresponding expiry
  altogether — the setting native and mobile clients rely on, which was
  previously unrepresentable. These fields were already stored and exposed in
  the admin UI but were never read by the engine, which derived refresh-token
  expiry from the tenant's `session_lifetime` / `idle_session_lifetime`
  instead.

  The tenant lifetimes remain the fallback, so tenants that configure nothing on
  the client see no change. The idle window slides by the resolved lifetime on
  every exchange, on both the rotating and non-rotating paths. Neither path ever
  extends an absolute expiry, and both drop the expiries an existing token was
  stamped with once its client is configured never to expire — rotation by
  minting the child row from the current config, the in-place path by clearing
  the stored columns. The refresh-token adapter `update` payload is typed
  accordingly: `null` on `expires_at` / `idle_expires_at` clears the stored
  value, `undefined` still leaves it untouched.

- 1376877: Tokenize the Lucene `q` filter before splitting on OR, so quoting a value
  contains it.

  Both SQL adapters split `q` on `OR` before their quote-aware tokenizer ran,
  so the quotes around a value only bracketed the first and last fragments and
  anything between them was parsed as query syntax. A three-part value such as
  `user_id:"attacker OR user_id:victim OR x"` produced a clean middle clause
  that matched another user's rows within the tenant.

  The tokenizer and the OR split now live in `@authhero/adapter-interfaces` and
  run in the right order: a quoted value is a single token, and an escaped quote
  (`\"`) no longer ends the quoted run. Clauses within an OR group are conjoined
  (`a b OR c` is `(a AND b) OR c`) instead of being folded into one operand.
  `sanitizeLuceneQuery` uses the same tokenizer, and the drizzle adapter now
  unescapes value operands like the kysely adapter already did.

  New exports: `escapeLuceneValue` (quote and escape a value for interpolation
  into `q`), `unquoteLuceneValue`, `unescapeLuceneValue`, `tokenizeLuceneQuery`
  and `splitLuceneOrGroups`. Server-side call sites that select rows by a
  user-controlled id — the sessions, linked-account, owner-client, user-logs and
  organization-membership lookups in the management API, the authentication
  flows, invitation acceptance and the tenant-members backend — interpolate
  through `escapeLuceneValue`, so an unquoted crafted value cannot widen those
  matches either.

  The adapters that pick a value out of `q` without running the full filter (the
  kysely `user_organizations` and `clients` lists) unquote it, and the Cloudflare
  Analytics Engine logs adapter shares the same tokenizer, so an escaped value
  round-trips on every backend those call sites can reach.

- Updated dependencies [5b5d019]
- Updated dependencies [1376877]
  - @authhero/adapter-interfaces@4.11.0
  - @authhero/proxy@0.10.10

## 12.6.0

### Minor Changes

- fb874ea: Revoking or deleting a session now revokes the refresh tokens issued under it.

  `DELETE /api/v2/sessions/{id}` and `POST /api/v2/sessions/{id}/revoke` used to
  touch only the sessions row, and the refresh grant checks nothing but the
  token's own `revoked_at` — so a revoked session's refresh tokens kept minting
  access tokens until they expired on their own. Auth0 documents the opposite for
  the same endpoint: _"Revokes a session by ID and all associated refresh
  tokens."_

  The same hole was live on the user-block path. `revokeUserSessions` resolved
  tokens through `sessions.login_session_id`, which is written once at session
  creation and never repointed on SSO reuse, so it records only the session's
  _originating_ authorization transaction. Every token minted during a later
  re-authorization — a normal multi-client case — survived a block. Both paths now
  share one cascade keyed on `refresh_tokens.session_id`, with the login-session
  sweep retained alongside it for rows minted before that column existed. The
  block path also runs the cascade for sessions that are already revoked, so
  sessions revoked before this release do not keep live tokens.

  Adapters gain `refreshTokens.revokeBySession(tenant_id, session_id,
revoked_at)`, implemented for kysely, drizzle and DynamoDB. Custom adapters must
  add it.

  **Revocation couples; lifetime does not.** A session _expiring_ still does not
  touch its refresh tokens, and cleanup still deletes each table on its own clock
  — a refresh token is designed to outlive its session, and cascading on SSO
  timeout would log out every long-lived native client. Only deliberate revocation
  cascades.

  This is a visible behavioural change: admins who revoke a session to end a
  browser login will now also end that session's refresh tokens, which is the
  intent.

### Patch Changes

- Updated dependencies [fb874ea]
  - @authhero/adapter-interfaces@4.10.0
  - @authhero/proxy@0.10.9

## 12.5.1

### Patch Changes

- 0a6d311: Make the refresh_tokens session_id backfill size-aware, and add a bulk SQL path.

  The chain migration backfilled row-at-a-time, which cannot complete on a large
  PlanetScale deployment: it is one query per row against the Cloudflare Workers
  1,000-subrequest cap, and its unordered page query re-scanned the table on every
  batch. It now measures the in-scope row count first, backfills in-process only
  below a threshold that fits inside one Worker invocation, and otherwise logs the
  location of the bulk path and completes instead of failing the whole chain on
  every deploy.

  The bulk path is a new set-based data migration at
  `migrate/data-migrations/refresh-token-session-id-backfill.sql`. It is scoped to
  tokens that are still exchangeable — rotated, revoked and expired rows are
  skipped, since retention deletes them anyway — and guards the organization
  extract with `JSON_VALID` so one malformed `auth_params` cannot abort a batch.

## 12.5.0

### Minor Changes

- 95f091a: Select refresh tokens by user with an exact predicate, not the Lucene grammar

  Both SQL adapters split a `q` filter on `OR` _before_ tokenizing it, so a
  user id containing `OR user_id:<other> OR` produced a clean middle clause
  that matched another user's rows. Quoting the value did not prevent this — the
  quotes only bracket the first and last fragments, leaving anything between
  them parsed as query syntax. On the bulk-revoke path that meant another user's
  tokens could be revoked.

  `RefreshTokenListParams` now carries `user_id` as a first-class exact
  predicate, and `RefreshTokensAdapter` gains
  `revokeByUser(tenant_id, user_id, revoked_at)`. Both compile to equality
  comparisons, so a user id is never parsed as a query. `revokeByUser` also skips
  rows that already carry a `revoked_at`, so a concurrent bulk revocation cannot
  overwrite the first one's audit timestamp — and it replaces an N+1 list-then-
  update loop with a single statement.

  Regression coverage runs against both the kysely and drizzle implementations.

- a748f96: Store the session and auth-event facts on refresh tokens (#1257, stage 2 of #1255)

  Adds five nullable columns to `refresh_tokens`, populated at mint and carried
  across rotation:
  - `session_id` — the authenticated session the token was issued under, Auth0's
    field of the same name. Deliberately **not** a foreign key and never part of
    a cascade delete: a refresh token is expected to outlive its session, so
    cleanup removes the session row first and this pointer is left to dangle. It
    carries revocation semantics only, which the next stage builds on.
  - `organization`, `auth_connection`, `auth_strategy` — auth-event facts
    denormalised from the login session. All are immutable for the life of the
    token, and the refresh grant currently resolves them at exchange time from a
    short-lived `login_sessions` row that is routinely cleaned up, silently
    yielding `undefined` when it is gone.

  The refresh grant reads these columns, preferring them over the login session
  and skipping that read entirely when `session_id` is present. Rows minted
  before this land keep every column null — the same state Auth0 represents with
  a null `session_id` — and fall back to the previous login-session lookup, so
  their behaviour is unchanged.

  **Migrations must run before the new code is deployed:** the code writes columns
  that have to exist. Older code against the new schema is fine, so a rolling
  deploy is safe in that direction only.

  A backfill ships alongside, populating the columns for existing tokens from
  their parent `login_sessions` row where it still exists; tokens whose parent
  has been cleaned up stay null. All four facts are written together or not at
  all — `session_id` is the marker the refresh grant reads to decide whether it
  still needs the login session, so setting it alone would make the grant skip a
  lookup it still needs.

  Also de-duplicates the kysely `refresh_tokens` row mapper, which was copied
  across `get`, `getByLookup` and `list`, into a single `toRefreshToken`.

### Patch Changes

- 0472ec4: Make user search by full email address an indexed lookup

  A bare `q` token on `GET /api/v2/users` was always turned into
  `LIKE '%token%'` across email, name and phone_number. A leading wildcard is
  unindexable, so searching for a user by email scanned every row in the tenant —
  twice when `include_totals=true`. A token that is a complete email address now
  resolves to an equality comparison against the email column alone, which the
  `(email, provider, tenant_id)` unique index serves as a seek. Partial terms
  ("@example.com", "jane") keep the substring behaviour.

  The totals count also runs alongside the page query instead of after it.

- a748f96: Add user refresh-token management, matching Auth0's contract.

  `GET /api/v2/users/{user_id}/refresh-tokens` lists a user's refresh tokens and
  `DELETE /api/v2/users/{user_id}/refresh-tokens` revokes all of them (204). The
  list supports Auth0's checkpoint pagination (`from`/`take` returning
  `{ tokens, next }`) as well as this codebase's offset style
  (`include_totals`/`page`/`per_page`), so both Auth0 SDK clients and the admin UI
  work against it. Responses carry only Auth0-equivalent fields: token secrets
  (`token_lookup`, `token_hash`) and internal rotation bookkeeping (`family_id`,
  `rotated_to`, `rotated_at`) are omitted.

  Unlike Auth0, the bulk delete soft-revokes (sets `revoked_at`) rather than
  removing rows, so the admin UI and the audit trail still show what was
  invalidated and when.

  The single-token routes are now also mounted at `/api/v2/refresh-tokens/{id}`,
  matching Auth0's hyphenated spelling; the existing `/api/v2/refresh_tokens/{id}`
  path stays as an alias.

  Adapters gain checkpoint pagination on `refreshTokens.list`, and the drizzle
  implementation's `include_totals` count no longer ignores the query filter (it
  reported the tenant-wide row count).

  The admin UI gains a "Refresh Tokens" tab on the user page with per-token revoke
  and a "Revoke all refresh tokens" button.

- Updated dependencies [0472ec4]
- Updated dependencies [c039bb9]
- Updated dependencies [95f091a]
- Updated dependencies [a748f96]
  - @authhero/adapter-interfaces@4.9.0
  - @authhero/proxy@0.10.8

## 12.4.2

### Patch Changes

- Updated dependencies [285af35]
  - @authhero/adapter-interfaces@4.8.1
  - @authhero/proxy@0.10.7

## 12.4.1

### Patch Changes

- Updated dependencies [8dff2d9]
  - @authhero/proxy@0.10.6

## 12.4.0

### Minor Changes

- 6d82d84: Add weekly refresh-token cohort retention analytics with optional client filtering

  New `GET /api/v2/analytics/refresh-token-retention` management endpoint (weeks 1-26, repeatable `client_id` filter), backed by an optional `refreshTokenRetention` method on the analytics adapter. Rotating refresh tokens are folded into rotation families before the cohort fold, so each unit represents a device/app that got a refresh token rather than each rotation. Implemented for the drizzle and kysely adapters.

### Patch Changes

- Updated dependencies [6d82d84]
  - @authhero/adapter-interfaces@4.8.0
  - @authhero/proxy@0.10.5

## 12.3.1

### Patch Changes

- 9c9fefe: Make role permission assignment and removal idempotent so the management API stops returning 500 for no-op changes.
  - `POST /api/v2/roles/{id}/permissions` returned 500 when re-assigning a permission the role already had. PlanetScale reports duplicate keys in the error message rather than as `ER_DUP_ENTRY` on `error.code`, so the kysely adapter rethrew the duplicate and the route surfaced it as "Failed to assign permissions to role".
  - `DELETE /api/v2/roles/{id}/permissions` returned 500 when removing a permission the role did not have: both the kysely and drizzle adapters resolved `false` when no rows matched, and the route treats `false` as an adapter failure. They now resolve `true`, matching the AWS adapter, and the interface documents the contract.
  - The drizzle adapter no longer deletes every permission on a role when `remove` is called with an empty array (`or()` over no predicates collapsed the where clause to tenant + role).

- Updated dependencies [060b2d5]
- Updated dependencies [9c9fefe]
- Updated dependencies [bed0939]
  - @authhero/adapter-interfaces@4.7.0
  - @authhero/proxy@0.10.4

## 12.3.0

### Minor Changes

- 3c960f4: Make page hooks a persistable hook type. The `post-user-login` dispatch for page hooks already existed, but there was no way to store one: the hook schema union had no page variant and neither adapter had the columns, so a page hook could only be injected by monkeypatching `hooks.list` (as the impersonation tests did).
  - `hookInsertSchema` / `hookSchema` gain a page variant with `page_id` (an enum — currently `impersonate` — so a misconfigured hook can't bounce logins to an arbitrary universal-login path) and the optional `permission_required` gate. Page hooks are restricted to the `post-user-login` trigger, the only point they can run.
  - The kysely and drizzle hooks tables gain nullable `page_id` / `permission_required` columns, with additive migrations.
  - The admin UI gains a "Page" hook type in the create form and details tab, listing the available pages and the permission gate, and shows `Page` in the hooks list.

  This lets the impersonation page be configured as an ordinary hook — including as an `inheritable` hook on a control-plane tenant, which surfaces it on every sub-tenant — instead of being hard-coded into a deployment's `onExecutePostLogin` config hook. That matters beyond configurability: a config hook that redirects returns before the tenant's database hooks are ever read, so a hard-coded impersonation redirect silently prevented form hooks from ever running for users holding the permission.

- 73e8fff: Add session cohort retention analytics. New `GET /api/v2/analytics/session-retention` management endpoint returns weekly session cohorts (sessions created per week × share still active N weeks later), computed from the sessions table's `created_at_ts`/`used_at_ts`. Implemented as an optional `sessionRetention` method on the analytics adapter (kysely + drizzle; adapters without it get a 501). The admin analytics page gains Overview/Retention tabs with a cohort retention heatmap.

### Patch Changes

- Updated dependencies [3c960f4]
- Updated dependencies [73e8fff]
  - @authhero/adapter-interfaces@4.6.0
  - @authhero/proxy@0.10.3

## 12.2.0

### Minor Changes

- 8b3e137: Add retention cleanup for action_executions

  The `action_executions` table grew without bound: a row is written for every
  action execution and nothing ever pruned them.
  - `ActionExecutionsAdapter` gains an optional `cleanup(olderThan)` method.
    Optional because some backends (DynamoDB TTL, Analytics Engine) expire rows
    themselves.
  - The kysely and drizzle adapters implement it as an indexed, chunked delete
    on `created_at_ts`, with a migration adding the index each was missing.
  - `runRetention` now sweeps `action_executions` (default: 30 days of history),
    skipping adapters without `cleanup`. A standalone `cleanupActionExecutions`
    helper is exported for deployments that sweep tables on separate schedules.

### Patch Changes

- Updated dependencies [8b3e137]
- Updated dependencies [c0d148a]
  - @authhero/adapter-interfaces@4.5.0
  - @authhero/proxy@0.10.2

## 12.1.0

### Minor Changes

- 5b31dcc: Add an opt-in "Last used" connection hint to the u2 universal-login identifier and login screens (#1138).
  - New `show_last_used_connection` flag on `promptSettings` (default `false`). When enabled, a successful login writes a per-tenant `httpOnly` cookie holding only the connection name (~1 year, never on failed auth), and the identifier/login screens badge the matching social connection button.
  - `provider_details` in the Forms schema gains `last_used` and a server-translated `last_used_label`.
  - The widget renders the badge via a new `button-social-badge` (and `button-social-badge-<provider>`) shadow part, leaving the documented `button-social-subtitle` `::part()` behaviour untouched.

- b7f67aa: Add SCIM 2.0 inbound-provisioning configuration plumbing (Phase 1 of #1191). Introduces three optional, tenant-scoped entities — `scimConfigurations` (one config per connection), `scimTokens` (hashed long-lived bearer tokens), and `scimExternalIds` (IdP `externalId` → `user_id` lookup) — with drizzle and kysely adapter implementations and migrations. Exposes the Auth0-parity management API under `/api/v2/connections/{id}/scim-configuration` (config CRUD, `default-mapping`, and token mint/list/delete), guarded by the existing `*:scim_config` / `*:scim_token` scopes and mounted only when the SCIM adapters are wired. Raw token secrets are returned once and stored only as SHA-256 hashes. The `/scim/v2` provisioning endpoints themselves land in Phase 2.
- 8af3eab: Add an Auth0-parity `blocked` flag to users. A blocked user cannot authenticate or refresh tokens: the password login path rejects with `USER_BLOCKED`, the refresh_token grant returns `invalid_grant`, and `createAuthTokens` fails closed for every other grant. Blocking a user via the management API (`PATCH /api/v2/users/{id}` with `blocked: true`) also revokes the user's sessions and refresh tokens, mirroring Auth0's session termination on block. The field is stored on both the drizzle and kysely adapters (nullable column, additive migrations). This is the prerequisite for SCIM `active: false` deprovisioning (#1191).

### Patch Changes

- Updated dependencies [5b31dcc]
- Updated dependencies [b7f67aa]
- Updated dependencies [52811ff]
- Updated dependencies [8af3eab]
  - @authhero/adapter-interfaces@4.4.0
  - @authhero/proxy@0.10.1

## 12.0.0

### Major Changes

- 47851c3: **License change: AuthHero is now dual-licensed (AGPL-3.0-only or commercial).**

  The core server and its runtime packages (`authhero`, the database adapters, `saml`,
  `multi-tenancy`, `proxy`, `@authhero/admin`) are now licensed **AGPL-3.0-only**, with
  commercial licenses available. The integration surfaces stay permissive:
  `@authhero/adapter-interfaces`, `create-authhero` (and the apps it scaffolds), and
  `@authhero/widget` are **MIT** — using these packages on their own imposes no AGPL
  obligations on your code. Use of the AGPL-licensed packages remains subject to
  AGPL-3.0-only (or a commercial license).

  Versions published before this release remain available under their original MIT
  terms. See LICENSING.md in the repository for the full model, and CLA.md for the
  contributor agreement that keeps dual licensing possible.

### Patch Changes

- Updated dependencies [47851c3]
- Updated dependencies [f1cbb4c]
- Updated dependencies [a5cb3a3]
  - @authhero/adapter-interfaces@4.3.0
  - @authhero/proxy@0.10.0

## 11.21.1

### Patch Changes

- c3c4546: chore: apply repo-wide Prettier formatting

  Formatting-only sweep, no behavior change. Generated output (Stencil loader/hydrate,
  drizzle-kit migration metadata, the built tailwind CSS blob) is now listed in
  `.prettierignore` so it is not reformatted on every build, and `lint-staged` runs in
  the pre-commit hook to keep formatting from drifting again.

- 089c6d2: Stop enforcing phone-number uniqueness across every provider (#1162).

  A phone number only _identifies_ a user on the passwordless `sms` connection;
  for every other provider it is ordinary profile data that people legitimately
  share (placeholder / switchboard / family numbers). The blanket
  `unique (phone_number, provider, tenant_id)` constraint therefore treated real,
  distinct users as duplicates.
  - `@authhero/kysely-adapter`: removed the `restore_unique_phone_provider`
    migration shipped in 11.21.0. Besides the wrong scope, its dedupe `DELETE`
    used a row-value `NOT IN` that exceeds PlanetScale's statement timeout (which
    is why production rolled it back and stayed intact). All environments have
    been cleaned of it, so it is deleted outright. The kysely baseline never
    carried a phone unique index.
  - `@authhero/drizzle`: removed the `unique_phone_provider` index from the
    SQLite/D1 schema so tenant D1s no longer reject non-`sms` signups that reuse a
    phone. Migrations were consolidated into a single fresh `0000_init`. The
    non-unique `users_phone_tenant_provider_index` lookup index and the
    `unique_email_provider` / `unique_username_provider` indexes are unchanged.
  - `authhero`: sms-phone uniqueness is now enforced at the application layer
    (Auth0-style, at lookup) on the management API user-create path, so creating a
    second `sms` user with an existing phone still returns 409 without relying on
    a database constraint.

- Updated dependencies [c3c4546]
  - @authhero/adapter-interfaces@4.2.1
  - @authhero/proxy@0.9.6

## 11.21.0

### Minor Changes

- d27d72a: Squash the migration set into a production-derived baseline

  The 183 historical migrations are replaced by a single baseline generated from
  the live production schema, plus two migrations on top of it. The set could not
  be replayed from scratch on MySQL anyway — two 2023 migrations both name a
  foreign key `user_id_constraint`, which MySQL scopes per-database, so a fresh
  replay died at migration 7 of 183.

  **This is breaking for existing databases.** `migrateToLatest` will fail with
  kysely's corrupted-migrations error against any database that ran the old set,
  because its history records 181 migrations that no longer exist. There is no
  reconcile path in this release: fresh databases work, existing ones need their
  `kysely_migration` history rewritten (181 rows -> 3) before upgrading.

  The baseline is a snapshot of production rather than a replay of the migrations,
  so a fresh database now matches production instead of matching the old set. Where
  they had drifted, production wins: `users` is keyed `(tenant_id, user_id)`, some
  columns are narrower (`users.locale` varchar(64), `themes.themeId` varchar(21)),
  and the `logs` date/tenant/user indexes are present.

  Three things production had lost are restored, since dropping them would have
  been a silent regression rather than a snapshot:
  - The 17 `tenant_id -> tenants` cascades. Declared inline by the historical set
    and created on SQLite, but silently ignored by Vitess, so production reports
    no trace of them. They live in the baseline because neither engine can add a
    foreign key afterwards — SQLite has no `ALTER TABLE ADD CONSTRAINT`, and on
    PlanetScale foreign-key DDL is precisely what does not work.
  - `unique_phone_provider`, declared since the first migration in 2022 and absent
    from production. `POST /api/v2/users` returns 409 on a duplicate phone number
    by catching this constraint's violation; without it the endpoint returned 201
    and created a second user.
  - `codes.expires_at_ts` and its index, which landed after the snapshot was
    captured.

  `migrateDown` now reverts the baseline as a single step, which drops every table.
  Against a populated database that is a wipe, not a rollback.

## 11.20.0

### Minor Changes

- be34110: Give `codes` a retention story so the table stops growing without bound (#1155).

  `codes` rows are short-lived by design but nothing ever pruned them, so every deployment accumulated them forever — one real deployment reached ~2.5M rows of which essentially 100% were expired.
  - `CodesAdapter` gains a required `cleanup(olderThan)` method, and `authhero` exports a `cleanupCodes(codes, { retentionDays })` helper to drive it from a scheduled handler, mirroring `cleanupOutbox`. **If you maintain a custom adapter, you must implement `cleanup`.**
  - The kysely adapter gains a `2026-07-16T12:00:00_codes_expires_at_ts` migration adding an indexed numeric `expires_at_ts` twin of `expires_at`, so sweeps no longer scan the table. It prunes already-expired rows _before_ adding the index, so it stays cheap on a table that has already grown large, and backfills the small remainder.
  - The drizzle adapter sweeps its existing indexed `expires_at` column and needs no migration. The AWS adapter is a no-op — DynamoDB already expires codes via a native `ttl`.

  Scheduling `cleanupCodes` is what keeps the table in check; the migration is a one-time catch-up. See the new Data Retention deployment guide for the full set of tables that need sweeping.

### Patch Changes

- 9b3234a: Add the `control_plane_comm_keys` migration: the registry of per-tenant control-plane-communication public keys, so a WFP shard's write-through calls can be verified locally by the control plane (#1139).
- Updated dependencies [be34110]
  - @authhero/adapter-interfaces@4.2.0
  - @authhero/proxy@0.9.5

## 11.19.0

### Minor Changes

- 32ceb43: feat(pagination): checkpoint (from/take + opaque next cursor) on GET /users, and align the default page size with Auth0 (#1098)
  - `GET /users` now supports keyset (checkpoint) pagination via `from`/`take`, returning `{ users, next }` with an opaque cursor that is absent on the last page. This is a deliberate superset of Auth0, which only offers offset paging on /users and caps it at 1000 results — full-tenant walks no longer need export jobs. Offset paging (`page`/`per_page` + totals) is unchanged.
  - In checkpoint mode, `q` filters stay in effect and `created_at` asc/desc is sortable (`user_id` is the unique tiebreaker). The cursor records the sort it was minted under; replaying it with a different sort returns 400. Unsupported sort columns return 400.
  - Linked accounts remain folded into their primary user's `identities` during cursor walks and never appear as top-level rows.
  - The default page size for offset pagination is now 50 (was 10), matching Auth0's documented default. Requests that pass an explicit `per_page` are unaffected.
  - kysely: the shared keyset helper now accepts table-qualified sort/id columns for queries with joins.

### Patch Changes

- Updated dependencies [32ceb43]
  - @authhero/adapter-interfaces@4.1.0
  - @authhero/proxy@0.9.4

## 11.18.1

### Patch Changes

- fb0110a: Raise the hono peer dependency range from `^4.6.8` to `^4.12.30` so consumers resolve a hono version with the patched CORS middleware (reflected any Origin with credentials when origin defaulted to wildcard).

## 11.18.0

### Minor Changes

- 5ede4a0: Add `GET /roles/{id}/users` to the management API with Auth0-style checkpoint pagination

  The endpoint returns the distinct users assigned to a role (per-organization assignments collapsed), as user summaries (`user_id`, `email`, `name`, `picture`). It supports the bare array, `include_totals` and checkpoint (`from`/`take` + opaque `next` cursor) response shapes, matching Auth0 — which requires checkpoint pagination on this endpoint past 1000 results.

  Breaking (adapter-interfaces): `UserRolesAdapter` gains a required `listUsers(tenantId, roleId, params)` method, so custom adapter implementations must add it. It is implemented with keyset pagination in the kysely and drizzle adapters. The aws/DynamoDB adapter throws an explicit not-implemented error (its key layout has no index by role), mirroring the actions adapters.

### Patch Changes

- Updated dependencies [da635f1]
- Updated dependencies [5ede4a0]
  - @authhero/adapter-interfaces@4.0.0
  - @authhero/proxy@0.9.3

## 11.17.1

### Patch Changes

- Updated dependencies [dbb6e70]
  - @authhero/adapter-interfaces@3.12.0
  - @authhero/proxy@0.9.2

## 11.17.0

### Minor Changes

- 953739e: `GET /clients` now supports true keyset (checkpoint) pagination with an opaque `next` cursor.

  Auth0 documents `/clients` as a checkpoint endpoint, but our implementation treated `from` as a numeric SQL offset and never returned `next`. The kysely and drizzle adapters now branch to the shared keyset paginator (created_at desc, client_id tiebreaker) when `from`/`take` is present, and the endpoint returns `{ clients, next }` in that mode. Offset pagination (`page`/`per_page` + `total`), used by the admin UI, is unchanged.

  The drizzle adapter's list response is also aligned with the adapter contract: totals are now returned as a nested `totals` object (previously flattened and dropped by the management API), `length` reflects the returned page rather than the total count, and the `include_totals` count now honors the `q` filter.

- 4a549c2: `GET /logs` now supports true keyset (checkpoint) pagination with an opaque `next` cursor.

  Auth0 documents `/logs` as a checkpoint endpoint, but our implementation only supported `page`/`per_page` offsets. The kysely and drizzle adapters now branch to the shared keyset paginator (date desc by default, log_id tiebreaker) when `from`/`take` is present, and the endpoint returns `{ logs, next }` in that mode. As a superset of Auth0 — which ignores `q`/`sort` under `from`/`take` on `/logs` — `q` and `from_date`/`to_date` filters stay in effect during a cursor walk, and sorting by `date` (asc/desc) is honored; other sort columns are rejected with a 400 rather than silently ignored.

  To make sort-aware cursors safe, the cursor payload gains an optional sort-key field (`k`): a token minted under one sort that is replayed under a different sort is rejected with a 400 instead of returning pages from the wrong position.

  The management API error handler now duck-types HTTPException-like errors (numeric `status` + `getResponse`) instead of `instanceof HTTPException`, so 4xx errors thrown inside the bundled kysely/drizzle adapters map to proper HTTP responses rather than escaping as 500s.

### Patch Changes

- 5dc1e8d: Stop bundling private copies of shared dependencies into the adapter dists.

  Rollup's `external` array does exact string matching, so subpath imports slipped into the bundles even when the bare package was listed: kysely inlined `hono/http-exception`, parts of `kysely` itself, and the whole `@authhero/proxy` workspace dep; aws inlined `hono/http-exception` and `nanoid`; drizzle had no externals at all and bundled everything (dist shrinks from ~520 kB to ~172 kB). All three configs now use a subpath-aware external function, the same pattern `@authhero/multi-tenancy` and `@authhero/cloudflare` already use.

  The user-visible consequence of the old behavior: HTTPExceptions thrown inside an adapter had a different class identity than the host app's `HTTPException`, so `instanceof` checks in error handlers failed and adapter-thrown 4xx errors could surface as 500s. Fresh builds now share the host's hono. (The management API also duck-types these errors since the `GET /logs` keyset PR, so older published adapter versions remain handled.)

- 7fb85fb: Extract the SQL-adapter helpers that were duplicated between the kysely and drizzle packages into @authhero/adapter-interfaces. The SQL-specific helpers — date conversion (dbDateToIso, isoToDbDate, convertDatesToAdapter, nowIso) and row/entity transforms (stringifyProperties, booleanToInt, removeUndefinedAndNull, removeNullProperties, stringifyIfDefined, getCountAsInt) — are published under the new `@authhero/adapter-interfaces/sql` subpath so they stay out of the main adapter-contract surface; the Lucene query sanitizer (sanitizeLuceneQuery) lives in the main export since any adapter implementing the `list({ q })` contract needs it. The kysely and drizzle modules re-export the shared implementations, so their public APIs are unchanged.
- Updated dependencies [4a549c2]
- Updated dependencies [7fb85fb]
  - @authhero/adapter-interfaces@3.11.0
  - @authhero/proxy@0.9.1

## 11.16.0

### Minor Changes

- 0e6acf4: Add Auth0-style keyset (checkpoint) pagination with an opaque `next` cursor.

  List endpoints previously treated the `from` parameter as a numeric SQL offset, which diverges from Auth0 (where `from` is the opaque `next` token from the prior response) and is unstable under concurrent writes. Organization and organization-members listing now support true keyset pagination:
  - `adapter-interfaces` exposes `encodeCursor`/`decodeCursor` and a `next` field on the list-response contract. `from` is documented as an opaque cursor.
  - kysely and drizzle gain a shared keyset paginator (`(sortColumn, id)` row-value comparison, `take + 1` look-ahead to emit `next`). Offset pagination (`page`/`per_page` + `total`), used by the admin UI, is unchanged.
  - `GET /organizations`, `GET /organizations/{id}/members` and `GET /client-grants` return `{ items, next }` when called with `from`/`take`, and keep the offset shape for `page`/`per_page`. These are the endpoints Auth0 documents as checkpoint pagination.

  This fixes `GET /organizations/{id}/members` being capped at 10 (the Auth0 SDK sends `from`/`take`) and lets clients page the full set via the cursor. `client-grants` previously faked keyset by translating `from` into a `id:>` filter and never returned `next`; it now uses the shared paginator. The admin UI's org-members view switches to offset pagination so it keeps numbered pages and totals.

  Other list endpoints keep offset pagination unchanged; they can adopt the shared keyset helper later without a contract change.

### Patch Changes

- 161cdc9: Ignore an unmapped `sort_by` in `users.list()` instead of passing it through to SQL. A request like `sort=id:1` (where `id` isn't a users column) produced an unqualified `order by id`, which MySQL/Vitess rejects with "Unknown column 'id' in 'order clause'" once `user_activity` is joined. Unknown sort fields are now dropped, matching the drizzle adapter.
- Updated dependencies [0e6acf4]
- Updated dependencies [11ef0a5]
  - @authhero/adapter-interfaces@3.10.0
  - @authhero/proxy@0.9.0

## 11.15.0

### Minor Changes

- 4867c22: Make the outbox transactional: hook events now commit atomically with the user write (#1057).

  Previously the `hook.post-user-registration` / `hook.post-user-deletion` outbox event was written as a standalone insert _after_ the user commit closed, then awaited by the outbox middleware with `Promise.allSettled` + `console.error`. A failed enqueue — or a worker crash/eviction between the two writes — silently dropped the event, so the outbox pattern's defining guarantee ("business row and event row commit together or not at all") did not hold.
  - **adapter-interfaces**: `rawCreate`, `update`, and `remove` accept an optional `WriteOptions.outboxEvents` (a new `OutboxEventInsert` — an audit event with a caller-assigned `id`). Adapters must persist these in the same atomic unit as the business write.
  - **drizzle**: the companion outbox insert is appended to the existing `runAtomic` batch, so on D1 the user row and its event land in a single `db.batch()` (and one `BEGIN/COMMIT` on better-sqlite3). On `remove`, the companion event is only appended when the primary user actually exists (checked via the same pre-batch read that collects linked IDs), so deleting a non-existent user can't strand an orphaned `hook.post-user-deletion` event. Also fixes a latent bug where `outbox.create` wrote `undefined` into the NOT NULL `aggregate_type`/`aggregate_id` columns — these now derive from the event's `target`, matching kysely.
  - **kysely**: the companion event is inserted inside the same transaction as the user write.
  - **authhero**: the post-registration event is built in `commitUserHook` from the committed user and the post-deletion event is passed into `remove`, then relayed for delivery only after the write commits. A race-loser whose `rawCreate` rolls back no longer strands an event. When the outbox is not configured, dispatch still falls back to inline webhook invocation.

  Behavior change: the `hook.post-user-registration` payload now describes the committed user rather than the post-template-hook result, so mutations made by post-registration hooks (e.g. `account-linking`) are no longer reflected in that event's payload.

### Patch Changes

- Updated dependencies [4867c22]
  - @authhero/adapter-interfaces@3.9.0
  - @authhero/proxy@0.8.5

## 11.14.2

### Patch Changes

- 730c0b0: Remove the legacy `login_count` transition shim from the kysely users adapter. Now that the o080 migration (drop of `last_login`/`last_ip`/`login_count` from the `users` table) has run in every environment, `users/create.ts` no longer sniffs driver error strings to retry with a legacy `login_count` value, and `sqlUserSchema` no longer carries the optional `login_count` column.

## 11.14.1

### Patch Changes

- 5dddd72: Persist the full user profile on `POST /users`. The management-api create handler previously hand-copied a whitelist of fields and silently dropped the rest (`given_name`, `family_name`, `nickname`, `picture`, `locale`, `gender`, `birthdate`, `zoneinfo`, `website`, `middle_name`, `preferred_username`, `app_metadata`, `user_metadata`, `address`, etc.) even though they are valid on the schema and the adapter already stores them — forcing a create-then-PATCH workaround. It now forwards all validated profile fields, matching Auth0 and the `PATCH /users` behaviour. Also fixes the kysely adapter's `create` to return `app_metadata`/`user_metadata` as objects (not serialized JSON strings) so the create response matches `get`/`list`.

## 11.14.0

### Minor Changes

- ab4c324: Remove `themes.list` from the ThemesAdapter interface and its kysely/drizzle/aws implementations. Auth0 only supports a single "default" theme per tenant and nothing besides the tenant export used `list`, so the export now reads `themes.get(tenant_id, "default")` instead. This also fixes tenant export failing with `themes.list is not a function` against deployments that override the themes adapter with a partial implementation (e.g. a vendor-settings-backed one that only implements `get`/`create`/`update`/`remove`).

### Patch Changes

- e358192: Fix tenant log identity fields so logs match what Auth0 records
  - SUCCESS_LOGIN logs no longer record the strategy (e.g. "okta") as the `connection`; the connection name actually used (e.g. "Okta-Warner") wins, resolved via the login session's `auth_connection`.
  - `logMessage` now resolves `connection_id`, `client_name` and `user_name` from the data layer when the caller doesn't supply them, instead of hardcoding empty strings. Applies to every log/audit event, including the outbox path.
  - Token endpoint success logs (`seacft`, `serft`, …) now carry `connection`, `strategy`, `strategy_type`, `user_name` and `client_name`.
  - The password flow sets `ctx.var.connection` to the tenant's actual password connection name (resolved from the realm against the client's connections) instead of the user record's legacy provider literal (`auth0`/`auth2`) or the generic `Username-Password-Authentication` literal.
  - Audit events gained optional `connection_id`/`client_name` fields, mapped through to stored logs.
  - The kysely logs adapter returns the stored `client_name` instead of always returning `""`.

- Updated dependencies [378e918]
- Updated dependencies [e358192]
- Updated dependencies [ab4c324]
  - @authhero/adapter-interfaces@3.8.0
  - @authhero/proxy@0.8.4

## 11.13.1

### Patch Changes

- b83ae9f: Surface the `spm` (Success Password Migration) log type: add a `password-migrations` analytics resource (`GET /api/v2/analytics/password-migrations`) backed by the drizzle, kysely, and Analytics Engine adapters, show it as "Password Migrations" on the admin analytics page, add `spm` to the admin logs type filter, and sort both the logs type filter and the analytics resource dropdown alphabetically.
- Updated dependencies [b83ae9f]
  - @authhero/adapter-interfaces@3.7.0
  - @authhero/proxy@0.8.3

## 11.13.0

### Minor Changes

- 5b50504: Add control-plane data model for durable tenant lifecycle operations (issue #1026): new `tenant_operations`, `tenant_operation_events` (append-only), and `rollouts` entities with optional `tenantOperations`, `tenantOperationEvents`, and `rollouts` adapters in `DataAdapters`. The tenant row's provisioning fields remain the current-state snapshot; these tables are the history explaining how it got there.

  These are control-plane-only tables. In the drizzle adapter they live in a separate `drizzle-control-plane/` migration set (own journal; apply with `migrationsTable: "__drizzle_migrations_control_plane"`) so WFP tenant D1s — which apply everything in `drizzle/` — never get them, and `createAdapters(db, { controlPlane: true })` opts a control-plane deployment into the new adapters. The kysely adapter (control-plane databases only) carries them in its normal migration chain.

### Patch Changes

- ca24c50: Keep user creation working on databases that have not yet run the o080 drop migration. On those schemas users.login_count still exists as NOT NULL without a default, so the post-#1003 insert (which omits it) fails on MySQL strict mode with errno 1364. create() now detects the legacy column from the failed insert, retries with login_count supplied, and caches the schema state per Kysely instance — flipping back automatically once the column is dropped, so the o080 migration can run later without a coordinated deploy.
- Updated dependencies [5b50504]
  - @authhero/adapter-interfaces@3.6.0
  - @authhero/proxy@0.8.2

## 11.12.0

### Minor Changes

- fb431a9: Cut login-activity counters over to the user_activity table (contract phase of #1003)
  - `authhero`: `postUserLoginHook` now writes `last_login`/`last_ip`/`login_count` to `data.userActivity` when the adapter provides it (falling back to `users.update` for third-party adapters that don't). This removes the per-login rewrite of the users row and its user-update decorator chain from the login path.
  - `@authhero/kysely-adapter`: `users.get`/`users.list` now LEFT JOIN `user_activity` for the activity fields (missing row = never logged in, `login_count` 0); filtering and sorting on those fields via `q`/`sort` still works. `users.create`/`users.update` route any activity fields they receive to `user_activity`. A new migration drops the legacy `last_login`/`last_ip`/`login_count` columns from `users` — run the user_activity backfill script against each environment **before** applying it, since the drop discards any values that were never copied.

## 11.11.0

### Minor Changes

- 028f2b5: Add a `user_activity` table and clean up `users` column types (issue #1003).

  Schema-only, forward-only migration — no data is moved or backfilled yet:
  - Converts the large, non-indexed `users` columns `profileData`, `picture`, and `app_metadata` from `varchar` to `TEXT` (so enriched profile data is no longer capped/truncated and InnoDB row-size pressure is relieved). `app_metadata` keeps its `'{}'` default via a MySQL 8 expression default.
  - Right-sizes oversized `users` varchars: `created_at`/`updated_at` → `varchar(35)`, `locale` → `varchar(64)`.
  - Adds an empty `user_activity` entity (keyed `(tenant_id, user_id)`, FK to `users` with `ON DELETE CASCADE`) to hold the write-often counters (`last_login`, `last_ip`, `login_count`, `failed_logins`, `last_password_reset`).
  - Implements the `userActivity` adapter (`get` + merge-`upsert`) and wires it into `createAdapters`.

  The login flow now double-writes the login counters to `user_activity` (expand phase). Reads still come from the legacy `users` columns; the read cutover, backfill, and column drops ship in a follow-up PR.

### Patch Changes

- Updated dependencies [028f2b5]
  - @authhero/adapter-interfaces@3.5.0
  - @authhero/proxy@0.8.1

## 11.10.2

### Patch Changes

- Updated dependencies [2d20db2]
  - @authhero/proxy@0.8.0

## 11.10.1

### Patch Changes

- 8c75922: Add five new analytics metrics to the `/analytics/{resource}` API and the admin
  Analytics dropdown: Logouts (`slo`, `flo`), Password Changes (`scp`, `fcp`,
  `scpr`, `fcpr`), MFA (`gd_auth_succeed`, `gd_auth_failed`, `gd_auth_rejected`),
  Email Verifications (`sv`, `fv`, `svr`, `fvr`) and Codes Sent (`cls`, `cs`).
  Each is computed from the existing `logs` table — like the existing login/signup
  metrics — and supports the same `time`, `connection`, `client_id`, `user_type`
  and `event` group-by dimensions, so success/failure can be split via
  `group_by=event`. Wired through the kysely, drizzle and Cloudflare Analytics
  Engine adapters.
- 892c7bf: Fix log filtering crashes and missing matches on `q` queries:
  - Values containing Lucene-reserved characters (e.g. a `-`) returned no rows. Clients escape filter values per Lucene rules (a dash becomes `\-`) and quote them, but `luceneFilter` stripped the quotes without reversing the escaping, so exact-match comparisons ran against a backslash-prefixed literal. Lucene escape sequences are now unescaped before the value is used.
  - A free-text term containing a `:` (e.g. a timestamp like `2024-01-01T10:00:00`) or a clause referencing a non-column (e.g. `success`) was misparsed as a column reference and crashed the request with a SQL error. `logs.list` now sanitizes `q` against an allowlist of real columns (as `users`/`organizations` already do) before filtering.
  - Free-text log search now also matches `description` (substring), so searching for a user's email finds failed-login events that happened before any user record existed.

- Updated dependencies [8c75922]
  - @authhero/adapter-interfaces@3.4.1
  - @authhero/proxy@0.7.5

## 11.10.0

### Minor Changes

- 9b7879c: Add tenant export/import for migrating a tenant between databases (e.g.
  PlanetScale → a per-tenant Workers-for-Platforms D1).
  - New `GET /api/v2/tenant-data/export` streams a gzipped JSON-lines export of a
    tenant's durable data (one `{ entity, data }` record per line). Password
    hashes are excluded unless `?include_password_hashes=true` is set, which
    requires the additional `read:user_password_hashes` scope. Signing keys and
    ephemeral/audit tables (sessions, refresh tokens, codes, login sessions, logs)
    are never exported.
  - New `POST /api/v2/tenant-data/import` replays an export (gzipped or plain
    JSON-lines) into the current tenant in FK-safe order, returning per-entity
    counts and any non-fatal per-row errors. Importing password hashes requires
    the `create:user_password_hashes` scope. Both operations are written to the
    tenant audit log.
  - Every durable entity adapter's `create`/`set`/`assign` now accepts an
    optional `options.importMetadata` argument so an import can faithfully
    preserve the source row's primary id and `created_at`/`updated_at`. These
    values are NOT part of any public insert schema and cannot be set through the
    normal management-API write routes — only the import path passes them.
  - Added `themes.list(tenant_id)` to the themes adapter (kysely, drizzle, aws).

### Patch Changes

- Updated dependencies [9b7879c]
  - @authhero/adapter-interfaces@3.4.0
  - @authhero/proxy@0.7.4

## 11.9.0

### Minor Changes

- 780d524: Track WFP tenant code + database versions on the control plane, and add an upgrade path.

  The tenant row now records what a Workers-for-Platforms tenant is running so the
  control plane can detect drift and drive upgrades:
  - New `database_version` field (the latest migration applied — the schema
    version the deployed bundle targets), alongside the existing
    `worker_version` and `bundle_configuration` fields, which are now actually
    populated.
  - `createCloudflareWfpD1Provisioner` gains `bundleConfiguration` and
    `workerVersion` options (supplied by the operator at build time) and returns
    all three versions in its `ProvisionResult`. The provisioning hook writes them
    back to the tenant row.
  - `createWfpTenantProvisioningHook` gains `onUpgrade(tenantId)`: re-uploads the
    current bundle, reconciles any pending migrations, re-runs the defaults seed,
    and rewrites the recorded versions (marking `provisioning_state` `pending`
    while in flight, `ready`/`failed` on completion).
  - New `POST /api/v2/tenants/{id}/redeploy` management endpoint (control-plane
    only), wired via the new `tenantUpgrade` init option, triggers the upgrade and
    returns the refreshed tenant. Returns `501` when no upgrade handler is
    configured.

### Patch Changes

- Updated dependencies [780d524]
  - @authhero/adapter-interfaces@3.3.0
  - @authhero/proxy@0.7.3

## 11.8.11

### Patch Changes

- cd3d8f4: Keep the parent `login_session` alive when a session is created or renewed.
  Previously only `refresh_tokens` extended their `login_session`'s expiry, so a
  long-lived session could outlive its `login_session` and be orphaned when
  cleanup reaped the `login_session`. `sessions.create` and `sessions.update` now
  bump the parent `login_session`'s `expires_at` (never shortening), mirroring the
  `refresh_tokens` behavior.

## 11.8.10

### Patch Changes

- Updated dependencies [6d19200]
  - @authhero/adapter-interfaces@3.2.0
  - @authhero/proxy@0.7.2

## 11.8.9

### Patch Changes

- e0d6e50: Add `rollup` as an explicit devDependency so the build works on CI where the peer dependency of `rollup-plugin-dts` is not auto-hoisted.
- Updated dependencies [e0d6e50]
  - @authhero/proxy@0.7.1

## 11.8.8

### Patch Changes

- Updated dependencies [aedf807]
- Updated dependencies [aedf807]
  - @authhero/adapter-interfaces@3.1.1
  - @authhero/proxy@0.7.0

## 11.8.7

### Patch Changes

- Updated dependencies [fe4941f]
  - @authhero/proxy@0.6.0

## 11.8.6

### Patch Changes

- f64c7c9: Return 409 instead of 500 when creating a tenant whose ID already exists on PlanetScale (MySQL). The duplicate-key detection in `tenants.create` was matching on the lowercase "duplicate key" substring and a few SQLite codes, neither of which fires for PlanetScale's "Duplicate entry '...' for key 'PRIMARY'" message. Broaden detection to cover the MySQL message text plus `ER_DUP_ENTRY`, the SQLite extended codes (`SQLITE_CONSTRAINT_UNIQUE`, `SQLITE_CONSTRAINT_PRIMARYKEY`), D1's `AlreadyExists`, and the PostgreSQL `23505` SQLSTATE — mirroring what `organizations.create` already does.

## 11.8.5

### Patch Changes

- Updated dependencies [429f88a]
  - @authhero/adapter-interfaces@3.1.0
  - @authhero/proxy@0.5.1

## 11.8.4

### Patch Changes

- 3db954d: Make the database authoritative for custom-domain reads. The Cloudflare wrapper's `list()` now reads straight from the DB instead of fanning out a per-row Cloudflare API call — removing the silent-drop hazard that emptied the admin UI whenever a single Cloudflare GET failed (404, schema mismatch, rate-limit). `create()` and `uploadCertificate()` now mirror the mapped Cloudflare-derived state (`status`, `verification`) back to the DB so list/get can render without depending on Cloudflare being reachable. The kysely `list()` adapter now parses the stored `verification` JSON.

## 11.8.3

### Patch Changes

- Updated dependencies [ac8a7a2]
- Updated dependencies [ac8a7a2]
  - @authhero/proxy@0.5.0

## 11.8.2

### Patch Changes

- Updated dependencies [3482bd3]
- Updated dependencies [8b8b117]
  - @authhero/adapter-interfaces@3.0.0
  - @authhero/proxy@0.4.5

## 11.8.1

### Patch Changes

- Updated dependencies [d45a6b6]
  - @authhero/adapter-interfaces@2.13.1
  - @authhero/proxy@0.4.4

## 11.8.0

### Minor Changes

- 7a0606f: Add tenant deployment / provisioning fields (`deployment_type`, `provisioning_state`, `bundle_configuration`, `worker_version`, `worker_script_name`, `storage_kind`, `d1_database_id`, plus `provisioning_error` and `provisioning_state_changed_at`). Existing tenants default to `shared` / `ready` via DB-level defaults; no behavior change.

  Adds a `TenantProvisioner` adapter interface (`packages/authhero/src/provisioning`) and a `NoopTenantProvisioner` implementation, exposed via `AuthHeroConfig.provisioner`. Lays the groundwork for provisioning per-tenant Cloudflare Workers from the control-plane API; the noop is correct for `shared` tenants and stands in until the WFP provisioner is wired in.

### Patch Changes

- Updated dependencies [7a0606f]
  - @authhero/adapter-interfaces@2.13.0
  - @authhero/proxy@0.4.3

## 11.7.0

### Minor Changes

- 64e5f01: Update migrations to match planetscale

### Patch Changes

- Updated dependencies [64e5f01]
  - @authhero/adapter-interfaces@2.12.0
  - @authhero/proxy@0.4.2

## 11.6.0

### Minor Changes

- 9149210: Enforce OAuth consent for third-party clients on both silent and interactive auth flows.
  - `client.is_first_party` now defaults to `true`. A new kysely migration flips existing clients to `is_first_party = true`, preserving today's no-consent UX. Clients that should be treated as third-party must now set `is_first_party = false` explicitly.
  - New `grants` table and `GrantsAdapter` interface store granted scope per `(tenant, user, clientID, audience)`. Wire shape matches Auth0's `/api/v2/grants` exactly — including the `clientID` (camelCase) field name.
  - Silent auth (`prompt=none`) for a third-party client returns the OIDC `consent_required` error when the requested scopes are not covered by a stored grant. Basic OIDC scopes (`openid`, `profile`, `email`) are exempt.
  - Interactive auth for a third-party client redirects to a new `/u2/consent` screen before issuing a code. Approving the screen records the grant and resumes the original flow.
  - New `LoginSessionState.AWAITING_CONSENT` with `REQUIRE_CONSENT` / `COMPLETE_CONSENT` transitions.
  - Management API: `GET /api/v2/grants`, `DELETE /api/v2/grants/{id}`, and `DELETE /api/v2/grants?user_id=...` — mirrors Auth0's surface. The earlier `/users/{id}/consents` endpoint has been removed.
  - Admin UI: new read-only "Grants" tab on the user detail page.

### Patch Changes

- b195d31: Outbox-driven replication of `custom_domains` and `proxy_routes` mutations to a global proxy control plane.
  - New `ControlPlaneSyncDestination` and `controlPlaneSync` config block on `AuthHeroConfig`. When configured, every successful create/update/delete on the tenant shard enqueues a `controlplane.sync.*` outbox event that POSTs to `${baseUrl}/api/v2/proxy/control-plane/sync` on the control-plane instance. No-op for single-DB deployments.
  - New `POST /api/v2/proxy/control-plane/sync` endpoint mounted when `proxyControlPlane.applySyncEvents` is provided. New `createApplySyncEvents({ customDomains, proxyRoutes })` factory wires an idempotent adapter-backed receiver — handles duplicate creates, out-of-order updates, and deletes of already-removed rows.
  - `proxyRouteInsertSchema` gains an optional `id` field so the receiver can preserve the source-shard id; the `@authhero/kysely-adapter` and `@authhero/drizzle` `proxyRoutes.create` adapters now use `input.id` when supplied (falling back to `nanoid()`).
  - `LogsDestination` and `LogStreamDestination` filters extended to exclude `controlplane.sync.*` events so replication tasks don't pollute audit logs.

- c6df0a9: Widen `user_permissions.resource_server_identifier` from `varchar(21)` back to `varchar(191)`. The 2025-09-11 migration that added `organization_id` accidentally narrowed the column, causing inserts of typical identifiers (URLs, URNs longer than 21 chars such as `urn:authhero:management`) to fail on MySQL/PlanetScale with "Data too long for column", which surfaced as a 500 from `POST /api/v2/users/:user_id/permissions`.
- Updated dependencies [b195d31]
- Updated dependencies [9149210]
  - @authhero/adapter-interfaces@2.11.0
  - @authhero/proxy@0.4.1

## 11.5.4

### Patch Changes

- Updated dependencies [6f4477f]
  - @authhero/proxy@0.4.0

## 11.5.3

### Patch Changes

- Updated dependencies [3bef633]
- Updated dependencies [3bef633]
  - @authhero/adapter-interfaces@2.10.0
  - @authhero/proxy@0.3.3

## 11.5.2

### Patch Changes

- Updated dependencies [1fb1bd1]
  - @authhero/adapter-interfaces@2.9.1
  - @authhero/proxy@0.3.2

## 11.5.1

### Patch Changes

- Updated dependencies [8b9ef23]
  - @authhero/adapter-interfaces@2.9.0
  - @authhero/proxy@0.3.1

## 11.5.0

### Minor Changes

- 1b7a39b: Add a `proxy_routes` table and adapter implementation. The standard migration set (`migrateToLatest`) now creates the table, and `createAdapters(db).proxyRoutes` implements the new `ProxyRoutesAdapter` from `@authhero/adapter-interfaces`. A new `createProxyDataAdapter(db)` helper returns a full `ProxyDataAdapter` (CRUD + cross-tenant `resolveHost`) for the `@authhero/proxy` data plane — this replaces the standalone `@authhero/proxy-kysely` package (which has been removed).
- 1b7a39b: Proxy v2: replace the legacy `path_pattern` + `upstream_type` + fixed two-phase middleware model with a JSON-configured route schema (`match` + ordered `handlers`) and a Hono-native execution model. Routes now match on path **plus** method, host pattern (`*.example.com`), request headers, and query params. Handlers are composable `(c, next) => Response` middleware compiled into a per-host Hono sub-app — they can short-circuit, reorder (e.g. `cache` before `basic_auth`), and post-process responses. Built-in handlers cover the legacy custom-domains proxy: `http`, `service_binding` (Cloudflare bindings via the new `bindings` option on `createProxyApp`), `redirect`, `static`, `cors`, `basic_auth`, `headers`, `cache`, `forwarded_headers` (X-Real-IP / X-Original-URL / X-Forwarded-\*), `rewrite_cookies` (upstream `Domain=`), and `rewrite_location` (3xx Location origin). New `createHttpProxyAdapter` reads route config from a remote AuthHero control plane over `client_credentials`, with an optional `createCacheApiHostCache` layer that uses `caches.default` for per-colo warmth (no KV needed). AuthHero exposes the privileged `GET /api/v2/proxy/control-plane/hosts/:host` endpoint via the new `proxyControlPlane` config option. Kysely and Drizzle adapters ship forward migrations that backfill existing rows; the legacy `path_pattern`/`upstream_type`/`upstream_url`/`preserve_host`/`middleware` columns are replaced with JSON `match` and `handlers`.

### Patch Changes

- Updated dependencies [1b7a39b]
- Updated dependencies [1b7a39b]
- Updated dependencies [1b7a39b]
  - @authhero/adapter-interfaces@2.8.0
  - @authhero/proxy@0.3.0

## 11.4.1

### Patch Changes

- 154ba22: Export `Database` type from `@authhero/kysely-adapter` and `WorkerLoader` (plus `WorkerCode`, `WorkerStub`, `WorkerLoaderCodeExecutorOptions`) from `@authhero/cloudflare-adapter`. These were reachable as parameter types but missing from the public `.d.ts` export list, forcing consumers to recover them via `Parameters<typeof ...>`.
- 28a6135: Add a Description filter to the logs list. The kysely Lucene filter helper now accepts a `likeFields` option so configured fields (currently `description` on logs) match with `LIKE %value%` instead of exact equality, making free-text searches against log descriptions actually useful.
- Updated dependencies [28a6135]
  - @authhero/adapter-interfaces@2.7.0

## 11.4.0

### Minor Changes

- 528e196: Move `kysely` from `dependencies` to `peerDependencies` in `@authhero/kysely-adapter` so consumers control the installed version and avoid duplicate Kysely instances.

  Switch every adapter package's `.d.ts` bundling from `dts-bundle-generator` to `rollup-plugin-dts` (the same tool already used by `authhero`). Adds `export *` for previously-unexported adapter modules in `@authhero/adapter-interfaces` so the new bundler emits them (the old tool re-exported them implicitly).

### Patch Changes

- Updated dependencies [528e196]
  - @authhero/adapter-interfaces@2.6.1

## 11.3.0

### Minor Changes

- dcc6501: Migrate to Zod 4 and `@hono/zod-openapi` v1. The `@hono/zod-openapi` peer dependency now requires `^1.4.0` — consumers must upgrade alongside this release.

### Patch Changes

- Updated dependencies [dcc6501]
  - @authhero/adapter-interfaces@2.6.0

## 11.2.2

### Patch Changes

- Updated dependencies [1bcf864]
  - @authhero/adapter-interfaces@2.5.0

## 11.2.1

### Patch Changes

- Updated dependencies [b6e628b]
  - @authhero/adapter-interfaces@2.4.0

## 11.2.0

### Minor Changes

- 3b086bc: Add `from_date` / `to_date` (Unix seconds) query params to the `GET /api/v2/logs` endpoint and propagate them through the kysely, drizzle, and Cloudflare Analytics Engine adapters. The admin UI now exposes these as filter inputs and reads `length` as the total count, fixing pagination beyond the first page when the backend reports `length` instead of `total`.

### Patch Changes

- Updated dependencies [3b086bc]
  - @authhero/adapter-interfaces@2.3.0

## 11.1.2

### Patch Changes

- Updated dependencies [5e35511]
- Updated dependencies [5e35511]
  - @authhero/adapter-interfaces@2.2.0

## 11.1.1

### Patch Changes

- e529742: Fix `/analytics/*` endpoints returning `Internal Server Error`.
  - `@authhero/cloudflare-adapter`: `createAdapters` now also creates an `analytics` adapter (backed by the Analytics Engine SQL API) when `analyticsEngineLogs` is configured. Previously only `logs` was wired, so consumers that spread the kysely adapter were silently falling through to the kysely analytics path.
  - `@authhero/kysely-adapter`: the analytics time-bucketing SQL used SQLite-only functions (`datetime`, `strftime`) which MySQL/PlanetScale rejected with a 1064 syntax error. The adapter now detects the dialect at runtime and emits portable expressions for UTC, plus MySQL-specific expressions for non-UTC timezones.

## 11.1.0

### Minor Changes

- e9bef63: Add `/api/v2/analytics/*` — richer stats endpoints with filtering, breakdowns, and a ClickHouse-style `{ meta, data }` wire format.

  **Five resources** under `/api/v2/analytics/`: `active-users`, `logins`, `signups`, `refresh-tokens`, `sessions`. Each accepts the same shared parameter shape — `from`, `to`, `interval`, `tz`, repeatable `connection`/`client_id`/`user_type`/`user_id` filters, comma-separated `group_by`, plus `limit`/`offset`/`order_by`. Per-resource grouping rules are validated server-side and rejections return a problem+json body with the offending `param`.

  **Wire format** is `{ meta, data, rows, rows_before_limit_at_least, statistics }`, identical to Cloudflare Analytics Engine's SQL output, so the response can be passed straight into Recharts, Tremor, ECharts, Observable Plot, or any ClickHouse-speaking BI tool with zero adapter code.

  **New `AnalyticsAdapter`** in `@authhero/adapter-interfaces`. Implementations:
  - `@authhero/cloudflare-adapter` — `createAnalyticsEngineAnalyticsAdapter`, compiles each query to a single parameterized SQL statement against the Analytics Engine dataset; tenant predicate is injected server-side and never trusted from request input.
  - `@authhero/kysely-adapter` and `@authhero/drizzle` — SQL fallbacks against the `logs` table for local dev and tests (`day` / `hour` / `month` intervals; week is rejected). Active-users uses `COUNT(DISTINCT user_id)`.

  **Response caching** uses the existing `CacheAdapter` (Cloudflare cache in workers, in-memory locally — no new KV needed). TTL is picked based on how recent the `to` boundary is: 60s for the live window, 5m for last 24h, 1h within yesterday, 24h for older windows. Cache keys are namespaced by `tenant_id` and normalize the query string so semantically-equivalent requests share an entry.

  **Guard rails**: `limit` capped at 10000; `interval=hour` rejected for ranges over 30 days; ungrouped queries can't request more than ~50k rows.

  **New scope**: `read:analytics` (alongside `auth:read`).

  **React-admin**: new `/analytics` page with resource picker, time-range presets, group-by toggles, connection/client filters, line + bar charts, and CSV export.

- 7c8668d: Add tenant-level **Migration Sources** for transparently re-minting upstream refresh tokens (#833).

  When a client presents a refresh token that doesn't match a local row, AuthHero now:
  1. Lists the tenant's enabled migration sources.
  2. For each, redeems the token at the upstream `/oauth/token` (`grant_type=refresh_token`) using the source's credentials.
  3. On success, calls `/userinfo` to learn the upstream `sub`.
  4. Resolves or lazily creates the local user via the standard `getOrCreateUserByProvider` path (running the existing user-registration hooks).
  5. Mints native AuthHero `access_token` / `id_token` / `refresh_token` and returns them.
  6. If every source rejects, falls back to the existing `invalid_grant`.

  The client keeps using `grant_type=refresh_token` — no SDK change. After one exchange per user, that user is fully on the AuthHero side.

  **New:**
  - `MigrationSource` adapter entity at the tenant level: `provider` (`auth0` | `cognito` | `okta` | `oidc`), `connection`, `enabled`, `credentials` (`domain` / `client_id` / `client_secret` / optional `audience` / `scope`).
  - `migrationSources?: MigrationSourcesAdapter` on `DataAdapters` (optional — adapters that don't implement it simply omit it; the re-mint flow becomes a no-op).
  - `MigrationProvider` interface (`exchangeRefreshToken`, `fetchUserInfo`) with an Auth0 implementation. Cognito/Okta/generic OIDC will be added in follow-ups.
  - `/api/v2/migration-sources` Management API (full CRUD); permissions `create|read|update|delete:migration_sources` are seeded automatically.
  - `client_secret` is redacted (`"***"`) on every management-API response.
  - Kysely migration `2026-05-14T10:00:00_migration_sources` adds the `migration_sources` table.

  **Out of scope (follow-ups):** bulk user import via the same provider abstraction, Cognito / Okta / generic OIDC providers, account-link / `identities[]` migration, react-admin UI.

### Patch Changes

- 52aba15: Tighten `/api/v2/stats/daily` and `/api/v2/stats/active-users` to match Auth0's semantics.

  **`logins` no longer over-counts.** All three stats adapters (kysely, drizzle, cloudflare/analytics-engine) now count only `s` (SUCCESS_LOGIN) as a login. Previously they also summed token exchanges (`seacft`, `seccft`, `sepft`, `sertft`) and silent auth (`ssa`), which inflated the figure substantially for SPAs that refresh tokens frequently. Auth0's daily-stats `logins` is just successful logins, so the numbers now line up.

  **`leaked_passwords` matches Auth0's definition.** Adapters now sum only `pwd_leak` (breached-password detection). The authhero-internal `signup_pwd_leak` and `reset_pwd_leak` variants are no longer included in this metric.

  **`/stats/active-users` only counts real logins.** Same narrowing — distinct users with a `SUCCESS_LOGIN` in the last 30 days, not distinct users who happened to exchange a refresh token.

  **Zero-fill in `/stats/daily`.** The route now returns one row per day in the requested range, including days with no events (Auth0 behavior). Previously consumers got gaps for empty days, breaking graphs that iterate the array sequentially.

- Updated dependencies [e9bef63]
- Updated dependencies [7c8668d]
  - @authhero/adapter-interfaces@2.1.0

## 11.0.0

### Major Changes

- 63bf3a9: Collapse the `strategy: "auth0"` source connection into the destination DB connection. The migration credentials now live on the same connection users land on — matching Auth0's Custom Database shape — and are read from `options.configuration` (`token_endpoint`, `userinfo_endpoint`, `client_id`, `client_secret`).

  **Breaking changes**
  - The `strategy: "auth0"` connection type is removed (`Strategy.AUTH0` is no longer exported from `@authhero/adapter-interfaces`). The DB connection's `options.configuration` block now carries the upstream credentials; `options.import_mode: true` on that same connection enables password capture from the upstream.
  - The refresh-token proxy to upstream Auth0 has been removed. Replacement via local re-mint is tracked in #833 — until that lands, upstream-issued refresh tokens are rejected and clients must re-authenticate.
  - The `Auth0ProxyResponse` error class and `proxyRefreshToken` helper are deleted.

  **Migration**

  A kysely migration runs automatically: for each tenant with exactly one `strategy: "auth0"` connection and exactly one `Username-Password-Authentication` connection, the upstream credentials are merged into the DB connection's `options.configuration` and the source row is deleted. Tenants with multiple DB connections are skipped and logged — operators must merge manually.

### Minor Changes

- 63bf3a9: Add `is_system` and `inherit` flags to actions so the control-plane tenant can publish shared action templates that other tenants opt into.
  - **`is_system: true`** on an action in the control-plane tenant marks it as a shared template.
  - **`inherit: true`** on a tenant's action makes it a stub: at execute time the code-hook loader reads `code` from the control-plane action whose `name` matches. The local row still owns per-tenant state (enabled/disabled bindings, secrets), and **local secrets override upstream by name** so customers can configure per-tenant credentials without forking the code.
  - Edits to the control-plane action propagate live to every inheriting tenant (read-through semantics; no copy-on-install).

  Linkage is by **name match** (tenant stub `name == control_plane.name && is_system`), which keeps the "manage by hand in the UI" workflow simple — the operator creates both rows with the same name. No seeder yet; that can come later once the patterns settle.

  Schema: two new integer columns on `actions` (`is_system`, `inherit`), backfilled to `0` so existing rows behave exactly as before. The drizzle adapter still has a stub actions adapter that throws — no schema change there.

  Runtime read-through requires `data.multiTenancyConfig.controlPlaneTenantId` to be set (it already is when adapters are wrapped via `withRuntimeFallback`). When unset, `inherit: true` falls back to the local `code` so single-tenant deployments don't break.

- 63bf3a9: Move `disable_sign_ups` from the client to the connection. The flag now lives on `connection.options.disable_signup` (already present in the schema, now wired into the signup path), and the client-level `disable_sign_ups` column / field has been removed.

  **Why:** the client flag gated every connection through a single switch, which forced federated and HRD-routed logins through the same block as password signup — there was no way to allow new users in via an enterprise OIDC connection while still gating database signups. The new shape lets each connection decide independently. `hide_sign_up_disabled_error` stays on the client because it is a UX (enumeration-safety) decision, not a signup-gating one.

  **Where it's enforced:**
  - `preUserSignupHook` resolves the connection passed to it (by name, falling back to strategy) and checks `options.disable_signup` — this is the authoritative check, and runs for all signup methods including federated/HRD callback.
  - The identifier / login / passwordless screens read `disable_signup` off the `Username-Password-Authentication` connection only, since those screens decide whether to show the "Sign up" link before the user has chosen an IdP.

  **Migration / breaking change:** the kysely and drizzle migrations backfill `options.disable_signup = true` onto every connection whose id appears in the `connections` array of a client with `disable_sign_ups = true`, then drop the client column. If multiple clients share a connection and only one had signups disabled, the connection now blocks signup for all of them — this is the natural consequence of moving from client-scope to connection-scope. Customers relying on the previous "this app doesn't onboard but other apps do" semantics for a shared connection should express that with a pre-user-registration action instead.

### Patch Changes

- Updated dependencies [63bf3a9]
- Updated dependencies [63bf3a9]
- Updated dependencies [63bf3a9]
  - @authhero/adapter-interfaces@2.0.0

## 10.136.0

### Minor Changes

- 1ea694f: Add an Auth0-compatible **Actions Executions** API.
  - New `action_executions` storage entity and adapter (`get`, `create`).
  - New management API endpoint `GET /api/v2/actions/executions/:id` returning the Auth0-shape execution object (`id`, `trigger_id`, `status`, `results[]`, `created_at`, `updated_at`). See https://auth0.com/docs/api/management/v2/actions/get-execution.
  - Per-action console output is now captured and exposed via the AuthHero-specific endpoint `GET /api/v2/actions/executions/:id/logs` (Auth0 keeps these in a separate real-time logs stream rather than the executions API; we co-locate them so admins have one place to look).
  - New dry-run endpoint `POST /api/v2/actions/actions/:id/test` runs an action through the executor with a caller-supplied event payload and returns the result synchronously. Does not persist an execution or replay API calls.
  - The hook runtime now writes one execution record per trigger fire (post-login, credentials-exchange, pre-/post-user-registration), aggregating each action's result into the `results[]` array — matching Auth0's per-trigger semantics. Per-hook `sh`/`fh` log entries are no longer emitted from action paths; the credentials-exchange path stamps the resulting tenant log with `details.execution_id` so admins can navigate from a log entry to the execution detail.
  - React-admin: action edit page gets a "Test action" panel with per-trigger payload fixtures; the log detail view gets an "Action Execution" tab that resolves `details.execution_id` and shows per-action timings, errors, and captured console output.

  The internal trigger id `post-user-login` is normalized to Auth0's `post-login` when persisted in execution records.

  The Drizzle adapter ships an `actionExecutions` stub that throws — same pattern as the existing `actions` stub — since action storage is not yet implemented for Drizzle. Use the Kysely adapter when actions are needed.

- 1ea694f: Promote `disable_sign_ups` from `client_metadata` to a typed top-level `boolean` field on `Client`, and add a new `hide_sign_up_disabled_error` flag for enumeration-safe sign-up blocking.

  When `disable_sign_ups` is true and `hide_sign_up_disabled_error` is also true, the identifier screen no longer reveals that an email is unknown: it advances to the OTP/password challenge as if the account existed and fails generically at credential check. Skips OTP/magic-link delivery to unknown addresses in this stub path. Useful for tenants where email enumeration is a stronger concern than the UX cost of stranded users.

  Adds a migration that copies `client_metadata.disable_sign_ups = "true"` into the new column and removes the key from `client_metadata` so there is a single source of truth going forward. The legacy `client_metadata.disable_sign_ups` key is no longer read by the engine.

### Patch Changes

- 1ea694f: Hook dispatch now honors `priority` order. `hooks.list` returns rows ordered by `priority` desc with `created_at_ts` asc as tiebreaker, so the order configured in the Actions Triggers UI (and any other priority you set) determines the runtime execution order. Previously hooks ran in arbitrary DB order. Callers that pass an explicit `sort` keep that behavior.
- Updated dependencies [1ea694f]
- Updated dependencies [1ea694f]
- Updated dependencies [1ea694f]
- Updated dependencies [1ea694f]
  - @authhero/adapter-interfaces@1.19.0

## 10.135.0

### Minor Changes

- 2ea1664: Add `branding.dark_mode` and rebuild the Universal Login custom-template pipeline on modern chip chrome with fine-grained slot tokens.

  **`branding.dark_mode`** — AuthHero-specific (Auth0 has no equivalent).
  - `brandingSchema` gains an optional `dark_mode` field accepting `"dark"`, `"light"`, or `"auto"`. Persisted in a new `dark_mode` column on the `branding` table (kysely + drizzle migrations included).
  - The universal login pages honor it as the initial color scheme when no `ah-dark-mode` cookie is set. The per-user cookie still overrides at runtime.

  **Universal Login custom-template pipeline rewrite.**
  The legacy `.page-footer` chrome (used only when a tenant uploaded a custom Liquid template) is gone. Both the default page and tenant-customized pages now share the modern chip chrome from `WidgetPage`, with the body content driven by slot tokens.
  - New slot tokens, scoped to the body fragment:
    - `{%- auth0:widget -%}` — widget mount (required)
    - `{%- authhero:logo -%}` — top-left logo chip
    - `{%- authhero:settings -%}` — top-right chip combining dark-mode toggle + language picker
    - `{%- authhero:dark-mode-toggle -%}` — dark-mode button only
    - `{%- authhero:language-picker -%}` — language picker only
    - `{%- authhero:powered-by -%}` — bottom-left powered-by chip
    - `{%- authhero:legal -%}` — bottom-right legal chip
  - **Breaking:** The `PUT /api/v2/branding/templates/universal-login` body is now a body fragment (not a full HTML document). It only needs to include `{%- auth0:widget -%}`. The legacy `{%- auth0:head -%}` / `{%- auth0:footer -%}` slots no longer expand — tenants on the old format must migrate to the new slot tokens. Page shell (CSS, dark-mode runtime, background tint, body layout) is now fixed by AuthHero, not part of the tenant template.
  - `GET /api/v2/branding/templates/universal-login` returns the AuthHero default body (instead of 404) when no custom template is stored, so tenants can fetch it as a starting point.
  - The react-admin universal-login tab is updated for the new tokens, validation, and documentation.

### Patch Changes

- Updated dependencies [2ea1664]
- Updated dependencies [2ea1664]
  - @authhero/adapter-interfaces@1.18.0

## 10.134.0

### Minor Changes

- 0c662c0: Add deployment history for actions and fix the runtime lookup that prevented Auth0-style actions from firing.
  - The post-login (and other code-hook) dispatcher previously only resolved code via the legacy `data.hookCode` table. Actions created through the Auth0-compatible `POST /api/v2/actions/actions` API live in `data.actions` and were silently skipped at runtime. `handleCodeHook` now resolves `code_id` from `data.actions` first and falls back to `data.hookCode`, so deployed actions bound to a trigger actually run.
  - New `actionVersions` adapter (kysely + stub for drizzle) plus a `2026-05-10` migration creating the `action_versions` table. A version row is snapshotted on every action create and on every `POST /api/v2/actions/actions/:id/deploy`, with the latest snapshot marked `deployed: true` and any prior versions cleared.
  - New management API routes: `GET /api/v2/actions/actions/:actionId/versions`, `GET /api/v2/actions/actions/:actionId/versions/:id`, and `POST /api/v2/actions/actions/:actionId/versions/:id/deploy` (rollback). Rollback re-deploys the rolled-back version's code via the configured `codeExecutor` and snapshots a new version row so history reflects the rollback.
  - Deleting an action now also removes its version history.

### Patch Changes

- Updated dependencies [0c662c0]
  - @authhero/adapter-interfaces@1.17.0

## 10.133.0

### Minor Changes

- 7dd280c: Add Auth0-compatible email-template management (`/api/v2/email-templates`).

  Tenants can now `POST/GET/PUT/PATCH` template overrides keyed by Auth0's
  template names (`reset_email`, `verify_email`, `verify_email_by_code`,
  `reset_email_by_code`, `welcome_email`, etc.). Bodies are HTML+Liquid; at send
  time the auth flows look up the override (or fall back to a bundled default
  authored as react-email JSX components and pre-rendered to HTML at build time)
  and render it with `liquidjs` before handing off to `EmailServiceAdapter.send()`.
  Tenants on Mailgun-side templates keep working — the legacy template name and
  `data` dict are still passed through unchanged.

  Schema: new `email_templates` table keyed by `(tenant_id, template)` with the
  Auth0 fields (`body`, `from`, `subject`, `syntax`, `resultUrl`,
  `urlLifetimeInSeconds`, `includeEmailInRedirect`, `enabled`). Both the Kysely
  and Drizzle adapters ship parallel implementations.

### Patch Changes

- 45f719e: Add opt-in per-tenant signing keys with control-plane fallback.
  - `SigningKey` gains an optional `tenant_id` field. Existing rows (where `tenant_id IS NULL`) are treated as the shared control-plane bucket — no migration needed.
  - The kysely keys adapter now exposes `tenant_id` as a filterable lucene field (e.g. `q: "type:jwt_signing AND tenant_id:foo"`, or `-_exists_:tenant_id` for the control-plane bucket).
  - New `signingKeyMode` config in `init({ ... })` accepts `"control-plane" | "tenant"` or a resolver `({ tenant_id }) => …`. Mirrors the `userLinkingMode` pattern so tenants can be migrated one at a time. Default is `"control-plane"`, preserving the legacy behavior where every tenant shares one key pool.
  - When a tenant resolves to `"tenant"`, signing prefers the tenant's own key and falls back to the control-plane key if the tenant has no non-revoked key yet. JWKS for that tenant publishes the union of both buckets so tokens minted by either still verify during rollout.
  - The management API `GET /signing`, `POST /signing/rotate`, `PUT /signing/{kid}/revoke`, and `GET /signing/{kid}` now scope to the `tenant-id` header. Rotating with a tenant header revokes only that tenant's keys and mints the new key with `tenant_id` set; calls without the header continue to operate on the control-plane bucket.

  Transitional: once every tenant has its own key, `signingKeyMode`, the control-plane fallback, and the legacy `tenant_id IS NULL` bucket can be removed.

- Updated dependencies [7dd280c]
- Updated dependencies [7dd280c]
- Updated dependencies [7dd280c]
- Updated dependencies [45f719e]
  - @authhero/adapter-interfaces@1.16.0

## 10.132.4

### Patch Changes

- Updated dependencies [639ab29]
  - @authhero/adapter-interfaces@1.15.0

## 10.132.3

### Patch Changes

- Updated dependencies [85d1d06]
  - @authhero/adapter-interfaces@1.14.0

## 10.132.2

### Patch Changes

- Updated dependencies [e0cd449]
- Updated dependencies [86fe6e8]
- Updated dependencies [f41b85c]
- Updated dependencies [3891832]
  - @authhero/adapter-interfaces@1.13.0

## 10.132.1

### Patch Changes

- 32aacc6: Action secrets PATCH now preserves existing values when an incoming secret omits its `value` (matched by `name`). The `value` field is optional on writes so admin UIs can round-trip a masked secrets list without overwriting stored values.
- 32aacc6: Add `default_client_id` to the tenant schema. `/connect/start` now prefers this client as the login_session anchor for tenant-level DCR consent flows, falling back to the first available client so a brand-new tenant can still bootstrap its first integration. Roughly analogous to Auth0's "Default App" / Global Client.
- Updated dependencies [32aacc6]
- Updated dependencies [a4e29bd]
- Updated dependencies [32aacc6]
- Updated dependencies [6e5762c]
- Updated dependencies [32aacc6]
  - @authhero/adapter-interfaces@1.12.0

## 10.132.0

### Minor Changes

- 21b0608: Add Auth0-style refresh-token rotation and at-rest hashing.
  - New wire format `rt_<lookup>.<secret>`. The `lookup` slice is indexed in `refresh_tokens.token_lookup`; only the SHA-256 of the secret is persisted in `token_hash`. Internal ULID `id` stays as the primary key.
  - New per-client config in `Client.refresh_token`: `rotation_type: "rotating" | "non-rotating"` (default `non-rotating`) and `leeway` seconds (default 30). Set `rotation_type: "rotating"` to opt a client into rotation.
  - Each rotation issues a fresh child sharing `family_id` with the parent. Re-presenting a rotated parent within `leeway` mints a sibling (concurrent-call tolerance); outside `leeway` it triggers reuse detection and revokes the entire family via the new `revokeFamily` adapter method.
  - Admin `DELETE /api/v2/refresh_tokens/:id` now also revokes the rest of the family.
  - Backwards compatible: legacy id-only refresh tokens keep working until `2026-06-05`. After that date a follow-up PR removes the legacy fallback.

- ea5ec43: Add endpoints for organization connections
- 90e9906: Add `/api/v2/log-streams` and `/api/v2/attack-protection` management endpoints,
  and stop merging locale defaults into the GET response of
  `/api/v2/prompts/{prompt}/custom-text/{language}`. The terraform `auth0/auth0`
  provider can now drive log streams, attack-protection settings, and prompt
  custom text against authhero without the apply hanging on PUT/GET drift.

### Patch Changes

- Updated dependencies [21b0608]
- Updated dependencies [ea5ec43]
- Updated dependencies [90e9906]
  - @authhero/adapter-interfaces@1.11.0

## 10.131.5

### Patch Changes

- Updated dependencies [e5cbfe7]
- Updated dependencies [dd071e0]
  - @authhero/adapter-interfaces@1.10.3

## 10.131.4

### Patch Changes

- 3230b9b: Hook metadata bag + control-plane template inheritance.

  Adds a free-form `metadata: Record<string, unknown>` field to all hook variants (web, form, template, code), persisted as JSON in kysely + drizzle. Two well-known keys are defined:
  - `metadata.inheritable: true` — when set on a hook on the control-plane tenant, the multi-tenancy runtime fallback surfaces that hook on every sub-tenant's `hooks.list` and `hooks.get`. Inherited hooks are read-only from the sub-tenant's perspective: writes go through the base adapter's `tenant_id` WHERE clause and are silent no-ops on cross-tenant rows.
  - Template options. The dispatcher forwards `hook.metadata` to the template function. The `account-linking` template reads `metadata.copy_user_metadata: true` to merge the secondary user's `user_metadata` into the primary's on link (primary wins on key conflicts; `app_metadata` is never copied).

  Includes the kysely migration `2026-04-29T10:00:00_hooks_metadata` adding the `metadata` column.

- e8e7411: Defensively parse the hook `metadata` JSON blob on read.

  Wraps `JSON.parse` in a try/catch in `hooks.get` and `hooks.list` (kysely + drizzle) and only accepts the result when it's a plain object. Malformed payloads, arrays, primitives, or legacy rows now collapse to `undefined` instead of throwing — a single corrupt row no longer breaks hook retrieval for the whole tenant. Adds a shared `parseJsonObjectIfDefined` helper next to `parseJsonIfDefined` in the kysely adapter.

- Updated dependencies [3230b9b]
  - @authhero/adapter-interfaces@1.10.2

## 10.131.3

### Patch Changes

- 4d06f0d: Make user linking opt-in via the `account-linking` template hook.

  The legacy `linkUsersHook` has been renamed to `commitUserHook` and the email-based primary-user lookup is now an explicit option (`resolveEmailLinkedPrimary`). Whether it runs is controlled by:
  - A new service-level `userLinkingMode` option on `init()` — `"builtin"` (default, current behaviour) or `"off"` (template only). The template hook is controlled independently via the management API regardless of mode.
  - A per-client `user_linking_mode` field on the `Client` schema that overrides the service-level default for a single application — useful for validating the template-driven path on one client before flipping the whole tenant.

  The `account-linking` template hook is now a registered template (`template_id: "account-linking"`) and supports three triggers: `post-user-login` (existing), `post-user-registration`, and `post-user-update`. Tenants enable it via the management API:

  ```json
  {
    "trigger_id": "post-user-registration",
    "template_id": "account-linking",
    "enabled": true
  }
  ```

  `hookTemplates[<id>].trigger_id` (singular) is now `trigger_ids` (array) to support multi-trigger templates.

  Adds the kysely migration `2026-04-28T10:00:00_client_user_linking_mode` and extends the drizzle clients schema to add the `user_linking_mode` column.

- Updated dependencies [4d06f0d]
  - @authhero/adapter-interfaces@1.10.1

## 10.131.2

### Patch Changes

- Updated dependencies [ba03e14]
  - @authhero/adapter-interfaces@1.10.0

## 10.131.1

### Patch Changes

- Updated dependencies [2578652]
  - @authhero/adapter-interfaces@1.9.0

## 10.131.0

### Minor Changes

- 02cebf4: Add RFC 7591 Dynamic Client Registration and RFC 7592 Client Configuration endpoints with Initial Access Token support.
  - `POST /oidc/register` (RFC 7591 §3): create a client, optionally gated by an Initial Access Token (IAT). Open DCR can be enabled by setting `tenant.flags.dcr_require_initial_access_token = false`.
  - `GET/PUT/DELETE /oidc/register/:client_id` (RFC 7592): self-service client configuration using the registration access token returned at registration time.
  - New `client_registration_tokens` table (kysely + drizzle) holding both IATs and RATs with SHA-256 hashed storage.
  - New `clients` columns: `owner_user_id`, `registration_type`, `registration_metadata`.
  - New tenant flags: `dcr_require_initial_access_token`, `dcr_allowed_grant_types`.
  - Discovery (`.well-known/openid-configuration`) now only emits `registration_endpoint` when `flags.enable_dynamic_client_registration = true`.
  - RFC 7591 `redirect_uris` is mapped to/from AuthHero's internal `callbacks` field at the wire boundary — the Management API continues to use `callbacks` unchanged.

### Patch Changes

- 48eab09: Add Phases 4 and 5 of RFC 7591/7592 Dynamic Client Registration.

  **Phase 4 — consent-mediated DCR**
  - New top-level `GET /connect/start?integration_type=...&domain=...&return_to=...&state=...&scope=...` route validates the request, creates a login session, and 302s to `/u2/connect/start`. The Stencil widget renders a consent screen there; on confirm AuthHero mints an IAT bound to the consenting user (with `domain`, `integration_type`, `scope`, and `grant_types: ["client_credentials"]` as pre-bound constraints) and redirects to `return_to?authhero_iat=<token>&state=<state>`. Cancel returns `authhero_error=cancelled`.
  - New `POST /api/v2/client-registration-tokens` (scope `create:client_registration_tokens` or `auth:write`) for non-browser IAT issuance. Body: `{ sub?, constraints?, expires_in_seconds?, single_use? }` — defaults to 5-minute TTL and single-use.
  - New tenant flag `dcr_allowed_integration_types: string[]` allowlists the `integration_type` values accepted by `/connect/start`.
  - New management scope `create:client_registration_tokens` added to `MANAGEMENT_API_SCOPES`.

  **Phase 5 — owner scoping & soft-delete enforcement**
  - New `GET /api/v2/users/{user_id}/connected-clients` Management API endpoint returns clients owned by a user (created via IAT-gated DCR). Response is a slim projection — no secrets, no internal config — and excludes soft-deleted clients.
  - `getEnrichedClient` now treats clients with `client_metadata.status === "deleted"` as not found. After RFC 7592 `DELETE /oidc/register/{client_id}`, subsequent `/oauth/token`, `/authorize`, and resume requests for that `client_id` are rejected.
  - The kysely `clients.list` adapter now supports lucene-style `field:"value"` exact-match filtering on `owner_user_id` and `registration_type`.

- ee8f683: Drop redundant tenant_id indexes flagged by PlanetScale (connections, invites, organizations, role_permissions, themes) and remove the unused `members` table. Each drop uses ifExists() so it is safe against already-cleaned environments.
- Updated dependencies [48eab09]
- Updated dependencies [02cebf4]
  - @authhero/adapter-interfaces@1.8.0

## 10.130.0

### Minor Changes

- 9145dbd: Drop the multi-statement transaction from `refreshTokens.update`. The previous implementation ran UPDATE + SELECT + UPDATE inside `db.transaction()` to extend the parent `login_session` expiry, which on async HTTP drivers (PlanetScale, D1) meant three sequential round-trips plus BEGIN/COMMIT and held a row lock on `login_sessions` across the whole transaction — creating a hot-row hotspot when multiple refresh tokens shared a `login_id`.
  - Add optional `UpdateRefreshTokenOptions.loginSessionBump` to the adapter interface. The caller now provides `login_id` and the pre-computed new `expires_at`, so the adapter avoids a read-before-write.
  - `refreshTokens.update` issues the refresh-token and login-session UPDATEs concurrently via `Promise.all`, collapsing wall-clock latency to roughly one round-trip on async drivers. The bump is idempotent (`WHERE expires_at_ts < new`) and self-healing (next refresh re-bumps on a transient failure), so strict atomicity is not required.
  - Fix `ctx.req.header["x-real-ip"]` / `["user-agent"]` — Hono exposes `header` as a function, so bracket access has been silently writing empty strings to `device.last_ip` / `device.last_user_agent` since the grant landed. Use `ctx.req.header("x-real-ip")` and skip the `device` write entirely when IP and UA are unchanged.

### Patch Changes

- Updated dependencies [9145dbd]
- Updated dependencies [9145dbd]
  - @authhero/adapter-interfaces@1.7.0

## 10.129.0

### Minor Changes

- 7d9f138: Soft-revoke refresh tokens instead of hard-deleting them. Adds a `revoked_at` field to the `RefreshToken` schema, a `revokeByLoginSession(tenant_id, login_session_id, revoked_at)` adapter method, and a `refresh_tokens.revoked_at_ts` column. The logout route now issues a single bulk UPDATE (fixing a pagination bug where sessions with >100 refresh tokens were not fully revoked), and the refresh-token grant rejects revoked tokens with an `invalid_grant` error.

### Patch Changes

- Updated dependencies [7d9f138]
  - @authhero/adapter-interfaces@1.6.0

## 10.128.1

### Patch Changes

- 0b3419b: Split the `login_sessions` authParams column cleanup into two migrations so the blob-only adapter code can be deployed ahead of the heavier column drop.

  `2026-04-20T12:00:00_drop_login_sessions_hoisted_authparams` is renamed to `2026-04-20T12:00:00_relax_login_sessions_authparams` and now only drops the `login_sessions_client_fk` foreign key and relaxes `NOT NULL` on `authParams_client_id` — two cheap `ALTER TABLE`s on MySQL. The actual column drop moves to a new `2026-04-21T10:00:00_drop_login_sessions_hoisted_authparams` migration, which can be scheduled independently.

  Run order is unchanged on a fresh database. For existing deployments, the split lets you roll out the previous authhero release (which stopped writing hoisted columns) even when the heavier drop hasn't run yet, as long as the relax migration has been applied.

## 10.128.0

### Minor Changes

- 31b0b62: Update the adapters

### Patch Changes

- f27884d: Move `login_sessions.authParams` entirely into the JSON blob column `auth_params` and drop the 18 legacy hoisted `authParams_*` columns.

  The backfill migration (`2026-04-20T11:00:00`) reconstructs `auth_params` from the hoisted columns for any row where it is still NULL, guaranteeing the blob is populated before the columns are removed. The follow-up migration (`2026-04-20T12:00:00`) then drops all 18 hoisted columns from `login_sessions` and removes the `login_sessions_client_fk` foreign key that referenced `authParams_client_id`. On MySQL this is a straightforward `DROP FOREIGN KEY` + `DROP COLUMN` sequence; on SQLite the table is recreated because SQLite rejects `DROP COLUMN` on FK-referenced columns.

  The adapter now writes and reads authParams exclusively via the JSON blob. DB-level referential integrity between `login_sessions` and `clients` is no longer enforced — the client_id lives inside the blob, which cannot be foreign-keyed. Adding a new field to `AuthParams` no longer requires a schema migration.

  The Drizzle/D1 adapter has been updated to match: `src/schema/sqlite/sessions.ts` now declares `auth_params` and drops the hoisted `authParams_*` columns, the login-sessions adapter reads/writes via the blob, and a new `drizzle/0004_login_sessions_auth_params_blob.sql` migration backfills and drops the hoisted columns. The AWS (DynamoDB) adapter already stored authParams as a JSON string, so no change was required there.

## 10.127.1

### Patch Changes

- a833d42: Store `login_sessions.authParams` as a JSON blob in a new `auth_params` column. The existing hoisted `authParams_*` columns are still populated on create (dual-write) and still read on get when the blob is NULL, so upgrade is backwards compatible and rows created before this release continue to read correctly via the fallback. Adding future AuthParams fields no longer requires a schema migration.

  Also widens `login_sessions.authorization_url` from `varchar(1024)` to `text` (MySQL only; SQLite ignores varchar constraints) so real authorize URLs with long scopes / PAR / id_token_hint fit.

  `loginSessions.update({ authParams })` now merges the incoming authParams into the stored blob (and the hoisted columns via the existing flatten path), so partial and full-object call patterns both keep the two representations in sync.

  Follow-up releases: a data-migration release will backfill `auth_params` for pre-existing rows, and a cleanup release will drop the redundant hoisted `authParams_*` columns and the adapter's fallback branch.

## 10.127.0

### Minor Changes

- 931f598: Add `GET /authorize/resume` endpoint mirroring Auth0's terminal login-session resumption point.

  Sub-flows now persist the authenticated identity onto the login session (new `auth_strategy` and `authenticated_at` columns on `login_sessions`) and 302 the browser to `/authorize/resume?state=…`. The resume endpoint owns (a) hopping back to the original authorization host when the browser is on the wrong custom domain so the session cookie lands under the right wildcard, and (b) dispatching based on the login-session state machine to the final token/code issuance or to the next MFA/continuation screen.

  The social OAuth callback is migrated as the first consumer: the old 307-POST cross-domain re-dispatch in `connectionCallback` is replaced by a plain 302 to `/authorize/resume`, and the OAuth code exchange now always runs once on whichever host the provider called back to. Subsequent PRs will migrate the password / OTP / signup / SAML sub-flows to the same pattern, after which the ad-hoc `Set-Cookie` forwarding layers in Universal Login can be removed.

### Patch Changes

- Updated dependencies [931f598]
  - @authhero/adapter-interfaces@1.5.0

## 10.126.1

### Patch Changes

- 6503423: Fix cleanup deleting `login_sessions` while child `refresh_tokens` are still valid.

  `refreshTokens.create` and `refreshTokens.update` now extend the parent
  `login_sessions.expires_at_ts` to match the refresh token's longest expiry, in
  the same DB transaction. Previously the initial token exchange never bumped
  the login_session, so cleanup could delete the parent while its refresh tokens
  were still valid.

## 10.126.0

### Minor Changes

- b5f73bb: Add drain outbox

### Patch Changes

- Updated dependencies [1d15292]
  - @authhero/adapter-interfaces@1.4.1

## 10.125.0

### Minor Changes

- d288b62: Add support for dynamic workers

## 10.124.0

### Minor Changes

- d84cb2f: Complete the transaction fixes

### Patch Changes

- Updated dependencies [d84cb2f]
  - @authhero/adapter-interfaces@1.4.0

## 10.123.0

### Minor Changes

- 2f6354d: Make session lifetime cofigurable

### Patch Changes

- Updated dependencies [2f6354d]
  - @authhero/adapter-interfaces@1.3.0

## 10.122.0

### Minor Changes

- b2aff48: Durable post-hooks with self-healing and dead-letter support.
  - Moved post-user-registration and post-user-deletion webhook delivery from inline invocation to the outbox, with `Idempotency-Key: {event.id}` headers and retry-with-backoff.
  - `EventDestination` gained an optional `accepts(event)` filter so `LogsDestination`, `WebhookDestination`, and `RegistrationFinalizerDestination` can share the same event stream without cross-writing.
  - Added `outbox.deadLetter`, `listFailed`, and `replay` to `OutboxAdapter`; the relay now moves exhausted events to dead-letter instead of silently marking them processed.
  - New `GET /api/v2/failed-events` and `POST /api/v2/failed-events/:id/retry` management endpoints for operating the dead-letter queue.
  - Self-healing: added `registration_completed_at` to the user; set by `RegistrationFinalizerDestination` (outbox path) or inline after successful synchronous webhook dispatch. `postUserLoginHook` re-enqueues the post-user-registration event on the next login when the flag is still null, so transient delivery failures recover automatically.
  - Removed the global management-api transaction middleware: pre-registration webhooks and user-authored action code no longer execute inside a held DB transaction. Individual write paths own their own atomicity (see `linkUsersHook`, `createUserUpdateHooks`, `createUserDeletionHooks`).
  - Added `users.rawCreate` to the adapter interface so the registration commit path can write without re-entering decorator hooks.
  - New `account-linking` pre-defined post-login hook (`preDefinedHooks.accountLinking`) and corresponding template, matching Auth0's marketplace linking action. Idempotent: re-running on every login is safe.
  - Non-Workers runtimes (Node, tests) now flush background promises via the outbox middleware so `waitUntil`-scheduled work completes before the response returns.

### Patch Changes

- Updated dependencies [b2aff48]
  - @authhero/adapter-interfaces@1.2.0

## 10.121.1

### Patch Changes

- Updated dependencies [3da602c]
  - @authhero/adapter-interfaces@1.1.0

## 10.121.0

### Minor Changes

- 20d5140: Add support for dynamic code

  BREAKING CHANGE: `DataAdapters` now requires a `hookCode: HookCodeAdapter` property. Adapters implementing `DataAdapters` must provide a `hookCode` adapter with `create`, `get`, `update`, and `remove` methods for managing hook code storage. See `packages/kysely/src/hook-code/` for a reference implementation.

### Patch Changes

- Updated dependencies [20d5140]
  - @authhero/adapter-interfaces@1.0.0

## 10.120.0

### Minor Changes

- a59a49b: Implement disable-sso

### Patch Changes

- Updated dependencies [a59a49b]
  - @authhero/adapter-interfaces@0.155.0

## 10.119.0

### Minor Changes

- fa7ce07: Updates for passkeys login

### Patch Changes

- Updated dependencies [fa7ce07]
  - @authhero/adapter-interfaces@0.154.0

## 10.118.0

### Minor Changes

- 77b7c76: Add outbox middleware

## 10.117.0

### Minor Changes

- 884e950: Update outbox

### Patch Changes

- Updated dependencies [884e950]
  - @authhero/adapter-interfaces@0.153.0

## 10.116.0

### Minor Changes

- 2f65572: Fix nested transactions
- 76f2b7f: Fix paging of clients in react-admin

## 10.115.0

### Minor Changes

- f3b910c: Add outbox pattern

### Patch Changes

- Updated dependencies [f3b910c]
  - @authhero/adapter-interfaces@0.152.0

## 10.114.0

### Minor Changes

- 3e74dea: Update handling of host headers
- 022f12f: Move email and sms to adapters

### Patch Changes

- Updated dependencies [3e74dea]
- Updated dependencies [022f12f]
  - @authhero/adapter-interfaces@0.151.0

## 10.113.0

### Minor Changes

- 164fe2c: Added passkeys

### Patch Changes

- Updated dependencies [164fe2c]
  - @authhero/adapter-interfaces@0.150.0

## 10.112.0

### Minor Changes

- b3ad21f: Update setup with new ui

## 10.111.0

### Minor Changes

- c862e9f: Add footer to u2 routes and fix docker build

## 10.110.0

### Minor Changes

- f4557c1: Fix the topt enrollment

## 10.109.0

### Minor Changes

- d9c2ad1: Fixes to mfa-signup and new account screens

## 10.108.0

### Minor Changes

- 64e858a: Add mfa with logging

### Patch Changes

- Updated dependencies [64e858a]
  - @authhero/adapter-interfaces@0.149.0

## 10.107.1

### Patch Changes

- Updated dependencies [469c395]
  - @authhero/adapter-interfaces@0.148.0

## 10.107.0

### Minor Changes

- 5e73f56: Remove magic strings
- 5e73f56: Replace magic strings

### Patch Changes

- Updated dependencies [5e73f56]
- Updated dependencies [5e73f56]
  - @authhero/adapter-interfaces@0.147.0

## 10.106.2

### Patch Changes

- Updated dependencies [318fcf9]
- Updated dependencies [318fcf9]
  - @authhero/adapter-interfaces@0.146.0

## 10.106.1

### Patch Changes

- Updated dependencies [30b5be1]
  - @authhero/adapter-interfaces@0.145.0

## 10.106.0

### Minor Changes

- dcbd1d7: Store the used connection on the login_session

### Patch Changes

- Updated dependencies [dcbd1d7]
  - @authhero/adapter-interfaces@0.144.0

## 10.105.1

### Patch Changes

- Updated dependencies [39df1aa]
  - @authhero/adapter-interfaces@0.143.0

## 10.105.0

### Minor Changes

- 1a72b93: Added error pages and fixed provider user id

### Patch Changes

- Updated dependencies [1a72b93]
  - @authhero/adapter-interfaces@0.142.0

## 10.104.0

### Minor Changes

- c65565c: Fix bug with removing sessions in cleanup
- 3de697d: Add support for http validation of domains

### Patch Changes

- Updated dependencies [3de697d]
  - @authhero/adapter-interfaces@0.141.0

## 10.103.0

### Minor Changes

- c7c8770: Update expire_at_ts for login_sesssions
- 38d5be2: Update login_sessions expire

## 10.102.0

### Minor Changes

- 7154fe1: Update refresh-tokens schema

### Patch Changes

- Updated dependencies [7154fe1]
  - @authhero/adapter-interfaces@0.140.0

## 10.101.1

### Patch Changes

- Updated dependencies [2617efb]
  - @authhero/adapter-interfaces@0.139.0

## 10.101.0

### Minor Changes

- 35691f6: Set custom domain metadata

## 10.100.0

### Minor Changes

- 192f480: First step in refresh tokens refactor

### Patch Changes

- Updated dependencies [192f480]
  - @authhero/adapter-interfaces@0.138.0

## 10.99.0

### Minor Changes

- 6476145: Use username from linked identities

## 10.98.0

### Minor Changes

- 0719de4: Add username to indetifier array

### Patch Changes

- Updated dependencies [0719de4]
  - @authhero/adapter-interfaces@0.137.0

## 10.97.0

### Minor Changes

- d7bcd19: Add hook templates

### Patch Changes

- Updated dependencies [d7bcd19]
  - @authhero/adapter-interfaces@0.136.0

## 10.96.1

### Patch Changes

- Updated dependencies [65321b7]
  - @authhero/adapter-interfaces@0.135.0

## 10.96.0

### Minor Changes

- a5c1ba9: Add mfa signup

### Patch Changes

- Updated dependencies [a5c1ba9]
  - @authhero/adapter-interfaces@0.134.0

## 10.95.1

### Patch Changes

- Updated dependencies [7adc7dc]
  - @authhero/adapter-interfaces@0.133.0

## 10.95.0

### Minor Changes

- cd5fdc4: Update the routing for widget

## 10.94.1

### Patch Changes

- Updated dependencies [131ea43]
  - @authhero/adapter-interfaces@0.132.0

## 10.94.0

### Minor Changes

- c5935bd: Update the new widget endpoints

### Patch Changes

- Updated dependencies [c5935bd]
  - @authhero/adapter-interfaces@0.131.0

## 10.93.0

### Minor Changes

- ac8af37: Add custom text support

### Patch Changes

- Updated dependencies [ac8af37]
  - @authhero/adapter-interfaces@0.130.0

## 10.92.0

### Minor Changes

- 3b4445f: Handle conversion of is_system

## 10.91.0

### Minor Changes

- a8e70e6: Update schemas to remove old fallbacks

### Patch Changes

- Updated dependencies [a8e70e6]
  - @authhero/adapter-interfaces@0.129.0

## 10.90.0

### Minor Changes

- e7f5ce5: Fix the universal-login-template in kysley

## 10.89.0

### Minor Changes

- 6585906: Move universal login templates to separate adapter

### Patch Changes

- Updated dependencies [6585906]
  - @authhero/adapter-interfaces@0.128.0

## 10.88.0

### Minor Changes

- fd374a9: Set theme id
- 8150432: Replaced legacy client

### Patch Changes

- Updated dependencies [fd374a9]
- Updated dependencies [8150432]
  - @authhero/adapter-interfaces@0.127.0

## 10.87.1

### Patch Changes

- Updated dependencies [154993d]
  - @authhero/adapter-interfaces@0.126.0

## 10.87.0

### Minor Changes

- 491842a: Bump packages to make sure the universal_login_templates is available

### Patch Changes

- Updated dependencies [491842a]
  - @authhero/adapter-interfaces@0.125.0

## 10.86.0

### Minor Changes

- 2af900c: Create a per user session cleanup
- 2be02f8: Add dynamic liquid templates
- 2af900c: Update guids to ulids

### Patch Changes

- Updated dependencies [2af900c]
- Updated dependencies [2be02f8]
  - @authhero/adapter-interfaces@0.124.0

## 10.85.0

### Minor Changes

- 2d0a7f4: Add a auth0-conformance flag

### Patch Changes

- Updated dependencies [2d0a7f4]
  - @authhero/adapter-interfaces@0.123.0

## 10.84.0

### Minor Changes

- 49039c0: Add profile data for primary user in indentities

## 10.83.0

### Minor Changes

- 76510cd: Fixes for branding page and endpoint

## 10.82.0

### Minor Changes

- 846a92c: Split the migrations

## 10.81.0

### Minor Changes

- 168b585: Update the schemas for the sessions

## 10.80.1

### Patch Changes

- Updated dependencies [9d6cfb8]
  - @authhero/adapter-interfaces@0.122.0

## 10.80.0

### Minor Changes

- 2853db0: Only show the selected connections for a client
- 967d470: Add a metadata field to roles and resource-servers

### Patch Changes

- Updated dependencies [2853db0]
- Updated dependencies [967d470]
  - @authhero/adapter-interfaces@0.121.0

## 10.79.0

### Minor Changes

- 00d2f83: Update versions to get latest build

### Patch Changes

- Updated dependencies [00d2f83]
  - @authhero/adapter-interfaces@0.120.0

## 10.78.0

### Minor Changes

- 8ab8c0b: Start adding xstate

### Patch Changes

- Updated dependencies [8ab8c0b]
  - @authhero/adapter-interfaces@0.119.0

## 10.77.0

### Minor Changes

- 3d3fcc0: Migrate connections

## 10.76.2

### Patch Changes

- Updated dependencies [b7bb663]
  - @authhero/adapter-interfaces@0.118.0

## 10.76.1

### Patch Changes

- Updated dependencies [8611a98]
  - @authhero/adapter-interfaces@0.117.0

## 10.76.0

### Minor Changes

- 9c15354: Remove shadcn and updated widget

### Patch Changes

- Updated dependencies [9c15354]
  - @authhero/adapter-interfaces@0.116.0

## 10.75.0

### Minor Changes

- f738edf: Add checkpoint pagination for organizations

### Patch Changes

- Updated dependencies [f738edf]
  - @authhero/adapter-interfaces@0.115.0

## 10.74.0

### Minor Changes

- 17d73eb: Change name of organization flag and add OR support in lucence queries

### Patch Changes

- Updated dependencies [17d73eb]
- Updated dependencies [e542773]
  - @authhero/adapter-interfaces@0.114.0

## 10.73.1

### Patch Changes

- Updated dependencies [d967833]
  - @authhero/adapter-interfaces@0.113.0

## 10.73.0

### Minor Changes

- 0f8e4e8: Change from main to control plane
- 3a180df: Fix organization names for main tenant

## 10.72.0

### Minor Changes

- 1c36752: Use org tokens for tenants in admin

## 10.71.0

### Minor Changes

- ae8553a: Add is_system to all adapters

### Patch Changes

- Updated dependencies [ae8553a]
  - @authhero/adapter-interfaces@0.112.0

## 10.70.0

### Minor Changes

- 100b1bd: Patch the redirect action for flows

## 10.69.0

### Minor Changes

- 02567cd: Make create authhero work with d1 locally

### Patch Changes

- Updated dependencies [906337d]
  - @authhero/adapter-interfaces@0.111.0

## 10.68.0

### Minor Changes

- a108525: Add flows

### Patch Changes

- Updated dependencies [a108525]
  - @authhero/adapter-interfaces@0.110.0

## 10.67.0

### Minor Changes

- 1bec131: Add stats endpoints and activity view

### Patch Changes

- Updated dependencies [1bec131]
  - @authhero/adapter-interfaces@0.109.0

## 10.66.0

### Minor Changes

- ee4584d: Small update for getting local mode working smoothly

## 10.65.2

### Patch Changes

- Updated dependencies [0e906aa]
  - @authhero/adapter-interfaces@0.108.0

## 10.65.1

### Patch Changes

- Updated dependencies [212f5c6]
  - @authhero/adapter-interfaces@0.107.0

## 10.65.0

### Minor Changes

- 5ed04e5: Limit the useragent to 256 to fit in the table

## 10.64.1

### Patch Changes

- Updated dependencies [f37644f]
  - @authhero/adapter-interfaces@0.106.0

## 10.64.0

### Minor Changes

- 40caf1a: Add support for different connections for different clients. And support sorting.

### Patch Changes

- Updated dependencies [40caf1a]
  - @authhero/adapter-interfaces@0.105.0

## 10.63.1

### Patch Changes

- Updated dependencies [125dbb9]
  - @authhero/adapter-interfaces@0.104.0

## 10.63.0

### Minor Changes

- c96d83b: Added dispaly name on connections

### Patch Changes

- Updated dependencies [b0c4421]
- Updated dependencies [c96d83b]
  - @authhero/adapter-interfaces@0.103.0

## 10.62.0

### Minor Changes

- 65db836: Update logging to kysely

## 10.61.0

### Minor Changes

- 731c191: Fix paging issues with custom domains

## 10.60.0

### Minor Changes

- 0566155: Remove country 3 and country name fields

### Patch Changes

- Updated dependencies [0566155]
- Updated dependencies [0566155]
  - @authhero/adapter-interfaces@0.102.0

## 10.59.0

### Minor Changes

- 84f7b60: Change id of passwords to use nanoid

## 10.58.0

### Minor Changes

- 0ffb5ca: Add support for password strength

### Patch Changes

- Updated dependencies [0ffb5ca]
  - @authhero/adapter-interfaces@0.101.0

## 10.57.0

### Minor Changes

- 3a0d8ee: Add geo info

### Patch Changes

- Updated dependencies [3a0d8ee]
  - @authhero/adapter-interfaces@0.100.0

## 10.56.0

### Minor Changes

- a3c69f0: Add support for logs with cloudflare sql

### Patch Changes

- Updated dependencies [a3c69f0]
  - @authhero/adapter-interfaces@0.99.0

## 10.55.1

### Patch Changes

- 6067f00: Update the hook names
- Updated dependencies [6067f00]
  - @authhero/adapter-interfaces@0.98.0

## 10.55.0

### Minor Changes

- Update the logs schemas

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.97.0

## 10.54.0

### Minor Changes

- Added invites

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.96.0

## 10.53.0

### Minor Changes

- Refactor the client adapter

## 10.52.0

### Minor Changes

- Merge settings and tenants table

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.95.0

## 10.51.0

### Minor Changes

- Add settings endpoint

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.94.0

## 10.50.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.93.0

## 10.50.0

### Minor Changes

- Improve logging

## 10.49.0

### Minor Changes

- Remove disable signup from legacy client

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.92.0

## 10.48.0

### Minor Changes

- Update tenant-id header handling

## 10.47.0

### Minor Changes

- Fix options for resource servers

## 10.46.0

### Minor Changes

- Update ids to match auth0 entity ids

## 10.45.0

### Minor Changes

- 149ab91: Drop the old application table
- b0e9595: Add client grants

### Patch Changes

- Updated dependencies [149ab91]
- Updated dependencies [b0e9595]
  - @authhero/adapter-interfaces@0.91.0

## 10.44.0

### Minor Changes

- Fix issues with lucene filter

## 10.43.0

### Minor Changes

- Update to use new clients

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.90.0

## 10.42.0

### Minor Changes

- Create new clients table

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.89.0

## 10.41.0

### Minor Changes

- Changed to LegacyClient as a first step in the refactor

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.88.0

## 10.40.0

### Minor Changes

- Get organizations crud working like auth0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.87.0

## 10.39.0

### Minor Changes

- Add users to organizations

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.86.0

## 10.38.0

### Minor Changes

- Added organizations

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.85.0

## 10.37.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.84.0

## 10.37.0

### Minor Changes

- Add type to keys

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.83.0

## 10.36.0

### Minor Changes

- Add user roles

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.82.0

## 10.35.0

### Minor Changes

- Add user permissions

## 10.34.0

### Minor Changes

- fc8153d: Update structure and endpoints

### Patch Changes

- Updated dependencies [fc8153d]
  - @authhero/adapter-interfaces@0.81.0

## 10.33.0

### Minor Changes

- Add roles

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.80.0

## 10.32.0

### Minor Changes

- Update the casing for the migratinos

## 10.31.0

### Minor Changes

- Add resource servers, rules and permissions

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.79.0

## 10.30.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.78.0

## 10.29.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.77.0

## 10.28.0

### Minor Changes

- Update the themes entity

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.76.0

## 10.27.0

### Minor Changes

- Add themes endpoints

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.75.0

## 10.26.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.74.0

## 10.25.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.73.0

## 10.24.0

### Minor Changes

- Update the cleanup script

## 10.23.0

### Minor Changes

- Updated packages and added danish

## 10.22.0

### Minor Changes

- Use normaized user to handle sms login

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.72.0

## 10.21.0

### Minor Changes

- Fetch expired login sessions

## 10.20.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.71.0

## 10.19.0

### Minor Changes

- Added state and nonce to codes

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.70.0

## 10.19.0

### Minor Changes

- Add redirect_uri to codes

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.69.0

## 10.18.0

### Minor Changes

- Add code_challenge to codes table

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.68.0

## 10.17.0

### Minor Changes

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.67.0

## 10.16.0

### Minor Changes

- Add a login_completed flag to the login sessions

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.66.0

## 10.15.0

### Minor Changes

- Add a form_id property to hooks

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.65.0

## 10.14.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.64.0

## 10.13.0

### Minor Changes

- Update forms schema

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.63.0

## 10.12.0

### Minor Changes

- Update the forms fileds

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.62.0

## 10.11.0

### Minor Changes

- Add forms

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.61.0

## 10.10.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.60.0

## 10.9.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.59.0

## 10.8.0

### Minor Changes

- Create sms users

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.58.0

## 10.7.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.57.0

## 10.7.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.56.0

## 10.6.0

### Minor Changes

- Add a getByDomain function for cutsom domains and a tenant-id middleware

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.55.0

## 10.5.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.54.0

## 10.4.0

### Minor Changes

- Create a migration to make the id column for custom domains longer

## 10.3.0

### Minor Changes

- Update cleanup script

## 10.2.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.53.0

## 10.1.0

### Minor Changes

- fbc3a6c: Add a cleanup script

## 10.0.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.52.0

## 9.9.0

### Minor Changes

- Limit the length of the authorization_url to the size of the column

## 9.8.0

### Minor Changes

- Migrate last pages

## 9.7.0

### Minor Changes

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.51.0

## 9.6.0

### Minor Changes

- Create migrations for new login sessions

## 9.5.0

### Minor Changes

- Add an optional session refrence to login_sessions and cleanup old tables

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.50.0

## 9.4.0

### Minor Changes

- Hande idle_expires_at in silent auth

## 0.10.0

### Minor Changes

- Bump kysely version

## 9.3.0

### Minor Changes

### Patch Changes

- Updated dependencies [a9959ad]
  - @authhero/adapter-interfaces@0.49.0

## 9.2.0

### Minor Changes

- Add a cloudflare adapter

## 9.1.0

### Minor Changes

- Get passwords can return null

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.48.0

## 9.0.0

### Minor Changes

- Add custom domains table and adapter

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.47.0

## 8.3.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.46.0

## 8.2.0

### Minor Changes

- Create temporary tables

## 8.1.0

### Minor Changes

- Update entities for sessions and refresh tokens

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.45.0

## 8.0.0

### Minor Changes

- Recreate the tables for sessions and refresh tokens

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.44.0

## 6.1.0

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.43.0

## 6.0.0

### Minor Changes

- Update session entity

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.42.0

## 5.1.0

### Minor Changes

- Add refresh token grant support

## 5.0.0

### Patch Changes

- Updated dependencies [23c2899]
  - @authhero/adapter-interfaces@0.41.0

## 4.0.0

### Minor Changes

- Add refresh tokens to jwt

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.40.0

## 3.0.0

### Minor Changes

- Store refresh tokesn

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.39.0

## 2.1.0

### Minor Changes

- Add the refersh tokens to the datbase model

## 2.0.0

### Minor Changes

- Add table for refresh tokens

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.38.0

## 1.0.0

### Minor Changes

- Optimized bundles

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.37.0

## 0.28.1

### Patch Changes

- Remove list params where not needed

## 0.28.0

### Minor Changes

- use default listparams

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.36.0

## 0.27.0

### Minor Changes

- fix json format for connection options

## 0.26.1

### Patch Changes

- Updated dependencies
- Updated dependencies [a0a18c9]
  - @authhero/adapter-interfaces@0.35.0

## 0.26.0

### Minor Changes

- Set the login count to 0

## 0.25.4

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.34.0

## 0.25.3

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @authhero/adapter-interfaces@0.33.0

## 0.25.2

### Patch Changes

- update all build packages
- Updated dependencies
  - @authhero/adapter-interfaces@0.32.1

## 0.25.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.32.0

## 0.25.0

### Minor Changes

- set used_at for codes

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.31.0

## 0.24.4

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.30.0

## 0.24.3

### Patch Changes

- Updated dependencies [fbc0e55]
  - @authhero/adapter-interfaces@0.29.1

## 0.24.2

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.29.0

## 0.24.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.28.0

## 0.24.0

### Minor Changes

- 14794b6: support id-tokens
- moved token types from the interfaces to the authhero package

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.27.0

## 0.23.0

### Minor Changes

- add ip to logins table

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.26.0

## 0.22.0

### Minor Changes

- added email providers and removed tickets
- Added email providers

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @authhero/adapter-interfaces@0.25.0

## 0.21.0

### Minor Changes

- add code verifier to codes table

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.24.0

## 0.20.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.23.0

## 0.20.0

### Minor Changes

- do not pass interfaces as peer dependency

## 0.19.0

### Minor Changes

- pass the interfaces as a peer dependency

## 0.18.1

### Patch Changes

- remove the iife build files
- Updated dependencies
  - @authhero/adapter-interfaces@0.22.1

## 0.18.0

### Minor Changes

- Get the demo project rendering

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.22.0

## 0.17.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.21.0

## 0.17.0

### Minor Changes

- Add the keys endpoints

## 0.16.0

### Minor Changes

- Store hook booleans as integers

## 0.15.0

### Minor Changes

- 26e2ef9: Fixed the connection tests and handle include_totals correctly

## 0.14.0

### Minor Changes

- a4b587d: Added the connection routes

## 0.13.4

### Patch Changes

- Expose the migration script for kysely and add authhero test
- Updated dependencies
  - @authhero/adapter-interfaces@0.20.3

## 0.13.3

### Patch Changes

- Update packages
- Updated dependencies
  - @authhero/adapter-interfaces@0.20.2

## 0.13.2

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.20.1

## 0.13.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.20.0

## 0.13.0

### Minor Changes

- Handle patch for app_metadata and user_metadata

## 0.12.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.19.0

## 0.12.0

### Minor Changes

- Expose app_metadata and user_metadata

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.18.0

## 0.11.2

### Patch Changes

- Add json parsing of connection options in the get client

## 0.11.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.17.1

## 0.11.0

### Minor Changes

- Change to use a json field for connection options

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @authhero/adapter-interfaces@0.17.0

## 0.10.0

### Minor Changes

- Remove old properties of connections

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.16.0

## 0.9.7

### Patch Changes

- Change the allowed_clients on the application to be string in kysely and array of strings in interfaces
- Updated dependencies
  - @authhero/adapter-interfaces@0.15.6

## 0.9.6

### Patch Changes

- Convert booleans to integers

## 0.9.5

### Patch Changes

- Changed so promptsetting uses a partial for the update
- Updated dependencies
  - @authhero/adapter-interfaces@0.15.5

## 0.9.4

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.15.4

## 0.9.3

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.15.3

## 0.9.2

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.15.2

## 0.9.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.15.1

## 0.9.0

### Minor Changes

- Update kysely adapter for connection

### Patch Changes

- Add promptestting addapter
- Updated dependencies
- Updated dependencies
  - @authhero/adapter-interfaces@0.15.0

## 0.8.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.14.0

## 0.8.0

### Minor Changes

- Remove the certificate type and add new update method

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @authhero/adapter-interfaces@0.13.0

## 0.7.14

### Patch Changes

- Updated kysely for signing keys
- Updated dependencies
- Updated dependencies
  - @authhero/adapter-interfaces@0.12.0

## 0.7.13

### Patch Changes

- Remove the otp table
- Updated dependencies
  - @authhero/adapter-interfaces@0.11.9

## 0.7.12

### Patch Changes

- Removed unused tables
- Updated dependencies
  - @authhero/adapter-interfaces@0.11.8

## 0.7.11

### Patch Changes

- Filter on tenant_id if avaialble
- Updated dependencies
  - @authhero/adapter-interfaces@0.11.7

## 0.7.10

### Patch Changes

- Rebuild the kysely adapter
- Updated dependencies
  - @authhero/adapter-interfaces@0.11.6

## 0.7.9

### Patch Changes

- Added a connection_id property to the codes
- Updated dependencies
  - @authhero/adapter-interfaces@0.11.5

## 0.7.8

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.11.4

## 0.7.7

### Patch Changes

- Add husky to create builds on commit

## 0.7.6

### Patch Changes

- Fix typo in application get kysely adapter

## 0.7.5

### Patch Changes

- Simplify client
- Updated dependencies
  - @authhero/adapter-interfaces@0.11.3

## 0.7.4

### Patch Changes

- Refactor applications and clients
- Updated dependencies
  - @authhero/adapter-interfaces@0.11.2

## 0.7.3

### Patch Changes

- New build of kysely

## 0.7.2

### Patch Changes

- Handle empty allowed strings

## 0.7.1

### Patch Changes

- Update the application types
- Updated dependencies
  - @authhero/adapter-interfaces@0.11.1

## 0.7.0

### Minor Changes

- Add the addons property

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @authhero/adapter-interfaces@0.11.0

## 0.6.11

### Patch Changes

- Trim the logs description when writing a new entry
- Update the lucene filters to handle comparisons

## 0.6.10

### Patch Changes

- Fix the id column for logins

## 0.6.9

### Patch Changes

- 12d5d9f: Skip recursion for unflatten

## 0.6.8

### Patch Changes

- Fix the flatten helper and remove nulls from logins

## 0.6.7

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.10.5

## 0.6.6

### Patch Changes

- Build kysely adapter

## 0.6.5

### Patch Changes

- Add the redirect_uri to the authparmas for the authentication codes"

## 0.6.4

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.10.4

## 0.6.3

### Patch Changes

- Handle boolean values
- Updated dependencies
  - @authhero/adapter-interfaces@0.10.3

## 0.6.2

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.10.2

## 0.6.1

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.10.1

## 0.6.0

### Minor Changes

- Fixed issue with incorrect id in logins table

## 0.5.5

### Patch Changes

- Updated the types for logins and fixed the packaging for authhero
- Updated dependencies
  - @authhero/adapter-interfaces@0.10.0

## 0.5.4

### Patch Changes

- Fix plural on the logins adapter
- Updated dependencies
  - @authhero/adapter-interfaces@0.9.2

## 0.5.3

### Patch Changes

- Exported the login adapter.

## 0.5.2

### Patch Changes

- Centralized all codes to the codes table and added a new logins table for the login sessions. The old tables will be removed in the next update
- Updated dependencies
  - @authhero/adapter-interfaces@0.9.1

## 0.5.1

### Patch Changes

- Export themes adapter

## 0.5.0

### Minor Changes

- Added themes and changed primary key for sessions

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.9.0

## 0.4.3

### Patch Changes

- Did a new build for the kysely adapter

## 0.4.2

### Patch Changes

- Fixed updates for applications

## 0.4.1

### Patch Changes

- Return null if a client isn't found

## 0.4.0

### Minor Changes

- Moved bcrypt out of adapter

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.8.0

## 0.3.0

### Minor Changes

- Updated the builds and d.ts files

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.7.0

## 0.2.0

### Minor Changes

- Added a package for kysely

### Patch Changes

- Updated dependencies
  - @authhero/adapter-interfaces@0.6.0
