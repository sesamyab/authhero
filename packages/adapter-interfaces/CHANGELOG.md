# @authhero/adapter-interfaces

## 5.0.0

### Major Changes

- 39d1bf9: Erasure block service (pilot, #1979): a permit whose holder is gone no longer holds up an erasure or the opening of a tenant.
  - `claimPermit` replaces `permitHolds`. A permit is claimed once, right before its result is handed over. Permits that were never claimed hold nothing back.
  - A claim that isn't given back still blocks. `settleClaim` records a person's decision about it, and `claims` lists them. Nothing is settled by time.
  - `ErasureStorage.subjects.raiseGenerations` raises a subject's generations, so writes that were approved earlier change nothing. An intent names the generation to reach, `confirmWritesFenced` checks it against what the tenant's current database answers, and `decide` and both confirmations require it. After a close it has to be confirmed again.
  - A Durable Object with existing state is upgraded when it starts. Permits it already holds count as claimed.

  **Breaking for code that uses `@authhero/cloudflare-adapter/erasure`:** `openPermit` takes a list of subjects with their generations, `closePermit` takes the claim id, `open` takes `installed_generation`, and `links_changing` is replaced by `writes_fenced`. **Breaking for code that implements `ErasureStorage`:** `subjects.raiseGenerations` is new.

  There is no database migration. Nothing in AuthHero uses the service yet, so nothing changes unless a host calls it.

- 772474d: Add `createUserDataEncryption`, which seals and opens personal data with a key per user and purpose (#1979). Keys are stored only wrapped, under key-encryption keys from a provider. `createTenantKeyEncryptionKeys(ENCRYPTION_KEY)` is a ready-made one that derives a key per tenant from the existing `ENCRYPTION_KEY`. Replacing `ENCRYPTION_KEY` then requires that the user keys are wrapped again before the old value is dropped.

  **Breaking for code that calls or implements `ErasureStorage`:** every user key now has a random `key_id`. `keys.insertFirst` requires it, and `keys.get` takes it instead of the version. Nothing else in these two packages changes incompatibly. The drizzle migration `0038_user_key_ids` adds the column and a unique index to `user_keys`.

  It is not used by AuthHero yet: no login, event or archive is encrypted, and nothing changes unless a host calls it.

  `@authhero/multi-tenancy` accepts `@authhero/adapter-interfaces` 5.x as well as 4.x.

### Patch Changes

- 00a22b0: Fix `q` filters that contain `OR`. With the kysely adapter, `GET /api/v2/users` answered 500 for them. Every clause now means the same inside and outside an `OR`: negation, `_exists_`, ranges and free text are applied, and `AND` binds tighter than `OR`.

  `NOT field:value` now works like `-field:value`. With the database adapters, grouping with parentheses, which is not supported, and `NOT` on a bare term now answer 400 instead of changing which rows match. A quoted bare term is searched for without its quotes.

  `GET /api/v2/users/{user_id}/logs` applies `q` to every linked identity, not only the last one.

- 5ce38e2: Sign-in codes, magic links and password reset mails are sent to the address stored on the account, and are only accepted for that account while it has that address. A verification link is only accepted while the account has the address the link was sent to.

  User lookups by email, username or phone number compare the value of the returned users, ignoring case and surrounding spaces. This includes users imports with `upsert`, the SCIM `userName` filter and the user given to `pre-screen` actions.

  When the mail service refuses an address, the login page says that the email is invalid instead of answering with a 500, or shows its usual page where the message could tell whether an account exists. An `emailService` adapter can mark such an error with `code: "invalid_recipient"`.

- 00a22b0: A `q` with a backslash before a space no longer answers 500. The escaped space stays part of its term.
- f1301e2: A users-import job with `upsert` keeps the id of the user it updates.
  - The job writes only what the file contains. `user_id`, the provider and the connection of an existing user stay as they are, and `name`, `email_verified` and `phone_verified` keep their value when the file leaves them out. A new email address or phone number still starts as unverified unless the file says otherwise.
  - `users.update` ignores `user_id`, `tenant_id` and `created_at` in the kysely and aws adapters, as the drizzle adapter already did.

- de5fdcd: Add `createErasureStorage(db)`, the storage for wrapped per-user keys and permanent erasure (#1979), for MySQL databases that several tenants share. The migration `2026-12-29T12:00:00_erasure_storage` creates five empty tables and locks no existing one. Nothing uses the storage yet: it is not part of the data adapters, and login, user deletion and the Management API are unchanged.
- 558220c: Add descriptions and keywords to the npm packages, and point links at `www.authhero.net` and `docs.authhero.net`. The READMEs of the AGPL-3.0 packages no longer say MIT.
- 00a22b0: Follow-up fixes for `q` filters:
  - In an `OR` query, a part with a field that cannot be filtered on now matches nothing, instead of matching on its remaining clauses.
  - `NOT _exists_:linked_to` at the start of a users query means the same as `-_exists_:linked_to`.
  - The user logs endpoint accepts quoted text that mentions `user_id`, and keeps whitespace inside quoted values.
  - A negated filter on Analytics Engine logs leaves out logs where the field is empty, like the database adapters.

- 00a22b0: `GET /api/v2/users/{user_id}/logs` validates `q` and answers 400 for unsupported input, such as `OR` or a filter on `user_id`.

  Values placed in internal `q` filters are escaped.

  With the database adapters, parentheses and a leading minus on a bare term, as in `Anna (Work)` or `-jane`, now answer 400. Put such text in quotes to search for it: `"Anna (Work)"`.

## 4.50.1

### Patch Changes

- 9d53586: Clear a tenant's `provisioning_error` when a later provision or upgrade succeeds. The error of the failed attempt used to stay on the tenant after it was `ready` again.
  - `tenants.update` now clears `provisioning_error` when it is `null`. An `undefined` value still leaves it as it is.
  - A tenant that already shows an old error keeps it until its next provision or upgrade: success clears it, a failure replaces it.
  - Upgrade the packages together: an older database adapter ignores the `null`.

## 4.50.0

### Minor Changes

- 213e796: An action that keeps the CPU busy no longer outlives its timeout and then counts as a success.
  - `WorkerLoaderCodeExecutor` passes Cloudflare's limits for dynamic workers on every run: 5000 ms of CPU time and 1000 subrequests. Change them with the new `limits` option. Waiting for the network is not CPU time, so actions with slow network calls keep working. A run that reaches a limit fails.
  - The executor now applies `timeoutMs` itself, which also covers the action test endpoint.
  - A run that ends after the timeout is recorded as `action_timeout` and its API calls are dropped, whichever executor ran it. Blocking and `fail_closed` hooks refuse the request.
  - `CodeExecutionResult` has an optional `timedOut`, which an executor sets when it gave up because of `timeoutMs`. The run is then always recorded as `action_timeout`.

  Local `workerd` accepts the limits but does not enforce them.

- 66c0724: Add per-tenant rate limits for the Management API.
  - A tenant's new `management_api_rate_limit` field names a tier, such as `standard`. The tier's limits come from the `rateLimit` adapter, in the scopes `management-api:{tier}:read`, `:write` and `:heavy` (exports and imports).
  - **Nothing changes until you set it.** A tenant without a tier, or a deployment without a `rateLimit` adapter, is not limited.
  - Only the control plane can set or change the tier, with `PATCH /tenants/{id}` or `tenantDefaults`. Control-plane callers are not limited.
  - A refused request gets a `429` with `Retry-After` and writes no `fapi` log entry.
  - The Management API now exposes `Retry-After` to browsers through CORS.

  Apply the migration before deploying: `0037_tenant_management_api_rate_limit` for drizzle, `2026-12-28T12:00:00_tenant_management_api_rate_limit` for kysely.

- 20074df: `fetchAll` returns the whole list or throws. Several adapter lists ignored the sort or the position it pages by, so with more than 100 rows it could leave rows out, and a config sync with pruning could then remove rows that are still shared.
  - The kysely, drizzle and aws lists now honor `sort` by their unique field and `>` / `<` on it in `q`. For kysely this concerns actions, connections, resource servers, roles, flows, forms, codes, clients, organizations and a user's organizations; for drizzle resource servers, forms, organizations and a user's organizations; for aws every list `fetchAll` is used with.
  - In the aws adapter, a membership whose organization was deleted no longer makes a page of a user's organizations shorter than asked for.
  - In the kysely adapter, `sort` now also takes effect on the Management API lists of those entities that ignored it. An unknown sort field is ignored. Without a sort, the lists that had no defined order are ordered by id.
  - Before `fetchAll` reads a second page it checks, with one extra request, that the list sorts and filters by the cursor field, and throws when it does not.
  - The parent check of a tenant update reads the tenant list once instead of once for each tenant below it.
  - `fetchAll` throws when there are more than `maxItems` items (10,000 by default) instead of returning the first ones with a warning. Set `maxItems: -1` to read everything, or the new `allowTruncated: true` where a part of the list is good enough.
  - `fetchAll` also throws when the response has no array under the given key, or when an item on a full page has no value for the cursor field.

  Upgrade the adapter together with `authhero`: with an older adapter, `fetchAll` throws for the affected lists once they have 100 rows or more.

- 561c911: SCIM `/Groups`: validate members and build list pages with a few queries instead of one or more per item, so large requests fit D1's per-invocation query limit. Adds two optional adapter methods, `users.getConnectionsByIds` and `userGroups.listMembersOfGroups`. Adapters without them keep working.
- f19df6a: The ID token's `acr` claim now states the level the login reached instead of repeating the first requested `acr_values` entry. It is `http://schemas.openid.net/pape/policies/2007/06/multi-factor` when the login completed MFA, together with `amr: ["mfa"]`, and is omitted otherwise. Refreshed ID tokens and silent authentication follow the browser session's MFA state. Discovery now publishes `acr_values_supported`.

  Applications that expect `acr` to echo a requested value have to change: the claim is missing when the user did not complete MFA. `acr_values` still doesn't trigger MFA.

## 4.49.0

### Minor Changes

- e827663: Impersonation is recorded on the login session, and the browser session keeps belonging to the user who signed in. No database migration is needed. Upgrade `@authhero/aws-adapter` together with `authhero` if you use it: an older version drops the new session field.

  Behaviour changes for applications that use impersonation:
  - Tokens carry `act.sub`, last at most one hour and come without a refresh token for every response type, including the authorization code flow with `offline_access`.
  - Silent authentication from the impersonating application answers `login_required`. A new interactive login, and other applications in the same browser, continue as the user who signed in.
  - Browser sessions changed to another user by an earlier version need a new sign-in.
  - Third-party applications need the target user's existing consent. Device logins and logins to the account and connect pages can't be continued as another user.
  - Log entries written for an impersonation have `details.impersonation` with the ids and emails of both users, and no connection. `simp` is written for both users.
  - Back-channel logout tokens for impersonated logins contain `sid` without `sub`.

- 0abfa4a: Code hooks that a tenant inherits from the control plane at read time now run. Their code and secrets were looked up in the tenant itself, where they don't exist, so the hook was listed but did nothing.
  - The code and secrets of an inherited hook are loaded from the control plane, for every trigger. The event, the API calls, the logs and the execution record stay in the tenant. A tenant's own hook can only run the tenant's own code, whatever `code_id` it is created with.
  - User writes made through the management API run inherited code hooks as well.
  - The control-plane defaults projection copies the actions and hook code that inheritable hooks run into a Workers for Platforms tenant's database, with their secrets encrypted under the control-plane key. Sync the defaults again to bring them to tenants that already exist.

  Before you upgrade, check which code hooks the control plane shares with its tenants: they start running for every tenant that inherits at read time.

### Patch Changes

- 0abfa4a: One setting decides whether a control plane hook runs for tenants: its `scope`. Tenants that inherit at read time now use the same rule as synced tenants. `metadata.inheritable` is only read when `scope` is not set, so hooks without a scope behave as before.

  **Behaviour change for tenants that inherit at read time:**
  - Hooks with `scope` `shared` or `platform` that don't have `metadata.inheritable: true` **start** running.
  - Hooks with `scope: "local"` and `metadata.inheritable: true` **stop** running.

  **Behaviour change for synced tenants:** a shared hook now brings the action it runs, also when the action itself is not shared. Such hooks **start** running with the next sync. Before, the hook was copied without its action and did nothing, or denied logins if it was set to `fail_closed`.
  - The copied action only runs. It is hidden from the tenant's management API, its secrets are copied as stored, and a pruning sync removes it when no shared hook uses it any more. An action you shared yourself keeps its own scope.
  - If the tenant has an action with the same name, the hook still runs the control plane's code and the tenant's action is not touched.
  - With a synced tenant in the middle of a chain of tenants, a hook reaches the tenants below it once instead of twice.
  - For tenants with their own database, upgrade the tenant workers before the control plane.

  List the hooks in all these groups before you upgrade with the read-only script in the docs, under "Who Runs a Control Plane Hook" on the runtime fallback page.
  - Platform hooks inherited at read time are hidden from the tenant's management API, as synced ones are, and so are the results of actions the tenant can't see. Execution records keep the tenant's own results, where before a record with a platform action in it was not found at all. Whether a result is hidden is stored when the action runs, so it stays hidden after the hook is removed.
  - If a sync can't write the code of a hook, the hook keeps the code it had, and a new hook is not created until its code is there.
  - The admin has one control for this, "Who runs it", when creating and editing a hook. The separate "Inheritable" checkbox is gone.

## 4.48.0

### Minor Changes

- c9d9837: `api.users.ensure` now works in any custom connection whose strategy has no login handler, and gives the same user ids as Custom Token Exchange: `<strategy>|<id>`. The `allow_action_users` connection option is removed. Connections with `strategy: "external"` keep working with their existing user ids. Primaries in custom connections stay primary when an Action links accounts, also when Custom Token Exchange created them.

## 4.47.0

### Minor Changes

- 6145aa4: Storage for wrapped per-user data keys and permanent erasure, the first step of #1979. Nothing uses it yet, and login, user deletion, the Management API and the tenant export work as before.

  `@authhero/adapter-interfaces` gets the `ErasureStorage` contract. `@authhero/drizzle` implements it with `createErasureStorage(db)` and adds migration `0035_erasure_storage`, which only creates new tables: `user_keys`, `user_subjects`, `tombstones`, `erasure_steps` and `tenant_generations`. They stay empty unless a host creates the storage, and it is not a member of `DataAdapters`. Create it only on a tenant's own database, never on the control plane's.

  The kysely and DynamoDB adapters do not support it.

## 4.46.0

### Minor Changes

- 8b3d70e: "Synchronize now" on a directory provisioning can run a large directory to the end. When the tenant operations executor lists the new `directory-sync` kind, the request enqueues a `directory-sync` operation instead of doing one 10-second slice itself. The engine runs that operation with `runDirectorySyncOperation`, one slice per step, until the sync is no longer pending. It shares the sync's lease with the scheduled `runDirectorySync`, so both can run, and it waits with `step.sleep` while another run holds the sync. Deployments whose executor doesn't list the kind, and requests whose enqueue fails, keep today's behaviour: one slice in the request and the rest by the scheduled job.

  The Cloudflare Workflows executor and `reconcileTenantOperations` support `directory-sync`. `POST /tenants/{id}/operations` refuses it with `400`, because a sync is requested on its connection.

- 2ebba43: Directory sync makes far fewer database round trips per user, so a run gets through about three times as many users before its deadline. A page's users and their claims are read in a few queries instead of three or four per user, the hooks, connections and provisioning that the user hooks read for every user are read once per run, and the users of a page are synced four at a time (never more at once than the run has writes left). Creating 20 users went from 259 adapter calls to 84 and updating them from 120 to 62. Hooks, outbox events and logs run for every user as before.

  `ScimExternalIdsAdapter` gets an optional `listByUserIds`, implemented by the kysely and drizzle adapters.

  The drizzle adapter stores a user's `profileData` as the JSON string it is given instead of encoding it a second time, and returns it with the user as the kysely adapter does (rows written before are unwrapped when read). Directory sync on drizzle wrote every user again on every sync because it never saw the profile it had stored.

## 4.45.0

### Minor Changes

- 3a5654f: Require the accounts of a domain to sign in through the company's Google Workspace connection. Off by default: list the domains in `options.enforced_domains` on the `google-apps` connection. The Google button then lets users choose an account and sends a Workspace account to its connection, and every other way into a protected account is refused, also through linked identities, existing sessions and refresh tokens. See the docs page "Google Workspace Enforcement" for what happens to existing sessions when you turn it on.
- bad3ac4: Let plus-addresses (`user+tag@example.com`) skip Home Realm Discovery for a connection, so that they continue with the application's normal login steps. Off by default: set `options.hrd_skip_plus_addresses: true` on the connection. Domains with an enforced Google Workspace sign-in ignore the option.

## 4.44.0

### Minor Changes

- f3106ea: Add the tenant flag `flags.reject_unknown_user_connections`, off by default. With it on, `POST /api/v2/users` answers `400 inexistent_connection` ("The connection does not exist.") for a `connection` the tenant doesn't have, as Auth0 does. A connection can be named by name or id. `email`, `sms` and `Username-Password-Authentication` are accepted when the tenant has a connection of that type, whatever it is called.

  With the flag off such a request still creates the user. Its tenant log entry now has the description `User created with unknown connection` instead of `User created`, and the requested name in `connection`, so `type:sapi description:"User created with unknown connection"` lists the requests the flag would refuse.

## 4.43.0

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

- 1e64f3f: Remove the classic universal login at `/u` (#1743, #1744). Every application now logs in through the widget login at `/u2`, which is also served at `/u`.

  Removed from `authhero`:
  - The classic login pages (`/u/login/identifier`, `/u/enter-password`, `/u/login/email-otp-challenge`, `/u/signup`, `/u/account`, `/u/impersonate`, `/u/continue`, `/u/forms/...`, `/u/validate-email`, `/u/pre-signup`, `/u/css/tailwind.css`, `/u/js/client.js` and the others), and `universalApp` in the object `init()` returns.
  - The login-version setting: `flags.universal_login_version` on the tenant and `client_metadata.universal_login_version` on an application. Stored values are ignored, so older rows still parse. Form hooks, page hooks, `/authorize`, SAML and the connection callback always use `/u2`.
  - The `login-migration` CLI.
  - The legacy JSX components (`AuthLayout`, `IdentifierPage`, `Button`, `SocialButton` and the rest of the `components` exports), the `tailwindCss` and `injectTailwindCSS` exports, the `authhero/styles` export, the Storybook, and the i18next strings only those pages used. `/widget/client.js` now only carries the private-browsing check the `/u2` pages use.

  `/u` now serves the same widget login as `/u2`, so hooks and links into `/u` (for example `api.redirect.sendUserTo("/u/impersonate")`) keep working and land on the `/u2` screens. Classic paths with no `/u2` screen, such as `/u/forgot-password`, `/u/pre-signup` and `/u/validate-email`, are not served.

  Kept: `/widget/*`, `/widget/client.js` and the `/u/widget/*` alias for the widget bundle. The published assets keep it at `dist/assets/u/widget`, and a `widgetHandler` that strips `/u/widget` keeps working on both paths.

  `@authhero/adapter-interfaces` drops `universal_login_version` from the tenant `flags` type. The admin removes the "Use the widget login (/u2)" switch and the application "Login version" select, and drops the old values when it saves. `@authhero/multi-tenancy` and `create-authhero` no longer stamp `universal_login_version: "2"` on new tenants and applications.

  **Upgrading:** serve the widget bundle at `/widget/*` (through `widgetHandler`, or as static files under `/widget/` or `/u/widget/`) and check that `GET <base-url>/widget/authhero-widget.esm.js` returns it. Tenants or applications pinned to `"1"` move to `/u2`. Hooks and links into `/u` keep working; point new ones at `/u2`. Password-reset and pre-signup links sent to `/u` before the upgrade stop working; users can request new ones. If you compose the routers yourself, stop mounting `universalApp`. See https://docs.authhero.net/customization/login-version.

- 516e2f7: Let users revoke the applications they have granted access to, and make revoking a grant take effect.
  - New `/u2/account/apps` page, linked from the account hub, lists the user's grants (application, granted scopes, last use) with a Revoke button. It fires `pre-screen` as `account-apps` with the `revoke-grant` operation.
  - Revoking a grant, from that page or through `DELETE /api/v2/grants/{id}` and `DELETE /api/v2/grants?user_id=`, now also revokes the refresh tokens the user holds for the grant's client.
  - `GrantsAdapter` gains `getById`, implemented in the kysely and drizzle adapters. Custom grants adapters need to add it.
  - Fix the action buttons on the account pages, which did nothing when clicked: Unlink on linked accounts, Remove on security settings, and Rename and Remove on passkeys. Buttons rendered in rich text sit outside the widget's form, so they now submit through a shared script that posts via the widget.

## 4.42.0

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

- 9b234e2: Allow printable Unicode in group names, through SCIM `displayName` and the Management API alike. A name is 1–128 characters counted in code points, so `Säljare`, `営業チーム` and `🚀 Launch` are valid; control characters, line breaks, bidi controls, invisible format characters and unpaired surrogates are rejected with `400`. Names are stored and returned exactly as sent (no trimming or Unicode normalization) and compared exactly. Auth0 allows only printable ASCII, so such a group cannot be moved to Auth0 as it is; every name Auth0 accepts is still accepted. The rule is defined once as `groupNameError` in `@authhero/adapter-interfaces`. SCIM filters now also decode JSON `\uXXXX` escapes in string values. Compound SCIM `/Groups` filters now compare values exactly, like the targeted `displayName`/`externalId` lookups, instead of lowercasing them.

### Patch Changes

- 0c40e39: `roles.create` uses the `id` it is given, like the other adapters, instead of always generating one. An id that is already taken is refused with a 409. The `RolesAdapter.create` contract now says so explicitly, and creating the admin role fails with a clear error on a custom adapter that picks its own id.

## 4.41.0

### Minor Changes

- a150754: Database connections get two new options, both stored in the connection options (no migration):
  - `options.non_interactive`: the connection's users are created only by server-side flows (custom token exchange, including its action profiles, and the Management API) and sign in through session transfer. The connection is never offered for password login, signup or password reset, whatever its place in an application's connection list, and `/authorize?connection=`, the `/co/authenticate` realm and `/dbconnections` refuse it like a connection the application doesn't enable. Enabling it on an application lets that application accept session transfers for its users.
  - `options.disable_self_service_change_password` (Auth0): hides the "Forgot password" link, sends no reset email and makes `/dbconnections/change_password` answer `400 invalid_request`.

  Auth0 parity for `disable_signup`: `screen_hint=signup` no longer overrides it on the universal-login signup screens, and custom token exchange creates users in a connection with `disable_signup` (or `non_interactive`) whether or not the exchange application enables that connection. When a validate-registration hook, action or webhook, or a pre-registration hook or action, refuses a user created by custom token exchange, the token endpoint answers with an OAuth error body (`access_denied`).

  Both options are available in the admin UI's database connection settings.

- 523a760: SCIM `/Groups` on each connection's SCIM endpoint (#1883).
  - `GET`, `POST`, `PUT`, `PATCH`, `DELETE /Groups` and `POST /Groups/.search`, mapped to user groups of type `connection`. `displayName` is unique per connection and `externalId` is supported. Members are users of the same connection only.
  - Group PATCH accepts the Okta and Entra operation shapes, including `members[value eq "…"]` removes and `remove` with a member list. Membership changes are idempotent.
  - More than 100 membership changes in one request are staged as a durable `scim_group_members` tenant operation, applied in chunks and in the order they were accepted. An operation is not advanced until all of its rows are staged. A full replacement cancels queued changes only once it has been validated, and it waits for any chunk still being written before reading the member set (`503` if that takes longer than 10 seconds; the retry waits for the same chunk, because an operation is only marked cancelled once nothing is writing it). A rejected request changes nothing: members are validated before the group's attributes are written, and inline attribute and member changes are one atomic write (`groups.createWithMembers` / `updateWithMembers`, a single batch on D1). When a large `POST` fails to stage its members, the new group is removed and the operation marked failed, so a retry of the same request succeeds instead of answering `409`. A large `PUT`/`PATCH` stages its job held (`stageMembershipChanges({ hold: true })`, then `releaseMembershipChanges`) and writes the attributes in between, so neither half survives the other failing. The held job records the attributes it waits for: a pass that finds them on the group releases it (the request could write them but not release the job), and one whose attributes never arrive fails after the staging timeout. A later SCIM rename first releases the group's held jobs whose attributes are on the group (`releasePublishedOperations`), so it cannot strand them, and every SCIM attribute write is compare-and-set on the name and external id it saw (`GroupWriteCondition`): a rename that raced another re-reads the group, releases what it must, and retries (`503` after three attempts). An inline update of a group deleted concurrently answers `404`. `resumeScimGroupMemberships` resumes them from a scheduled handler, and `runRetention` removes finished ones.
  - SCIM tokens can be scoped with `get:groups`, `post:groups`, `put:groups`, `patch:groups` and `delete:groups`.
  - `/ResourceTypes` and `/Schemas` advertise the Group resource.

- d6f58d2: Add the user groups Management API and group roles in tokens (#1883).
  - Auth0's group endpoints: `GET /groups`, `GET|PATCH|DELETE /groups/{id}`, `GET /groups/{id}/members`, `GET|POST|DELETE /groups/{id}/roles`, `GET /users/{id}/groups`, `GET /roles/{id}/groups`, `GET /organizations/{id}/groups`, `GET|POST|DELETE /organizations/{id}/groups/{group_id}/roles` and `GET /organizations/{id}/roles/{role_id}/groups`, with Auth0's scopes and `from`/`take` pagination. AuthHero extensions: `POST /groups` (creates `type: "tenant"` groups), `PATCH /groups/{id}` and `POST|DELETE /groups/{id}/members` for tenant groups. The routes answer 501 when the data adapter has no groups.
  - New management scopes are seeded: `read|create|update|delete:groups`, `read|create|delete:group_members`, `read|create|delete:group_roles`, `read:organization_groups` and `read|create|delete:organization_group_roles`.
  - Token issuance resolves permissions in one statement (`userGroups.listEffectivePermissions`) instead of one `rolePermissions.list` per role. Group roles follow the scope rule of direct roles: tenant-level roles always, organization roles only in that organization's tokens. Org tokens still require membership.
  - Organization tokens now also carry the user's tenant-level direct permissions, the same rule as for roles.
  - `event.authorization.roles` lists tenant-level roles inherited from groups as well as direct ones.

- e2c3191: Effective permissions and roles of a user (#1883 phase 2, AuthHero extensions):
  - `GET /api/v2/users/{id}/effective-permissions` lists the permissions a token for the user would carry (direct permissions, permissions of direct roles, and permissions of roles assigned to the user's groups and their ancestor groups), each with every source: `{ type: "direct" }` or `{ type: "role", role_id, group_id?, depth? }`. Filters: `audience` (exact, case-sensitive) and `organization_id` (adds that organization's assignments, as in an organization token). Ordered by `resource_server_identifier`, then `permission_name`, with `from`/`take` checkpoint pagination. Scope `read:users`.
  - `GET /api/v2/users/{id}/effective-roles` lists the roles that apply to the user, each with its sources: `{ type: "direct" }` or `{ type: "group", group_id, depth }`. Same filters; `audience` keeps roles that grant at least one permission on it. Ordered by `name`, then `id`.
  - `userGroups.listEffectivePermissions` accepts a missing `audience` and then returns every resource server's permissions.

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

- ddde38f: Groups and roles claims in user access tokens (#1883 phase 2, AuthHero extensions):
  - `resource_servers.options.include_groups_claim` adds a `groups` claim (RFC 9068 §2.2.3.1) with the names of the user's groups and of every group they are nested in, deduplicated and sorted. Unset falls back to the new tenant flag `flags.include_groups_claim`; off by default. Independent of RBAC.
  - `resource_servers.options.max_permissions_in_token` caps the `permissions` claim (with `token_dialect: access_token_authz`). Above the cap the token has no `permissions` claim and carries a `roles` claim with the names of the roles behind those permissions; direct user permissions are then only visible through `GET /api/v2/users/{id}/effective-permissions`. Ignored for the Management API audience. Unset means no cap.
  - Neither claim name is reserved: hooks can still set `groups` / `roles` on resource servers that leave these features off. When AuthHero emits them, its value wins.

### Patch Changes

- 507e2e4: Make every adapter read the `organization_id` argument of `userPermissions.list` / `listCheckpoint` the same way as `userRoles.list`: `undefined` returns every scope, `""` tenant-level only, `"<id>"` that organization only (#1885).
  - drizzle: `""` now filters to tenant-level permissions instead of returning every scope.
  - aws: `undefined` now reads every scope for both `userPermissions` and `userRoles` (previously only the tenant-level partition). New writes are indexed under GSI1 per user. Assignments written before this release are still returned without a backfill: the every-scope read also reads the tenant-level partition and the partition of each organization the user is a member of. An older organization-scoped assignment in an organization the user has since left is only returned once it is written again (before this release the every-scope read never returned it).
  - drizzle and aws: `userPermissions.create` falls back to `permission.organization_id` when no organization argument is given (as kysely already did), so tenant import keeps the scope.
  - Tenant export writes `organization_id` on organization-scoped `user_roles` rows (read per scope: tenant-level plus each organization the user belongs to), and import restores it. Before, an organization role came back as a tenant-level role after export and import.
  - Tokens without an organization, impersonation and page hooks now read tenant-level direct permissions only. Org tokens keep reading that organization's direct permissions.

## 4.40.0

### Minor Changes

- f2ff306: Branding gets `powered_by_logo_link_url`, where the powered-by mark in the login page footer links to (opens in a new tab). Only an absolute http(s) URL is used; anything else leaves the mark without a link. On the built-in AuthHero mark it replaces the authhero.net link. The kysely, drizzle and DynamoDB adapters store it, in a new nullable column: run the kysely migration `2026-12-10T12:00:00_branding_powered_by_logo_link` or the drizzle migration `0030_branding_powered_by_logo_link` before saving it.

  A child tenant inherits the link together with the powered-by logo: only while it has no powered-by logo of its own, so a child's logo never links to the control plane's site. The admin Branding page edits it as "Powered-by logo link" under the powered-by logos.

## 4.39.0

### Minor Changes

- 5445b5c: Branding gets `powered_by_logo_url_dark`, the powered-by mark of the login footer in dark mode, stored by the kysely, drizzle and DynamoDB adapters. Adds a nullable column through a drizzle migration (`0029_branding_powered_by_logo_dark`) and a kysely migration (`2026-12-09T12:00:00_branding_powered_by_logo_dark`). A child tenant inherits it like the dark favicon: only while it has no powered-by logo of its own. The admin Branding page edits it under the powered-by logo; when empty it shows what dark mode uses (the light logo, or the AuthHero dark mark).
- e1cbf00: Universal Login page chrome: header and footer bars, a new language picker and theme switch, and a template library.
  - The default `/u2/` page now renders one footer bar at every width — terms and privacy links, the powered-by mark, a three-state theme switch (auto, light, dark) and the language picker — instead of floating corner chips plus a separate phone footer. On a phone the footer stacks centred. Bars are in normal flow, so they never cover the card, and the page column no longer jumps at the old 767px breakpoint: `page_layout` left/right keeps the card in place while the window narrows.
  - The language picker is a native popover listing every language as a plain link (the current URL with `ui_locales` set), so it works without JavaScript and keeps the login state. It supports the keyboard and becomes a bottom sheet on a phone.
  - New Liquid tags for page templates: `{% authhero:bar position="top|bottom" variant="bar|band|plain|under" %}…{% endauthhero:bar %}` with `start`/`center`/`end` zones (each element has a default zone, `zone=` overrides it), `{% auth0:footer %}` / `{% authhero:footer %}` (`auth0:footer` renders nothing in a full HTML document, as before), `{% auth0:widget surface="card|none" powered-by="inside" %}` and `{% authhero:legal variant="links|sentence" %}`. In body fragments bars are hoisted to the page edges, and a logo in a bar hides the widget's own logo. Element tags outside a bar still render the corner chips, so existing templates keep working, but the chips are deprecated and will be removed in the next major version.
  - The row under the card and the language menu follow `theme.borders.widget_corner_radius`, and a logo in a bar uses `theme.widget.logo_height` (up to 30px).
  - The bar text colour follows the page background by contrast (`barToneFor` in `@authhero/widget/page-chrome`), with a frosted surface over a background image.
  - `@authhero/widget/page-chrome` exports the new renderers: `renderBar`, `renderHeaderBar`, `renderFooterBar`, `renderBarControls`, `renderLanguageMenu`, `renderThemeSwitch`, `renderLegalLinks`, `renderPoweredBy`, `renderBarLogo`, `parseBarVariant`, `withUiLocales` and `LANGUAGE_MENU_SCRIPT`. `renderMobileFooter` is a deprecated alias of `renderFooterBar`.
  - Deprecated, still honoured: the corner chips (element tags outside a bar, `{% authhero:settings %}`, and `renderLogoChip`, `renderSettingsChip`, `renderPoweredByChip` and `renderLegalChip` in `@authhero/widget/page-chrome`), and `theme.page_background.logo_placement` (`"chip"` still hides the widget's own logo; put `{% authhero:logo %}` in a top bar to show it in a header). `branding.dark_mode_toggle` is unchanged: `false` locks the scheme and hides the theme switch on every template.
  - Admin: Branding → Universal Login has a template library (Standard, Flat with header, Flat with band footer, Card with row underneath, Flat with header controls, Card with header, Minimal) in a **Start from template** select that puts the chosen layout in the editor; saving uses `PUT /api/v2/branding/templates/universal-login`. Saving a template no longer fails with a 500: the admin HTTP client now sends `PUT` bodies as JSON.
  - New translated strings for the picker, theme switch and legal sentence in all eight locales.

## 4.38.0

### Minor Changes

- 9e7fb96: Let tenants turn off the light/dark toggle on /u2 with the new `branding.dark_mode_toggle` setting (#1841). When it is `false`, the toggle is hidden in the settings chip, the phone footer and the `authhero:dark-mode-toggle` slot, and the `ah-dark-mode` cookie is ignored so `branding.dark_mode` always applies. Liquid templates get `page.dark_mode_toggle`, and full-document templates apply a fixed light/dark scheme too. Adds kysely and drizzle migrations, DynamoDB fields (which now also store `dark_mode`; partial branding updates now keep fields they omit, like the SQL adapters) and an admin switch. Unset keeps the current behaviour.

## 4.37.0

### Minor Changes

- 5b0c6b8: Add SAML connections (`samlp` strategy): AuthHero can now be the SAML service provider and sign users in through an upstream SAML 2.0 identity provider such as Okta, Microsoft Entra ID or ADFS, with Auth0-compatible options and endpoints.
  - `@authhero/saml`: AuthnRequest builder, HTTP-Redirect encoding with query-string signing (WebCrypto), IdP metadata parser, SP metadata builder and `validateSamlResponse`, which reads the assertion only from signed content and checks signature, InResponseTo, recipient, audience, issuer and validity window. Signatures are checked through the new `SamlSignatureVerifier` interface; `LocalSamlVerifier` (new `@authhero/saml/local-verifier` entry) implements it with xml-crypto and runs on Node.js and on Cloudflare Workers with `nodejs_compat`.
  - `@authhero/adapter-interfaces`: Auth0's `samlp` connection options (`signInEndpoint`, `signOutEndpoint`, `signingCert`, `metadataUrl`, `metadataXml`, `signSAMLRequest`, `protocolBinding`, `user_id_attribute`, `fieldsMap`, `entityId`, …). The user id is taken from `user_id_attribute`, else `fieldsMap.user_id` (as in Auth0), else the NameID; when migrating from Auth0, keep the same setting so users keep their ids.
  - `authhero`: the `samlp` strategy, the ACS on `POST /login/callback?connection=…`, SP metadata on `GET /samlp/metadata?connection=…`, single-use login state against replay, `init({ samlVerifier })`, metadata resolution on connection create/update, and Home Realm Discovery for SAML connections.
  - `@authhero/admin`: SAML fields on the connection details tab, with the ACS URL and entity ID to give the identity provider.

- e4f78ea: Choose the universal login per tenant. The new tenant flag `flags.universal_login_version` (`"2"` → `/u2`, `"1"` or unset → `/u`) sets the default for a tenant's applications, and `client_metadata.universal_login_version` (`"2"` or `"1"`) still overrides it per application. Unset tenants behave as before, so no data migration is needed. New tenants created by `seed` or the multi-tenancy `POST /tenants` get `"2"`. Adds a `login-migration` CLI (`count`, `check`, `flip`, `rollback`) for moving tenants to `/u2`. `CreateTenantParams` now accepts `flags`, and the DynamoDB adapter stores flags passed on create (it dropped them before, including flags from multi-tenancy `tenantDefaults`).

## 4.36.0

### Minor Changes

- 7eacf33: Make the per-login-session send caps atomic. `LoginSessionsAdapter` gains an optional `updateIfStateDataUnchanged` (compare-and-swap on `state_data`), implemented by the kysely, drizzle and aws adapters. The login OTP cap (`LOGIN_OTP_MAX_SENDS`) and the MFA SMS cap (`MFA_MAX_SMS_SENDS`) now reserve their slot through it, so concurrent requests on one login session can no longer exceed them. Login session context updates are written the same way, re-applied on a concurrent change, so they no longer write back stale state such as an older send counter. Adapters without the method keep the previous best-effort behaviour. `createPassthroughAdapter` mirrors an accepted `updateIfStateDataUnchanged` to secondaries as a plain `update` (new `conditionalSyncMethods` option); writes the primary rejects are not mirrored.

### Patch Changes

- 90a194e: Actions can now block a login (#1816):
  - `credentials-exchange`: `api.access.deny` stops token issuance. The token request returns 400 and no tokens are signed; before, the execution was logged as canceled but tokens were still issued.
  - `post-user-login`: `api.access.deny` fails the login (403 `access_denied`, the login session is marked failed, and a failed-login log is written). `api.idToken.setCustomClaim` and `api.accessToken.setCustomClaim` now add claims to the tokens of that login, including the authorization-code exchange (not refresh-token exchanges). `api.redirect.sendUserTo` and `api.prompt.render` are still not supported, but each call now records an `unsupported_api` error on the execution instead of being dropped silently.
  - New `metadata.fail_closed` on `credentials-exchange`, `post-user-login` and `pre-user-registration` hook bindings: an action that times out, fails or throws denies the request (`action_timeout` / `action_failed`) instead of letting it through. The default is unchanged (fail open).
  - The post-login action type declarations now use Auth0's `api.access.deny(reason)` signature.

## 4.35.0

### Minor Changes

- 546f80d: Actions can anchor users to a record in an external system (issue #1802). `api.users.ensure({ connection, id, profile, app_metadata })` creates or updates `<connection>|<id>` in a connection with the new non-login `external` strategy and `options.allow_action_users: true`, and `api.user.setLinkedTo` can then link the signing-in user under it. Available in `pre-user-registration` and `post-user-login`. External primaries always stay primary, a user already under one is never moved to another by a login, and `external` connections never appear on login screens or work with `/authorize?connection=`. A `pre-user-registration` `setLinkedTo` to a user that doesn't exist now registers the user unlinked and logs `primary_not_found`, instead of failing the registration.
- a94f12c: Replace the `pre-account-action` trigger with a generic `pre-screen` trigger (AuthHero extension; Auth0 has no pre-login trigger).

  `pre-screen` runs before every universal-login screen is shown (`event.transaction.phase: "render"`) and when it is submitted (`"submit"`), on all u2 screens and the classic `/u` pages that have the same screen, including the login screens (identifier, password, passwordless code, signup), password reset, MFA, consent and the account pages. Screens are named with Auth0's Universal Login vocabulary (`login-id`, `login-password`, `reset-password-request`, `mfa-otp-challenge`, ...) plus AuthHero-only names for the account, connect and self-service screens. Actions can continue, `api.redirect.sendUserTo(url, { query })` or `api.access.deny(reason)`. A binding picks its screens in `metadata.screens` (empty = all); render fails open unless the binding sets `metadata.fail_closed`, submit always fails closed. The config callback is `onExecutePreScreen`.

  **Removed:** the `pre-account-action` trigger, the `onExecutePreAccountAction` config callback and their types. No tenant used it. The management API now refuses `pre-account-action` with a 400; hooks still stored with it are ignored, and tenant imports and multi-tenancy syncs skip them with a log line. Its operation names live on as `event.operation` in the submit phase.

  Replacing a trigger's bindings (`PATCH /actions/triggers/{id}/bindings`) now keeps the hook `metadata` of actions that stay bound, so screen filters and custom-provider message types survive a reorder.

- 4c3426f: Universal login v2 input types match /u (#1733):
  - TEXT fields accept `input_mode` and `autocomplete` in their config, and PASSWORD fields accept `autocomplete` (`current-password` or `new-password`).
  - u2 code fields ask for a numeric keypad and `one-time-code` autofill.
  - Signup, password reset and invitation password fields are marked `new-password`, so password managers offer to generate one.
  - The identifier field is only an email field when email is all it accepts; with an SMS connection it is a text field labelled for phone or email.

## 4.34.0

### Minor Changes

- 3d07a99: Add Auth0's `custom-email-provider` and `custom-phone-provider` action triggers (issue #1797). An action bound to one of them delivers outgoing emails or text messages (one-time codes, magic links, verification, password reset and invitation emails, MFA SMS) from the tenant's own system. It receives Auth0's `event.notification`, and `api.notification.drop(reason)` and `api.notification.retry(reason)` work as in Auth0. Existing Auth0 actions run unchanged, and an email provider named `custom` sends all email through the action.

  Two AuthHero extensions: the hook's `metadata.message_types` limits which message types the action handles (the rest keep using the tenant's normal provider; empty means all, as in Auth0), and `api.notification.useDefaultProvider()` hands a message back to the normal provider. Delivered messages are logged as before; drops and failures log `fn` and retries log `wn`. A failed, dropped or timed-out action fails the send instead of falling back silently. The one-time code and message content are scrubbed from logs, execution records and errors.

## 4.33.0

### Minor Changes

- d70e034: Add an Amazon Data Firehose log stream type. A `firehose` stream (`sink`: `aws_region`, `delivery_stream_name`, `aws_access_key_id`, `aws_secret_access_key`, optional `newline_delimited`) is configured per tenant in the admin UI or the management API, and receives each audit event as one record in the Auth0 log stream payload format, sent with SigV4-signed `PutRecordBatch` calls. The secret key is write-only: never returned by the API, kept when an update omits it, and redacted from the audit log. Invalid sinks are rejected with a `400`. Events over Firehose's 1,000 KiB record limit have their `details` truncated; an event still over the limit after that (because of oversized top-level fields such as `description` or `user_agent`) is logged as an error and skipped, so it is not delivered to the stream. `firehose` is an AuthHero extension, not an Auth0 log stream type.

  `runOutboxRelay` now accepts `pipeline`, so events retried by the cron drain also reach the Pipelines archive. Previously, an event whose inline archive delivery failed was marked processed by the cron drain without being archived. Archive destinations are now built when the app is created, so an invalid `outbox.pipeline` config fails `init()` instead of failing requests after their writes committed.

  `LogsDestination` now recognises duplicate log inserts with the shared `isUniqueViolation` helper, so outbox replays on Postgres (SQLSTATE 23505) and drizzle (whose wrapped "Failed query" errors the old message check missed) are treated as already delivered instead of failing every retry before later destinations run.

- 2f19488: Optional dark-scheme overrides for themes (#1740, part of #1508). New AuthHero-only fields, all optional and ignored by Auth0-shaped clients: `colors_dark` (partial of `colors`), `widget.logo_url_dark`, `page_background.background_color_dark`, `page_background.background_image_url_dark`, and `branding.favicon_url_dark`. Existing payloads keep validating. The kysely adapter gets a migration (nullable columns on `themes`, `favicon_url_dark` on `branding`); drizzle ships `0022_theme_dark.sql`; DynamoDB stores `colors_dark` as JSON.

  The universal login page now resolves dark values as: explicit dark field, then the derived dark palette, then the light value. The page background, logo and form-control `color-scheme` are chosen by server-rendered CSS (no flash); black provider icons (Apple, GitHub) are inverted in dark. The derived dark palette now keeps the tenant's brand link colour (lightened to stay readable) instead of falling back to a stock blue. When a theme sets `widget.logo_url`, the page's logo chip uses it ahead of `branding.logo_url`, as the widget already did.

- 3c1aae0: Trim leading and trailing whitespace from provider-issued credentials (connection, client, resource-server and migration-source secrets, Twilio tokens, email-provider keys and log-stream sink keys) when they are written through the management API, and when connection secrets are used for upstream token calls. User-chosen values such as SMTP passwords and action secrets are stored as sent. The admin secret inputs now warn when a value starts or ends with whitespace.
- 96d3b79: Separate terms and privacy links on the universal login page (#1735, part of #1508). A client's `client_metadata.tos_uri` and `policy_uri` (the DCR names) are now rendered as individual "Terms" and "Privacy Policy" links in the page chip and the phone footer. New optional `branding.terms_url` and `branding.privacy_url` act as tenant-wide defaults for clients that set neither. The existing `client_metadata.termsAndConditionsUrl` keeps working as the terms fallback, so existing tenants render exactly as before. The kysely adapter gets a migration (two nullable `branding` columns), drizzle ships `0025_branding_legal_links.sql`, DynamoDB stores the two strings. The admin gets "Terms of service URL" / "Privacy policy URL" fields on the client Details tab and a "Legal links" section on the Branding tab.

  Legal links accept only http(s) URLs and paths, so a `data:` or other unusable value falls through to the next source, and they are HTML-escaped once (a query string such as `?a=1&b=2` used to be double-escaped in the old terms link).

## 4.32.0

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

- 07ed74e: `AuthParams.connection` also carries the database connection the `/authorize` `connection` parameter names, so universal login uses it for password login, signup and reset. It is stored in the login session's `authParams` JSON, so no migration is needed.

## 4.31.0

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

- a580312: A login ticket from `/co/authenticate` is now bound to the connection that verified the credentials. `/co/authenticate` records the connection as `authParams.connection` on the ticket's login session, and redeeming a ticket at `/authorize` is rejected with `403 Invalid realm` when the `realm` is any other connection, including `realm=email`, or when the ticket's login session records no connection. Login tickets minted by `/co/authenticate` before this change are no longer redeemable; the user logs in again.

## 4.30.0

### Minor Changes

- b0cb2c3: Branding file uploads (#1738). New optional `StorageAdapter` (`data.storage`) with an R2 implementation in `@authhero/cloudflare-adapter` (`storage: { bucket, publicBaseUrl? }`). `POST /api/v2/branding/uploads/{kind}` validates type, size and content (SVG is checked and served with a restrictive CSP), stores objects under `tenants/{tenant_id}/branding/{kind}/`, and returns a URL. Files are served publicly with cache headers and CORS at `/assets/...`; `publicBaseUrl` only changes the URL returned by the upload API (the `/assets` route stays mounted, and SVGs always use it for its CSP). The admin branding page gets upload buttons for logo, favicon, powered-by logo, font and background image.
- a6e447d: Self-Service SSO (#1763), account-linking guard. Connections get an internal `self_service` field (a new nullable `self_service` column; run the drizzle and kysely migrations) recording that a connection is set up through Self-Service SSO and which email domains are verified for it. It is not part of the Auth0 connection object: the Management API neither accepts nor returns it, and tenant export, import and config sync do not copy it.

  For a self-service connection, an email is only trusted inside its verified domains. Outside verified domains, new users are stored with `email_verified: false`. The guard also clears a previously stored `true` outside verified domains in every root-attribute sync mode. Built-in linking, the `account-linking` template hook and code hooks' `link_candidates` exclude users whose email domain is unverified for their self-service connection. This keeps an identity provider configured by an outside admin from taking over existing accounts or capturing accounts created later with the same email. Ordinary connections are unchanged.

  The Management API rejects name changes for self-service connections so existing identities retain their domain trust checks. Display names remain editable.

### Patch Changes

- 9c185ad: Outgoing email is sent from the template's own `from` if it has one, then the email provider's `default_from_address`. When neither is set it now uses the tenant's `sender_email` and `sender_name`, then the new optional `DEFAULT_SENDER_EMAIL` binding, and last `login@` followed by the hostname of `ISSUER` instead of the whole URL, which gave an invalid address such as `login@https://localhost:3000/`. A sender name with punctuation is sent as a quoted display name. Settings > General in the admin edits `sender_email` and `sender_name` and shows the tenant's `audience` read-only. `sender_email` can now be cleared with `null` in a tenant update; the Kysely and Drizzle adapters store it as unset.

## 4.29.0

### Minor Changes

- 87f2e7a: Users can now tick "Remember this device for N days" on the TOTP and SMS challenge screens, and later logins from that browser skip the MFA challenge for that period (#1670). The option appears only when everything that requires MFA for the login allows it: the tenant policy through the new `tenant.mfa.allow_remember_browser` setting (off by default, so nothing changes until a tenant turns it on), and a post-login action through `api.multifactor.enable(provider, { allowRememberBrowser: true })`. `tenant.mfa.remember_browser_lifetime_in_days` sets the period (1–365, default 30); lowering it also shortens devices remembered earlier.

  The browser holds a random token in an `HttpOnly` `{tenant_id}-mfa-remember-browser` cookie; only its SHA-256 is stored, as a new `mfa_remember_browser` code type (no migration). A remembered browser satisfies MFA but is not MFA: no `amr` claim is issued for those logins and the browser session is not marked as MFA-complete. It never skips enrollment, and silent authentication accepts it when the tenant allows remembering. `POST /api/v2/users/{id}/multifactor/actions/invalidate-remember-browser` (Auth0) makes every browser remembered for a user complete MFA again. The admin MFA page has the two new settings.

- 1bdd870: Enforce resource-server identifier and organization name uniqueness per tenant at the storage layer (#1589).
  - `@authhero/drizzle`: migration `0020_resource_server_org_unique` adds unique indexes on `resource_servers (tenant_id, identifier)` and `organizations (tenant_id, name)`, matching the kysely schema. The migration fails if a tenant already has duplicates; resolve them before deploying. Resource-server create/update and organization update now throw a 409 on a unique violation.
  - `@authhero/kysely-adapter`: resource-server create/update and organization update throw a 409 on a unique violation instead of a raw driver error.
  - `@authhero/adapter-interfaces`: new `isUniqueViolation(err)` that recognizes unique/primary-key violations from SQLite, D1, MySQL, PlanetScale and Postgres drivers, including drizzle-wrapped errors.
  - `authhero`: `PATCH /api/v2/organizations/:id` returns 409 `organization_conflict` when the new name belongs to another organization, and `PATCH /api/v2/resource-servers/:id` returns 409 `resource_server_conflict` when the new identifier is taken. The duplicate checks on create and update, and resource-server lookup by identifier, now compare exactly across all pages instead of the first page of a substring search. Unique violations from a concurrent write map to the same 409 bodies.

## 4.28.0

### Minor Changes

- 087b9ba: Add session transfer tokens (Auth0's Native to Web SSO), so a signed-in user can be carried from one application to another in the same tenant, including between sites on different top-level domains.

  An application whose client has `session_transfer.can_create_session_transfer_token` exchanges its refresh token at `POST /oauth/token` with `audience=urn:{domain}:session_transfer` and gets a single-use, 60-second token back in Auth0's response shape (`issued_token_type: urn:auth0:params:oauth:token-type:session_transfer_token`, `token_type: N_A`). The receiving application sends it to `/authorize` as the `session_transfer_token` query parameter or the `auth0_session_transfer_token` cookie, whichever its `session_transfer.allowed_authentication_methods` allows, and the user is logged in without a prompt. A token that is reused, expired, presented from another IP address (`enforce_device_binding`, default `ip`), meant for another organization, or whose parent refresh token is gone falls through to the normal login page and writes a `w` log; it is never an error page. A browser session that belongs to a different user is revoked, and the user is asked to log in.

  `session_transfer` on clients is now typed and validated, and the Management API fills in Auth0's defaults when it is written. Beyond Auth0: any application type may create tokens, a token works on every domain of the tenant, `allow_onward_transfer` lets a transferred login pass the session on again, and `trust_forwarded_ip` lets an authenticated confidential client bind the token to the end user's address from the `auth0-forwarded-for` header. Sessions and refresh tokens created from a transfer record where they came from: revoking the parent refresh token ends them unless the sender turned `enforce_cascade_revocation` off, the receiver gets a refresh token only with `allow_refresh_token`, and that refresh token ends with its session while `enforce_online_refresh_tokens` is on. Post-login hooks receive `event.session_transfer_token` and `event.session.session_transfer`.

  Admin UI: applications that users log in through get a **Session Transfer** tab with the sending and receiving settings. It warns when tokens are accepted in the URL with no device check.

  Adapters: `sessions` and `refresh_tokens` gain a nullable `session_transfer` column (kysely and drizzle migrations included), and `refreshTokens` gains a required `isFamilyActive(tenant_id, family_id)` method, which custom adapters must implement.

### Patch Changes

- 488ee5a: Fix CIMD logins resuming in the wrong tenant when several tenants have a stub client for the same client_id URL (#1731). The state-keyed routes (`/callback`, `/authorize/resume` and the universal login screens) now take the tenant from the login session row when the request resolved no tenant, instead of from a lookup by client_id alone. A login session of another tenant than the request resolved is treated as missing on these routes, so one tenant's login screens are never served on another tenant's domain (kysely loads login sessions by id alone). `LoginSession` exposes an optional `tenant_id`, which the kysely, drizzle and AWS adapters set on read. `clients.getByClientId` returns null for a URL client_id that has rows in more than one tenant (kysely, drizzle; the AWS adapter, whose legacy client_id pointer can't detect that, returns null for every URL client_id), so `getEnrichedClient` no longer picks one of them: it uses the stub only when exactly one tenant has it, and otherwise throws the existing 400 "tenant_id is required to resolve a CIMD client". Host-scoped routes that take the client_id from the request (`/co/authenticate`, `/passwordless/*`, `/dbconnections/*`, `/v2/logout`, `/oidc/logout`, `/account`, SMS sending, u2 invitations and password-change tickets) pass the request's tenant for CIMD client_ids.

## 4.27.0

### Minor Changes

- fb6746b: Add the `pre-account-action` trigger (AuthHero extension, issue #1700). It runs when a user starts a self-service account operation (change email, update profile, password reset, MFA or passkey enrollment and removal, unlinking an identity, deleting the account) and lets an Action send the user elsewhere with `api.redirect.sendUserTo(url)` or stop the operation with `api.access.deny(reason)`. Use it for users whose identity is owned by another system, for example users who sign in through custom token exchange. Configure it with code Actions bound to the trigger or the `onExecutePreAccountAction` config hook.

## 4.26.0

### Minor Changes

- 08f89af: Post-login actions can require MFA per login with `api.multifactor.enable(provider, { allowRememberBrowser })`, both from code actions and from the `onExecutePostLogin` config hook. The user is challenged after all actions have run and before tokens are issued, with any factor the tenant has enabled. Actions still run only once per login. `"none"` never turns off MFA required by the tenant policy or by another action, and `allowRememberBrowser` is recorded but not acted on yet.

  `tenant.mfa.policy` now also accepts Auth0's `all-applications` (enforced like `always`) and `confidence-score`. Adaptive MFA is not supported, so `confidence-score` is enforced like `always`. `PUT /api/v2/guardian/policies` stores `["confidence-score"]` as-is and still stores `["all-applications"]` as `always`. It now rejects unknown policy values with `400`; before, they silently set the policy to `never`. The admin MFA page lists the new values. `customize_mfa_in_postlogin_action` is documented as stored but without effect.

- e38186d: Store MFA completion on the browser session. Sessions get an optional `authentication.methods[]` field (Auth0's shape): each successful MFA challenge appends `{ name: "mfa", type, timestamp }`. SSO to another client on a session that completed MFA no longer asks for MFA again, and silent authentication (`prompt=none`) returns `interaction_required` when the tenant requires MFA but the session never completed it, for example a session from before MFA was enabled. Adds a nullable `sessions.authentication` column (kysely migration `2026-11-05T12:00:00_session_authentication`, drizzle `0017_session_authentication`).
- 254f94f: Reject reuse of a TOTP code within its validity window (RFC 6238 §5.2, #1666). `verifyTOTP` now returns the matched time step instead of a boolean, and the last accepted step is stored on the `totp` authentication method as `totp_last_step`. The MFA login challenge, the login enrollment confirmation and the account-security enrollment all reject a code whose step is not greater than the stored one, so a code that succeeded once fails on a second submit.

  Adapters must implement the new `authenticationMethods.consumeTotpStep(tenant_id, method_id, step)`, which records the step in a single conditional update (like `codes.consume`) and returns false on a replay. The kysely, drizzle and aws adapters implement it. Kysely and drizzle add a nullable `totp_last_step` column to `authentication_methods`. Run the migrations before deploying.

## 4.25.1

### Patch Changes

- 278a5ea: Fix `PATCH /api/v2/tenants/settings` resetting `deployment_type` to `shared` and `provisioning_state` to `ready` whenever the body omitted them, and the same for the defaults nested in `mfa`: a body that patched one factor also switched the MFA policy and every other factor off. The PATCH body now applies only the keys present (new `tenantPatchSchema`); create defaults are unchanged.

## 4.25.0

### Minor Changes

- f4c7e55: Add prompt-based Action generation through an optional generator adapter, a Cloudflare AI Gateway implementation with GLM, DeepSeek and Qwen choices, and draft previews in the Actions editor. Add static verification before saving, with server-side enforcement for writes and deployments when generation is configured.

  Pass generated TypeScript declarations for each trigger's sandbox API to generator adapters, including method arguments, return types, and token-exchange user attributes and options.

## 4.24.0

### Minor Changes

- 1485753: Add a `detach` tenant operation: a synced tenant leaves its parent. The copies a sync delivered become the tenant's own rows (or are removed with `clean`), platform rows stay as copies, and the tenant gets the new `config_sync` mode `detached`, no parent and no sync state, so it neither inherits nor is synced again. The tenant Operations page gets _Preview detach_ and _Detach_. `tenants.update` in the kysely and drizzle adapters now clears `parent_tenant_id`, `config_sync_hash` and `config_synced_at` when given an explicit `null`. The tenant has to be `synced` (a tenant that inherits on read would lose what it inherits), email provider, branding and prompt settings are not touched, and a platform email provider stays hidden after a detach. The operation works on tenants in the control plane's database; a transport for tenants with their own database is a follow-up.
- 820d44f: Support OAuth 2.0 Device Authorization Grant (RFC 8628) with u2 code entry, normal login and MFA, explicit approval or denial, and single-use token exchange. Add hashed device-code storage, atomic polling backoff, activation attempt limits, SQL migrations and DynamoDB TTL support, discovery metadata, and the Device Code grant option in the admin UI.

  Optionally return an SVG QR-code image for the complete verification URL, and add independent QR decoding plus browser-level RFC 8628 checks to the conformance runner.

- cf6d9bf: Hide the inheritance controls on tenants that have nothing below them. The tenant settings (`GET`/`PATCH /api/v2/tenants/settings`) carry a computed `has_children` (and, from the multi-tenancy router, `is_control_plane`). The admin hides the _Publishing_ card on a tenant without child tenants, the _Rollouts_ button when the control plane has none, the _Source_ column of connections, hooks and resource servers on a tenant that has no children, no parent and is not synced, and the _Parent_ and _Config sync_ columns of the tenants list while the control plane is the only tenant. It keeps showing them while the answer is loading or when the server does not send it. The count of child tenants quotes the tenant id in its query, and the AWS adapter now filters a `parent_tenant_id:<id>` query by the parent instead of treating it as free text.
- 02d3f45: Support stored Actions for pre/post user update and deletion, including trigger bindings and admin starter code. Pre Actions can deny writes and fail closed on execution errors. Post Actions use the transactional outbox with idempotency keys and sanitized previous-user/update snapshots, or best-effort delivery without an outbox. Preserve accounts and sessions when SCIM or self-service deletion is denied, and support existing control-plane publishing for lifecycle Actions and bindings.

  Protect enforced synced policies from removal through trigger binding replacement, enforce a five-second host deadline for Action execution, and keep deletion cleanup retryable by approving policies before cleanup and committing deletion afterward.

- 5e85ab2: Allow Actions to bind to Validate Registration Username. Run enabled Actions synchronously with the email, connection, client, tenant, request, and secrets; block signup on denial or execution failure and record the execution.

  Combine Hooks and Triggers into one Triggers page for Action, webhook, form, template, and page bindings. Keep the Actions library separate for code, use readable trigger and resource names, and provide one add/edit workflow with compatible binding types. Preserve old hook links and inherited binding protections.

  Search form names in the binding selector and keep priority moves adjacent when bindings share a priority, restoring applied updates if a later save fails. Load blocking Actions with a trigger filter.

- 3bcd1d4: Add the `tenantMemberRequests` adapter: team-change requests that a shard registers in its own database and the control plane writes the outcome back to (issue #1550). Adds the `tenant_member_requests` table to the drizzle core migrations (`0016`) and a kysely migration, a DynamoDB implementation, and the `tenant-members-request` tenant operation kind. The shard database migration has to be applied before code that writes requests is deployed.

### Patch Changes

- 1a9d2a9: Team changes can be registered as requests (issue #1550). With `tenantMembers.requests` set, the write routes of `/api/v2/tenant-members` store the change as a request on the shard and answer `202`, `GET /api/v2/tenant-members/requests` lists them, and `createControlPlaneRequestNotifier` tells the control plane that one is waiting. The control-plane `tenant-members` resource gets `POST /requests/notify` (`requests.onNotify`), and `executeTenantMemberRequest` carries a request out against the tenant's team after checking the tenant and that the requester is still an administrator. Without the option the routes behave as before. Adds the `add_members` request kind.

## 4.23.0

### Minor Changes

- 4ead040: Add a per-tenant `config_sync` mode (`inherit-on-read`, the default, or `synced`). In `synced` mode the runtime fallback adapters, system resource server scopes, client URL merging, inherited actions and control-plane service tokens read only the tenant's own database. The mode is looked up through one shared resolver with a 30 second per-isolate cache, exposed as `multiTenancyConfig.resolveControlPlane` even when the host passes none. Only a control-plane credential can change it (`403` for a tenant's own admin, unchanged values are accepted so the admin UI can round-trip the record); it can be set in the admin UI under Settings → Advanced. Shadow mode skips synced tenants. New nullable `tenants.config_sync` column (kysely migration, drizzle `0014`).
- df0cb5b: Add the resolved config block for tenant config sync. `buildResolvedConfigBlock` merges a tenant's parent chain (actions, code hooks with their hook code, connections, resource servers and more) and `applyResolvedConfigBlock` materialises it under the tenant's own id with deterministic row ids, a content hash stored in the new `tenants.config_sync_hash` / `config_synced_at` columns (an up-to-date push is a no-op), a dry run, explicit opt-in deletes and a key-ring check that refuses to write when the tenant cannot decrypt a key id in the payload. The drizzle adapter now honours `importMetadata.id` for actions and hook code. `config_sync_*` is ignored on tenant PATCH.
- bc2fc83: Add staged fleet rollouts of synced config. A `config-sync` rollout syncs every synced tenant below a root as one `sync-defaults` operation per tenant, in waves (a canary, then cumulative percentages), ordered by depth so parents go before children, with a failure-rate health gate that pauses the rollout, resume, and per-wave progress. New management routes `POST/GET /rollouts`, `GET /rollouts/{id}`, `POST /rollouts/{id}/pause|resume` (scopes `read:rollouts`, `create:rollouts`, `update:rollouts`) and a `rollout_id` filter on a tenant's operations. Triggers: management-API writes to actions, hooks, hook code, connections and resource servers record a coalesced rollout request (new `actions`, `hooks` and `hookCode` entity hooks; the entity hook wrapper now passes extra create arguments through), `reconcileConfigDrift` compares each synced tenant's applied hash with its chain's current hash, writes `cfgdrift` logs and starts a rollout for what drifted, and `advanceRollouts` moves open rollouts along from a scheduled handler. `initMultiTenant` returns the `rollouts` deps and accepts a `rolloutExecutor`. The `rollouts` table gains `config` and `paused_reason` (kysely migration, drizzle control-plane `0002`).
- 938f6eb: Add the `sync-defaults` tenant operation. `POST /tenants/{id}/operations` with `{ "kind": "sync-defaults", "input": { "dry_run": true } }` syncs a tenant's resolved parent-chain config into its database as a tracked operation with step events and history, returns the diff of a dry run in the operation's `result`, and leaves a queryable `failed` row (returned with `201`) when a row or the transport fails. `initMultiTenant` wires an inline executor that syncs tenants sharing the control plane's database in-process; `syncDefaults` takes a transport for tenants with their own database. On Cloudflare, `runSyncDefaultsOperation` runs it as a Workflows instance (the executor now accepts `sync-defaults`), `createDispatchSyncConfig` pushes the resolved block to the new tenant route `/internal/sync-config` (true dry run, key-ring check, no seeds or signing keys), and the reconciler resolves a completed sync correctly. Operation `input` can now be set at creation, the recorder can store a `result`, and an executor binding can list the `kinds` it runs (others answer `501`). The admin UI gets "Preview sync" and "Sync config" actions with the diff shown per operation.

## 4.22.0

### Minor Changes

- f69bc42: Add the parent-chain resolver for tenant config inheritance and a shadow mode. `resolveTenantChain` and `mergeConfig` merge a tenant's ancestors (nearest wins, hooks and actions add up, secrets layered, `override` respected). With `inheritanceShadow` enabled on `initMultiTenant` or `createRuntimeFallbackAdapter`, reads start a background comparison against read-time inheritance and log differences as log type `cfgdiff`, queryable per tenant. The result is never used to serve requests.
- 649cf6a: Add the schema for tenant config inheritance: `tenants.parent_tenant_id` and the publishing fields `scope` (local/shared/platform), `override` (none/secrets/fields) and `enforce` on connections, actions, hooks, resource servers, branding, prompt settings and email providers. All columns are nullable and unset reads as today's behaviour; existing `is_system` rows and hooks flagged `metadata.inheritable` are backfilled to `scope: shared`. Nothing reads the fields yet. `parent_tenant_id` is validated for existence, cycles and a maximum depth of 2 when a tenant is created or updated through the multi-tenancy tenants routes.
- a9316c6: Management API (`sapi`) logs now record who made the change in `details.request.auth`, matching Auth0: the calling user (`user_id`, `name`, `email`) for user tokens, and `strategy` plus `credentials` (`jti`, `scopes`) for every bearer-token call. `user_id` still names the affected user. Client-credentials tokens without `azp` now fill the log's `client_id` from the token subject. The caller's token scopes are no longer copied into the top-level `scope`, and log streams now use the same `user_id` as the logs table (the target user for user-scoped operations, not the caller).

## 4.21.0

### Minor Changes

- 87a4bc7: Add checkpoint pagination (`from`/`take` with an opaque `next` cursor) to `GET /users/{id}/connected-clients` and `GET /failed-events`. `outbox.listFailed` returns `next` in checkpoint mode (most recently dead-lettered first, event id tiebreaker). Part of #1543.
- abb0d13: Add checkpoint pagination (`from`/`take` with an opaque `next` cursor) to `GET /organizations/{id}/invitations`, `/enabled_connections` and `/members/{user_id}/roles`. Organization connections get an optional `listCheckpoint` adapter method and `invites.list` returns `next` in checkpoint mode with the organization filter applied in the query. A malformed `from` cursor on `GET /users/{id}/permissions` now returns 400 instead of 500. Part of #1543.
- ac55cbf: Remove `loginSessionBump` from the refresh grant and from `refreshTokens.update`. Nothing resolves through the login session any more, so an exchange no longer extends its `expires_at`. The `login_id` revoke cascade is kept for legacy rows until they have aged out.
- 4c889c4: Add checkpoint pagination (`from`/`take` with an opaque `next` cursor) to `GET /users/{id}/sessions`, `/logs`, `/organizations`, `/permissions` and `/roles`. User permissions and roles get optional `listCheckpoint` adapter methods, `sessions.list` and `userOrganizations.listUserOrganizations` return `next` in checkpoint mode, and the kysely user-permissions list now joins resource servers on `identifier`. Part of #1098.

### Patch Changes

- f7c1e95: Log the SAML IdP flow: the `/samlp/:client_id` entry, assertion issuance (client, NameID and its source, audience, destination, signing `kid`, `inResponseTo`) and every failure path in `samlCallback`. Log entries can now carry `details.login_session_id` so a single login flow can be traced. `logMessage` now defaults `login_session_id` to the request's login session, so `/authorize`, `/u/*` and the post-login `SUCCESS_LOGIN` entries carry it too.

## 4.20.0

### Minor Changes

- 29e1618: Align pre-registration metadata setters with Auth0: `api.user.setUserMetadata()` now merges into `user_metadata` instead of writing to the root of the user, and the new `api.user.setAppMetadata()` merges into `app_metadata`. Hooks that relied on `setUserMetadata` setting root attributes (e.g. `given_name`) must set those through the user payload instead.
- 6f3c9c7: Add tenant-scoped prompt partial storage across the adapter interface, Drizzle, Kysely, and AWS, including tenant export/import support.
- dec362c: Render Auth0-compatible prompt partials inside the signup form, including native validation, submitted `ulp-*` fields, and value preservation after server-side errors.

## 4.19.0

### Minor Changes

- e988384: Add checkpoint pagination (`from`/`take` with an opaque `next` cursor) to `GET /api/v2/roles/{id}/permissions`, backed by a new optional `rolePermissions.listCheckpoint` adapter method. `page`/`per_page`/`include_totals` responses are unchanged. The DynamoDB connections list now returns its `next` cursor, so checkpoint walks over connections no longer stop after the first page.

## 4.18.0

### Minor Changes

- 654154c: Operators can now permanently discard dead-lettered outbox events that will never succeed, either one at a time with `DELETE /api/v2/failed-events/{id}` or up to 100 at once with `POST /api/v2/failed-events/bulk-discard`. Both require the `update:logs` scope, are scoped to the caller's tenant, and only ever delete dead-lettered events. They rely on a new optional `discard(id, tenantId)` method on `OutboxAdapter`, implemented by the kysely and drizzle adapters; adapters without it answer 501.

## 4.17.0

### Minor Changes

- 1d80d07: `Successful Login` audit events now carry the original `/authorize` URL as `request.authorization_url`, and log streams deliver it in `details.request.authorization_url` so consumers can parse it (for example for `utm_*` attribution). It is not stored in the logs table. With the outbox enabled, `details.request.redirect_uri` and `details.execution_id` were previously dropped. They now survive the relay into the logs table and log streams. `AuditEvent` gains an optional `execution_id` and `request.authorization_url`.

## 4.16.0

### Minor Changes

- 90cb85c: Add an optional `signingCertificateAuthority` to `init()`. When it's set, new and renewed `jwt_signing` certificates are issued from your intermediate CA instead of being self-signed. Each certificate carries a SAN URI naming its owner: `urn:authhero:tenant:<id>` for tenant keys and `urn:authhero:control-plane` for shared keys. The JWKS publishes `x5c` and `x5t#S256` for these keys, so a resource server can pin one root instead of keeping an issuer registry. `createLocalCertificateIssuer` provides an in-process issuer, and `ensureSigningKey` accepts a `certificateAuthority` option. The JWKS schema now allows `x5t#S256`. Without the option, nothing changes.
- f94c944: Collapse u2 social login buttons into a row on short viewports (max-height 900px), matching the classic login page: two buttons show the icon and bare provider name (new `short_name` in `provider_details`, exposed as the `button-social-text-short` part), three or more go icon-only.

## 4.15.0

### Minor Changes

- 83c941a: Add Auth0-compatible Custom Token Exchange. A client can now exchange a token signed by a trusted backend at `/oauth/token` (RFC 8693, with a customer-defined `subject_token_type`) for AuthHero tokens for one of your users.
  - New `/api/v2/token-exchange-profiles` management API and `tokenExchangeProfiles` adapter (kysely and drizzle, with migrations). A profile either runs an action on the new `custom-token-exchange` trigger (`api.authentication.setUserById` / `setUserByConnection`, `api.access.deny` / `rejectInvalidSubjectToken`), or verifies a JWT declaratively against a JWKS with no code (AuthHero extension).
  - New client field `token_exchange.allow_any_profile_of_type` opts a client in.
  - Admin UI: Custom Token Exchange profiles page, application toggle, and the new action trigger.

### Patch Changes

- 9fefea9: Let users switch between password and email code on the u2 login challenge screens, like the classic login. In the identifier-first flow, the enter-password screen now shows an "or" divider with a "Log in with a code" button that emails a code, and the email-otp-challenge screen offers "Log in with password" when the user has a password. `NEXT_BUTTON` gains optional `variant: "secondary"` and `skip_validation` config, and the widget renders dividers inline on screens without social buttons.

## 4.14.0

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

## 4.13.0

### Minor Changes

- b44cd0a: Add Auth0-compatible bulk user import (`POST /api/v2/jobs/users-imports`, `GET /api/v2/jobs/{id}`, `GET /api/v2/jobs/{id}/errors`) with bcrypt password-hash support.

  Users are staged as individual `tenant_operation_rows` checkpoints and processed in chunks that commit before advancing, so an import survives a driver dying mid-run: `resumeUsersImports()` picks up any unfinished job and resumes it from the last committed chunk. Wire it to a scheduled handler alongside `runRetention()`, which now also deletes finished jobs after 24 hours.

  bcrypt is the only importable algorithm, since it is the only one AuthHero can verify. Other Auth0 algorithms fail per row with `UNSUPPORTED_HASH_ALGORITHM` rather than rejecting the file, so a mixed export still imports its bcrypt majority.

  New `init()` options `usersImportMaxBytes` (default 500 KB) and `usersImportMaxConcurrentJobs` (default 2) match Auth0's limits out of the box and can be raised for a large migration. `runRetention()` accepts `usersImportRetentionHours` (default 24).

  `tenantOperations.engine` is widened from a closed enum to an open string, so a deployment can record its own driver instead of being limited to the two AuthHero ships. `tenant_operations` also gains `input`, `result`, and lease columns (`claimed_by`, `claim_expires_at`), plus `claim`/`release`/`listResumable` on the adapter.

## 4.12.0

### Minor Changes

- 86e991b: Add `actionResponseSchema` (and `actionSecretNameSchema`) to `@authhero/adapter-interfaces`: the action shape safe to return over HTTP, with secrets narrowed to `{ name }`. The management-API action and action-trigger-binding routes now declare their responses with it, so a secret `value` can no longer reach a response body — previously the handlers redacted at runtime but the OpenAPI schema still advertised and permitted `value`. `actionSchema` keeps `value`, since it describes the stored shape the code-hook executor reads at execution time.
- bb9da90: Make RFC 7523 client assertions single use and bound their lifetime.

  `private_key_jwt` and `client_secret_jwt` assertions were verified but never spent: `jti` was parsed and discarded, and `exp` had no upper bound, so a captured assertion authenticated the client for its full — unbounded — lifetime.
  - An assertion is now rejected when `exp - iat` exceeds a maximum (default 300s), and its absolute `exp` is capped at `now + max` so omitting `iat` cannot sidestep the bound. Configurable via `CLIENT_ASSERTION_MAX_LIFETIME_SECONDS`, alongside the new `CLIENT_ASSERTION_LEEWAY_SECONDS`.
  - The `jti` is spent at `POST /oauth/token` after signature verification and before the client counts as authenticated; presenting it again returns `invalid_client`. The marker is keyed on a digest of `client_assertion:<client_id>:<jti>`, so two clients may use the same `jti` value while one client cannot reuse its own.

  Markers are stored through the existing codes adapter as a new `client_assertion_jti` code type, so they are tenant-scoped, atomic on the `(code_id, code_type)` primary key, and swept by the existing `cleanupCodes` retention job. `login_id` on `codeInsertSchema` is now optional — a client assertion has no login session, and the column was already nullable in every adapter.

  Clients that mint assertions with a long `exp` must shorten it, and clients that reuse a fixed `jti` must generate a new one per request.

- 90b21e4: Fix an infinite redirect loop on `/authorize/resume` when a vanity/custom
  domain is fronted by `@authhero/proxy` with `rewrite_location` composed into
  the route chain for control-plane upstreams.

  The control plane deliberately 302s `/authorize/resume` to the host that
  served the original `/authorize` request so the session cookie lands on the
  right domain. `rewrite_location` saw that Location's origin match the route's
  upstream origin and rewrote it back onto the vanity host, where the host
  check failed again — the browser bounced on `/authorize/resume` forever.

  Those deliberate cross-host redirects (in `finalizeAuthenticatedSession` and
  `resumeLoginSession`) are now stamped with an
  `x-authhero-preserve-location: 1` response header, and `rewrite_location`
  leaves a marked Location untouched, stripping the marker before the response
  reaches the browser. Same-host/relative redirects are unmarked and rewrite
  exactly as before. The header name is exported from
  `@authhero/adapter-interfaces` as `PRESERVE_LOCATION_HEADER`.

- b775994: Add a typed `FeatureNotSupportedError` (plus an `isFeatureNotSupportedError` guard) to `@authhero/adapter-interfaces` and throw it from the AWS DynamoDB actions, action-versions and action-executions stubs, so callers can map an unimplemented feature to a 501 instead of a generic 500. The three action adapter factories are now re-exported from `@authhero/aws-adapter`'s package root alongside the other adapters. Internally, the `ensure-username` and `account-linking` template hooks now share a single `runTemplateHook` helper rather than duplicating the event stub and re-fetch.

## 4.11.0

### Minor Changes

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

## 4.10.0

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

## 4.9.0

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

- c039bb9: Fix account linking with Auth0's `{ provider, user_id }` body, and the bare-id
  shape of `identities[].user_id`

  `POST /api/v2/users/{id}/identities` accepts either `link_with` or
  `{ provider, user_id }`. In the second form Auth0 takes the secondary's id
  **without** its provider prefix — "for the identifier
  `google-oauth2|108091299999329986433`, `provider` is `google-oauth2` and
  `user_id` is `108091299999329986433`" — but the handler looked up `body.user_id`
  verbatim, found no user and returned a 400, _"Linking an inexistent identity is
  not allowed."_ This is the shape the Auth0 SDK (and therefore the admin UI's
  "Link user" button) sends, so linking was broken there for every account. The
  full `provider|id` is now rebuilt before the lookup; an id that already carries
  its `provider|` prefix still resolves.

  `parseUserId` and `userIdParse` split on the _first_ pipe rather than every
  pipe. Enterprise identifiers embed pipes of their own — `samlp|okta|jane` is
  provider `samlp` plus bare id `okta|jane` — so `identities[]` reported
  `okta`, an id belonging to no user and impossible to unlink. Management-api user
  creation with a provider-prefixed `user_id` was truncating the same way, storing
  a different id than the caller asked for; it now strips only a leading
  `provider|`.

  The drizzle adapter reported the _full_ `provider|id` in `identities[].user_id`,
  where Auth0 and the kysely adapter report the bare id. Besides the response
  divergence, `unlink` takes the bare id and re-prefixes it, so the value drizzle
  handed out round-tripped to `provider|provider|id` and unlinked nothing while
  still returning 200 — the admin UI's "Unlink" button silently did nothing on
  drizzle. It now reports the bare id.

## 4.8.1

### Patch Changes

- 285af35: Validate usernames like Auth0 does, and stop emoji display names from 500ing

  Creating a user with `username: "1Muse 😈"` returned a 500 and — worse — the
  write had already committed, so the row was persisted and then threw again on
  every subsequent read. `getAvatarInitials` built initials by indexing UTF-16
  code units, so an astral character was split into a lone surrogate and the
  `encodeURIComponent` call that builds the default `picture` URL threw
  `URIError: URI malformed`. Initials are now taken by code point, and unpaired
  surrogates are stripped defensively, so avatar generation cannot throw on
  stored data. This is what made existing rows unreadable through the management
  API, `/userinfo`, and ID Token issuance; those rows are now readable again
  without a migration.

  The crash was reachable through `name`, `nickname` and `given_name` — free-form
  profile fields where Auth0 permits emoji — so it is fixed independently of the
  username rules below.

  `POST` and `PATCH /api/v2/users` now apply Auth0's database-connection username
  rules and reject with a 400 instead of storing the value verbatim: alphanumerics
  plus `_ + - . ! # $ ' ^ \` ~`, within the connection's configured length bounds
(defaulting to Auth0's 1–15), and lowercased on write so `MyUser`and`myuser`
  are the same account. Validation applies only to database identities — a social
  or enterprise identity's username is IdP data and passes through untouched — and
  only at the API boundary, so bulk tenant import still accepts legacy usernames,
  matching Auth0's own carve-out for imported users.

  One deliberate divergence from Auth0: `@` stays rejected. Auth0 allows it, but
  `getConnectionFromIdentifier` and `getUserByProvider` use the presence of an `@`
  to tell an email identifier from a username, so permitting it would misroute
  logins.

  Universal-login signup still accepts a non-conforming username; that surface
  needs translated error copy across all eight locales and is left for a follow-up.

## 4.8.0

### Minor Changes

- 6d82d84: Add weekly refresh-token cohort retention analytics with optional client filtering

  New `GET /api/v2/analytics/refresh-token-retention` management endpoint (weeks 1-26, repeatable `client_id` filter), backed by an optional `refreshTokenRetention` method on the analytics adapter. Rotating refresh tokens are folded into rotation families before the cohort fold, so each unit represents a device/app that got a refresh token rather than each rotation. Implemented for the drizzle and kysely adapters.

## 4.7.0

### Minor Changes

- 060b2d5: Restrict form hooks to the `post-user-login` trigger, the only trigger that dispatches them.

  `handleFormHook` is called from `postUserLoginHook` and nowhere else, but `formHookAllowedTriggers` accepted six triggers. A form hook on `pre-user-registration`, `post-user-registration`, `validate-registration-username`, `pre-user-deletion` or `post-user-deletion` was accepted by the management API, listed as enabled in the admin UI, and then never ran — indistinguishable from a form that is simply broken. The other triggers can't support a form hook: they run as decorators on `users.create` / `users.update` / `users.remove` (so they also fire for the management API, SCIM and tenant imports) and return a `User` rather than a `Response`, leaving no channel for the redirect a form hook depends on.
  - `formHookAllowedTriggers` is narrowed to `post-user-login`, so `POST /api/v2/hooks` now rejects the rest with a 400 instead of storing a hook that can't run.
  - `PATCH /api/v2/hooks/{id}` re-checks the trigger against the stored row, via the new `allowedTriggersForHook` helper. The body schema is a union of _partial_ variant schemas, so a patch carrying only `trigger_id` matches whichever member has no required field left and the stored hook's type is otherwise invisible to it. Only a _change_ is rejected: a row stored on a now-unsupported trigger can still be edited (and disabled), it just can't be moved further.
  - The admin UI narrows the trigger list per hook type in both the create form and the details tab — form and page hooks to `post-user-login`, code hooks to the four triggers they support. A hook already stored on an unsupported trigger keeps it as a flagged choice so the rest of the record stays editable.

  To collect data from new users, put the form hook on `post-user-login`: it runs on the first login immediately after signup, with the user created and the login session live.

### Patch Changes

- 9c9fefe: Make role permission assignment and removal idempotent so the management API stops returning 500 for no-op changes.
  - `POST /api/v2/roles/{id}/permissions` returned 500 when re-assigning a permission the role already had. PlanetScale reports duplicate keys in the error message rather than as `ER_DUP_ENTRY` on `error.code`, so the kysely adapter rethrew the duplicate and the route surfaced it as "Failed to assign permissions to role".
  - `DELETE /api/v2/roles/{id}/permissions` returned 500 when removing a permission the role did not have: both the kysely and drizzle adapters resolved `false` when no rows matched, and the route treats `false` as an adapter failure. They now resolve `true`, matching the AWS adapter, and the interface documents the contract.
  - The drizzle adapter no longer deletes every permission on a role when `remove` is called with an empty array (`or()` over no predicates collapsed the where clause to tenant + role).

- bed0939: Return masked hints for connection secrets

  Connection responses still omit `client_secret`, `app_secret` and
  `twilio_token`, but now include a sibling `<field>_hint` holding a masked
  preview (e.g. `3a9f••••••••`) so a UI can show that a secret is set — and which
  one — without exposing it. Secrets shorter than 16 characters are masked
  without a prefix, and the mask is a fixed width so it doesn't leak the real
  length. The same applies to the nested upstream migration secret at
  `options.configuration.client_secret`, which was previously returned in full.

  Hints are response-only: they are dropped from POST/PATCH bodies, as are blank
  secret values, so a client that echoes a record back can neither persist a mask
  nor wipe a stored secret with an empty string. A secret consequently can't be
  cleared by sending `""` — set a new value instead.

  Connection secrets are also no longer written to the audit log in plaintext;
  log entity state and request bodies go through the same redaction.

## 4.6.0

### Minor Changes

- 3c960f4: Make page hooks a persistable hook type. The `post-user-login` dispatch for page hooks already existed, but there was no way to store one: the hook schema union had no page variant and neither adapter had the columns, so a page hook could only be injected by monkeypatching `hooks.list` (as the impersonation tests did).
  - `hookInsertSchema` / `hookSchema` gain a page variant with `page_id` (an enum — currently `impersonate` — so a misconfigured hook can't bounce logins to an arbitrary universal-login path) and the optional `permission_required` gate. Page hooks are restricted to the `post-user-login` trigger, the only point they can run.
  - The kysely and drizzle hooks tables gain nullable `page_id` / `permission_required` columns, with additive migrations.
  - The admin UI gains a "Page" hook type in the create form and details tab, listing the available pages and the permission gate, and shows `Page` in the hooks list.

  This lets the impersonation page be configured as an ordinary hook — including as an `inheritable` hook on a control-plane tenant, which surfaces it on every sub-tenant — instead of being hard-coded into a deployment's `onExecutePostLogin` config hook. That matters beyond configurability: a config hook that redirects returns before the tenant's database hooks are ever read, so a hard-coded impersonation redirect silently prevented form hooks from ever running for users holding the permission.

- 73e8fff: Add session cohort retention analytics. New `GET /api/v2/analytics/session-retention` management endpoint returns weekly session cohorts (sessions created per week × share still active N weeks later), computed from the sessions table's `created_at_ts`/`used_at_ts`. Implemented as an optional `sessionRetention` method on the analytics adapter (kysely + drizzle; adapters without it get a 501). The admin analytics page gains Overview/Retention tabs with a cohort retention heatmap.

## 4.5.0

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

- c0d148a: Show the "Last used" badge on the identifier input, not just social buttons (#1138 follow-up).

  Previously the opt-in last-used hint could only badge a social connection button, so a previous email/SMS/password login left nothing on screen even though the cookie recorded it.
  - The `EMAIL` and `TEXT` field configs in the Forms schema gain `last_used` and a server-translated `last_used_label`.
  - The u2 identifier screen badges the identifier input when the cookie names an email, SMS, or database connection; the combined login screen does so for the database connection (passwordless keeps its badge on the "enter a code" button).
  - The widget renders the badge as the same pill used on social buttons, pinned to the input's top-right corner, exposed via new `input-badge` / `input-badge-<component-id>` shadow parts. The input's border is left unchanged (a permanent primary outline would read as focus). The widget demo previews it when the "Last used" toggle is on and social buttons are hidden.

## 4.4.0

### Minor Changes

- 5b31dcc: Add an opt-in "Last used" connection hint to the u2 universal-login identifier and login screens (#1138).
  - New `show_last_used_connection` flag on `promptSettings` (default `false`). When enabled, a successful login writes a per-tenant `httpOnly` cookie holding only the connection name (~1 year, never on failed auth), and the identifier/login screens badge the matching social connection button.
  - `provider_details` in the Forms schema gains `last_used` and a server-translated `last_used_label`.
  - The widget renders the badge via a new `button-social-badge` (and `button-social-badge-<provider>`) shadow part, leaving the documented `button-social-subtitle` `::part()` behaviour untouched.

- b7f67aa: Add SCIM 2.0 inbound-provisioning configuration plumbing (Phase 1 of #1191). Introduces three optional, tenant-scoped entities — `scimConfigurations` (one config per connection), `scimTokens` (hashed long-lived bearer tokens), and `scimExternalIds` (IdP `externalId` → `user_id` lookup) — with drizzle and kysely adapter implementations and migrations. Exposes the Auth0-parity management API under `/api/v2/connections/{id}/scim-configuration` (config CRUD, `default-mapping`, and token mint/list/delete), guarded by the existing `*:scim_config` / `*:scim_token` scopes and mounted only when the SCIM adapters are wired. Raw token secrets are returned once and stored only as SHA-256 hashes. The `/scim/v2` provisioning endpoints themselves land in Phase 2.
- 8af3eab: Add an Auth0-parity `blocked` flag to users. A blocked user cannot authenticate or refresh tokens: the password login path rejects with `USER_BLOCKED`, the refresh_token grant returns `invalid_grant`, and `createAuthTokens` fails closed for every other grant. Blocking a user via the management API (`PATCH /api/v2/users/{id}` with `blocked: true`) also revokes the user's sessions and refresh tokens, mirroring Auth0's session termination on block. The field is stored on both the drizzle and kysely adapters (nullable column, additive migrations). This is the prerequisite for SCIM `active: false` deprovisioning (#1191).

### Patch Changes

- 52811ff: Fix `GET /api/v2/spec` returning 500. The connection schema declared `response_type`/`response_mode` as bare `z.custom()`, which Zod v4 emits as an unserializable `custom` check. `.doc("/spec")` regenerates the whole OpenAPI document on each request, so this single schema broke the entire endpoint. Switched both fields to `z.nativeEnum(...)`, matching how these enums are already declared in `AuthParams`.

## 4.3.0

### Minor Changes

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

- a5cb3a3: Allow account linking from a `post-user-login` code hook (action).

  Tenants that need custom linking policy (link only within a domain, only for
  certain connections, only when an `app_metadata` flag is set, …) can now
  implement it as a user-authored action, alongside the existing built-in
  `account-linking` template hook. Fixes #1184.
  - **Opt-in.** Set `metadata.resolve_link_candidates: true` on a `post-user-login`
    code hook. Only then does AuthHero run the extra same-email lookup and expose
    `event.link_candidates` — an array of the primary accounts the built-in policy
    would consider (oldest flagged `is_oldest`). Existing code hooks see no
    behaviour or latency change and pay no extra query.
  - **New verb.** `api.user.setLinkedTo(primaryUserId)` is now available at
    `post-user-login`. The action reads `event.link_candidates` and links to one
    of them.
  - **Guarded host-side.** The write rejects any `primaryUserId` not present in
    `event.link_candidates` (logging `FAILED_HOOK`) so an action can't be turned
    into an account-takeover primitive; it enforces the verified-email gate
    server-side regardless of what the action asserts; it uses "older account
    wins" direction via `repointPrimary` (no 2-hop chains); and it is idempotent.
    After linking, the resulting primary is re-fetched so downstream token
    building sees it.
  - `userLinkingMode: "off"` still only suppresses the built-in email→primary
    lookup — explicit action/template linking remains available.

  Internals: the per-trigger code-hook API allowlist, previously duplicated across
  both executors, is now a single `TRIGGER_API_SHAPES` source of truth in
  `@authhero/adapter-interfaces` (with a `LinkCandidate` type), and code-hook API
  replay now awaits each call so `setLinkedTo`'s writes complete before the login
  response is built.

### Patch Changes

- f1cbb4c: Record the login target (`redirect_uri`) on authentication logs. The
  `SUCCESS_LOGIN` event now carries the RP `redirect_uri` on its request details
  (`details.request.redirect_uri` in flat logs, `request.redirect_uri` on the
  outbox audit event), so a login can be attributed to a specific destination
  even when several flows share one `client_id` — e.g. a browser SPA and a
  server-side OIDC plugin authorizing as the same client. `logMessage` gains an
  optional `redirect_uri` param and `requestContextSchema` gains an optional
  `redirect_uri` field.

## 4.2.1

### Patch Changes

- c3c4546: chore: apply repo-wide Prettier formatting

  Formatting-only sweep, no behavior change. Generated output (Stencil loader/hydrate,
  drizzle-kit migration metadata, the built tailwind CSS blob) is now listed in
  `.prettierignore` so it is not reformatted on every build, and `lint-staged` runs in
  the pre-commit hook to keep formatting from drifting again.

## 4.2.0

### Minor Changes

- be34110: Give `codes` a retention story so the table stops growing without bound (#1155).

  `codes` rows are short-lived by design but nothing ever pruned them, so every deployment accumulated them forever — one real deployment reached ~2.5M rows of which essentially 100% were expired.
  - `CodesAdapter` gains a required `cleanup(olderThan)` method, and `authhero` exports a `cleanupCodes(codes, { retentionDays })` helper to drive it from a scheduled handler, mirroring `cleanupOutbox`. **If you maintain a custom adapter, you must implement `cleanup`.**
  - The kysely adapter gains a `2026-07-16T12:00:00_codes_expires_at_ts` migration adding an indexed numeric `expires_at_ts` twin of `expires_at`, so sweeps no longer scan the table. It prunes already-expired rows _before_ adding the index, so it stays cheap on a table that has already grown large, and backfills the small remainder.
  - The drizzle adapter sweeps its existing indexed `expires_at` column and needs no migration. The AWS adapter is a no-op — DynamoDB already expires codes via a native `ttl`.

  Scheduling `cleanupCodes` is what keeps the table in check; the migration is a one-time catch-up. See the new Data Retention deployment guide for the full set of tables that need sweeping.

## 4.1.0

### Minor Changes

- 32ceb43: feat(pagination): checkpoint (from/take + opaque next cursor) on GET /users, and align the default page size with Auth0 (#1098)
  - `GET /users` now supports keyset (checkpoint) pagination via `from`/`take`, returning `{ users, next }` with an opaque cursor that is absent on the last page. This is a deliberate superset of Auth0, which only offers offset paging on /users and caps it at 1000 results — full-tenant walks no longer need export jobs. Offset paging (`page`/`per_page` + totals) is unchanged.
  - In checkpoint mode, `q` filters stay in effect and `created_at` asc/desc is sortable (`user_id` is the unique tiebreaker). The cursor records the sort it was minted under; replaying it with a different sort returns 400. Unsupported sort columns return 400.
  - Linked accounts remain folded into their primary user's `identities` during cursor walks and never appear as top-level rows.
  - The default page size for offset pagination is now 50 (was 10), matching Auth0's documented default. Requests that pass an explicit `per_page` are unaffected.
  - kysely: the shared keyset helper now accepts table-qualified sort/id columns for queries with joins.

## 4.0.0

### Major Changes

- 5ede4a0: Add `GET /roles/{id}/users` to the management API with Auth0-style checkpoint pagination

  The endpoint returns the distinct users assigned to a role (per-organization assignments collapsed), as user summaries (`user_id`, `email`, `name`, `picture`). It supports the bare array, `include_totals` and checkpoint (`from`/`take` + opaque `next` cursor) response shapes, matching Auth0 — which requires checkpoint pagination on this endpoint past 1000 results.

  Breaking (adapter-interfaces): `UserRolesAdapter` gains a required `listUsers(tenantId, roleId, params)` method, so custom adapter implementations must add it. It is implemented with keyset pagination in the kysely and drizzle adapters. The aws/DynamoDB adapter throws an explicit not-implemented error (its key layout has no index by role), mirroring the actions adapters.

### Minor Changes

- da635f1: Implement OIDC Back-Channel Logout 1.0. When a session ends — via /v2/logout, /oidc/logout, or Management API session revoke/delete — the OP now POSTs a signed logout token (typ `logout+jwt`, with `sid`, `sub`, and the backchannel-logout `events` claim, never a `nonce`) to each participating client's registered `oidc_logout.backchannel_logout_urls`. Delivery is best-effort in the background and goes through the SSRF-safe URL check. Discovery now advertises `backchannel_logout_supported` and `backchannel_logout_session_supported`. The client `oidc_logout` field is now typed (`backchannel_logout_urls`, `backchannel_logout_initiators`), and the create-authhero conformance seed passes `oidc_logout` through for extra clients.

## 3.12.0

### Minor Changes

- dbb6e70: Add canonical base64, base32, and hex encoding helpers to @authhero/adapter-interfaces (encodeBase64/decodeBase64, encodeBase32/decodeBase32, encodeHex) and migrate all authhero and saml call sites off oslo's encoding module (step 2 of #1099). oslo's sha256 wrapper is replaced with direct crypto.subtle.digest calls, and the oslo dependency is dropped from @authhero/saml entirely.

## 3.11.0

### Minor Changes

- 4a549c2: `GET /logs` now supports true keyset (checkpoint) pagination with an opaque `next` cursor.

  Auth0 documents `/logs` as a checkpoint endpoint, but our implementation only supported `page`/`per_page` offsets. The kysely and drizzle adapters now branch to the shared keyset paginator (date desc by default, log_id tiebreaker) when `from`/`take` is present, and the endpoint returns `{ logs, next }` in that mode. As a superset of Auth0 — which ignores `q`/`sort` under `from`/`take` on `/logs` — `q` and `from_date`/`to_date` filters stay in effect during a cursor walk, and sorting by `date` (asc/desc) is honored; other sort columns are rejected with a 400 rather than silently ignored.

  To make sort-aware cursors safe, the cursor payload gains an optional sort-key field (`k`): a token minted under one sort that is replayed under a different sort is rejected with a 400 instead of returning pages from the wrong position.

  The management API error handler now duck-types HTTPException-like errors (numeric `status` + `getResponse`) instead of `instanceof HTTPException`, so 4xx errors thrown inside the bundled kysely/drizzle adapters map to proper HTTP responses rather than escaping as 500s.

- 7fb85fb: Extract the SQL-adapter helpers that were duplicated between the kysely and drizzle packages into @authhero/adapter-interfaces. The SQL-specific helpers — date conversion (dbDateToIso, isoToDbDate, convertDatesToAdapter, nowIso) and row/entity transforms (stringifyProperties, booleanToInt, removeUndefinedAndNull, removeNullProperties, stringifyIfDefined, getCountAsInt) — are published under the new `@authhero/adapter-interfaces/sql` subpath so they stay out of the main adapter-contract surface; the Lucene query sanitizer (sanitizeLuceneQuery) lives in the main export since any adapter implementing the `list({ q })` contract needs it. The kysely and drizzle modules re-export the shared implementations, so their public APIs are unchanged.

## 3.10.0

### Minor Changes

- 0e6acf4: Add Auth0-style keyset (checkpoint) pagination with an opaque `next` cursor.

  List endpoints previously treated the `from` parameter as a numeric SQL offset, which diverges from Auth0 (where `from` is the opaque `next` token from the prior response) and is unstable under concurrent writes. Organization and organization-members listing now support true keyset pagination:
  - `adapter-interfaces` exposes `encodeCursor`/`decodeCursor` and a `next` field on the list-response contract. `from` is documented as an opaque cursor.
  - kysely and drizzle gain a shared keyset paginator (`(sortColumn, id)` row-value comparison, `take + 1` look-ahead to emit `next`). Offset pagination (`page`/`per_page` + `total`), used by the admin UI, is unchanged.
  - `GET /organizations`, `GET /organizations/{id}/members` and `GET /client-grants` return `{ items, next }` when called with `from`/`take`, and keep the offset shape for `page`/`per_page`. These are the endpoints Auth0 documents as checkpoint pagination.

  This fixes `GET /organizations/{id}/members` being capped at 10 (the Auth0 SDK sends `from`/`take`) and lets clients page the full set via the cursor. `client-grants` previously faked keyset by translating `from` into a `id:>` filter and never returned `next`; it now uses the shared paginator. The admin UI's org-members view switches to offset pagination so it keeps numbered pages and totals.

  Other list endpoints keep offset pagination unchanged; they can adopt the shared keyset helper later without a contract change.

## 3.9.0

### Minor Changes

- 4867c22: Make the outbox transactional: hook events now commit atomically with the user write (#1057).

  Previously the `hook.post-user-registration` / `hook.post-user-deletion` outbox event was written as a standalone insert _after_ the user commit closed, then awaited by the outbox middleware with `Promise.allSettled` + `console.error`. A failed enqueue — or a worker crash/eviction between the two writes — silently dropped the event, so the outbox pattern's defining guarantee ("business row and event row commit together or not at all") did not hold.
  - **adapter-interfaces**: `rawCreate`, `update`, and `remove` accept an optional `WriteOptions.outboxEvents` (a new `OutboxEventInsert` — an audit event with a caller-assigned `id`). Adapters must persist these in the same atomic unit as the business write.
  - **drizzle**: the companion outbox insert is appended to the existing `runAtomic` batch, so on D1 the user row and its event land in a single `db.batch()` (and one `BEGIN/COMMIT` on better-sqlite3). On `remove`, the companion event is only appended when the primary user actually exists (checked via the same pre-batch read that collects linked IDs), so deleting a non-existent user can't strand an orphaned `hook.post-user-deletion` event. Also fixes a latent bug where `outbox.create` wrote `undefined` into the NOT NULL `aggregate_type`/`aggregate_id` columns — these now derive from the event's `target`, matching kysely.
  - **kysely**: the companion event is inserted inside the same transaction as the user write.
  - **authhero**: the post-registration event is built in `commitUserHook` from the committed user and the post-deletion event is passed into `remove`, then relayed for delivery only after the write commits. A race-loser whose `rawCreate` rolls back no longer strands an event. When the outbox is not configured, dispatch still falls back to inline webhook invocation.

  Behavior change: the `hook.post-user-registration` payload now describes the committed user rather than the post-template-hook result, so mutations made by post-registration hooks (e.g. `account-linking`) are no longer reflected in that event's payload.

## 3.8.0

### Minor Changes

- 378e918: Recognize every spelling of the database-connection strategy and write the Auth0-canonical value on new connections.
  - `@authhero/adapter-interfaces` exports `DATABASE_CONNECTION_STRATEGY` (`"auth0"`, what Auth0 stores on database connections) and `isDatabaseConnectionStrategy()`, which matches the canonical `"auth0"` plus the two legacy spellings still present in existing data: `"Username-Password-Authentication"` (the connection name reused as strategy) and `"auth2"` (the legacy provider literal).
  - All readers that detect a password connection — universal-login screens, password/ticket/dbconnections flows, callback error routing, and the admin UI — now use the tolerant matcher instead of comparing against the exact `"Username-Password-Authentication"` string. Tenants whose connection rows carry a legacy strategy value get correct password-login behavior everywhere.
  - `seed()` now creates the database connection with `strategy: "auth0"` (name stays `"Username-Password-Authentication"`), matching Auth0's management API shape.

  This is the prerequisite for backfilling existing connection rows to `strategy = "auth0"`: once this version is deployed, the backfill is a plain UPDATE and no reader depends on the old spellings.

- ab4c324: Remove `themes.list` from the ThemesAdapter interface and its kysely/drizzle/aws implementations. Auth0 only supports a single "default" theme per tenant and nothing besides the tenant export used `list`, so the export now reads `themes.get(tenant_id, "default")` instead. This also fixes tenant export failing with `themes.list is not a function` against deployments that override the themes adapter with a partial implementation (e.g. a vendor-settings-backed one that only implements `get`/`create`/`update`/`remove`).

### Patch Changes

- e358192: Fix tenant log identity fields so logs match what Auth0 records
  - SUCCESS_LOGIN logs no longer record the strategy (e.g. "okta") as the `connection`; the connection name actually used (e.g. "Okta-Warner") wins, resolved via the login session's `auth_connection`.
  - `logMessage` now resolves `connection_id`, `client_name` and `user_name` from the data layer when the caller doesn't supply them, instead of hardcoding empty strings. Applies to every log/audit event, including the outbox path.
  - Token endpoint success logs (`seacft`, `serft`, …) now carry `connection`, `strategy`, `strategy_type`, `user_name` and `client_name`.
  - The password flow sets `ctx.var.connection` to the tenant's actual password connection name (resolved from the realm against the client's connections) instead of the user record's legacy provider literal (`auth0`/`auth2`) or the generic `Username-Password-Authentication` literal.
  - Audit events gained optional `connection_id`/`client_name` fields, mapped through to stored logs.
  - The kysely logs adapter returns the stored `client_name` instead of always returning `""`.

## 3.7.0

### Minor Changes

- b83ae9f: Surface the `spm` (Success Password Migration) log type: add a `password-migrations` analytics resource (`GET /api/v2/analytics/password-migrations`) backed by the drizzle, kysely, and Analytics Engine adapters, show it as "Password Migrations" on the admin analytics page, add `spm` to the admin logs type filter, and sort both the logs type filter and the analytics resource dropdown alphabetically.

## 3.6.0

### Minor Changes

- 5b50504: Add control-plane data model for durable tenant lifecycle operations (issue #1026): new `tenant_operations`, `tenant_operation_events` (append-only), and `rollouts` entities with optional `tenantOperations`, `tenantOperationEvents`, and `rollouts` adapters in `DataAdapters`. The tenant row's provisioning fields remain the current-state snapshot; these tables are the history explaining how it got there.

  These are control-plane-only tables. In the drizzle adapter they live in a separate `drizzle-control-plane/` migration set (own journal; apply with `migrationsTable: "__drizzle_migrations_control_plane"`) so WFP tenant D1s — which apply everything in `drizzle/` — never get them, and `createAdapters(db, { controlPlane: true })` opts a control-plane deployment into the new adapters. The kysely adapter (control-plane databases only) carries them in its normal migration chain.

## 3.5.0

### Minor Changes

- 028f2b5: Add an optional `userActivity` adapter (issue #1003).

  New `UserActivity` type and `UserActivityAdapter` interface (`get` + merge-`upsert`) for the write-often per-user counters (`last_login`, `last_ip`, `login_count`, `failed_logins`, `last_password_reset`) split out of the `users` row. It's optional on `DataAdapters` — adapters that don't implement it (e.g. drizzle) are unaffected, and the login flow only double-writes when it's present.

## 3.4.1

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

## 3.4.0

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

## 3.3.0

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

## 3.2.0

### Minor Changes

- 6d19200: Add a dedicated `CODE` field component for one-time / verification codes. It renders a segmented input (Auth0-style boxes) using a single underlying `<input autocomplete="one-time-code">`, preserving native paste, mobile SMS autofill and screen-reader behaviour. Supports `length`, `mode` (`numeric` | `alphanumeric`) and `auto_submit` config.

## 3.1.1

### Patch Changes

- aedf807: Add `rollup` as an explicit devDependency so the build works on CI where the peer dependency of `rollup-plugin-dts` is not auto-hoisted.

## 3.1.0

### Minor Changes

- 429f88a: Tighten PATCH `/api/v2/custom-domains/{id}` to match Auth0: only `tls_policy`, `custom_client_ip_header`, and `domain_metadata` (the authhero extension) are accepted. Previously the route accepted a partial of the full schema, which made round-trips (GET → modify → PATCH) fail with `Payload validation error` once clients sent immutable fields like `custom_domain_id`, `domain`, `primary`, `status`, `type`, etc. Adds an exported `customDomainUpdateSchema` for clients to bind to.

## 3.0.0

### Major Changes

- 3482bd3: Split the `microsoft` strategy into Auth0's two canonical strategies:
  `windowslive` (Microsoft Account / consumer) and `waad` (Azure AD / enterprise).
  `Strategy.MICROSOFT` is removed from the enum.

  Both strategies share the same Microsoft Identity Platform v2.0 OAuth handler
  internally but register under distinct strategy names so user_ids match Auth0's
  wire format: `windowslive|<sub>` for consumer logins, `waad|<oid>` for
  enterprise. `getProviderFromConnection` now always returns the strategy name —
  previously enterprise strategies (`oidc`, `samlp`, `waad`, `adfs`, `oauth2`)
  returned the connection name, which diverged from Auth0's
  `<strategy>|<conn>|<sub>` user_id format.

  **Breaking**: existing connection rows with `strategy = 'microsoft'` and any
  users with `<connection-name>|...` ids on enterprise connections will need a
  one-time DB migration.

### Minor Changes

- 8b8b117: Add `okta` as a first-class enterprise strategy. Okta connections use the
  shared OIDC handler internally but register under the `okta` strategy name so
  user_ids match Auth0's wire format (`okta|<sub>`). Required for migrations
  from Auth0 tenants that have Okta enterprise connections — without this the
  connection couldn't be created and `getStrategy` would throw `Strategy okta
not found` at login.

## 2.13.1

### Patch Changes

- d45a6b6: Loosen `audience`, `sender_email`, and `sender_name` to optional on `tenantInsertSchema` and `CreateTenantParams`. The admin UI tenant-create form now only asks for `id` and `friendly_name` plus the deployment fields; the omitted fields can be set later via tenant settings. Matches Auth0's model where tenant-level audience isn't required (per-token `aud` comes from resource servers / client grants). The legacy service-token path still errors clearly if it's asked to mint a token for a tenant without an `audience`.

## 2.13.0

### Minor Changes

- 7a0606f: Add tenant deployment / provisioning fields (`deployment_type`, `provisioning_state`, `bundle_configuration`, `worker_version`, `worker_script_name`, `storage_kind`, `d1_database_id`, plus `provisioning_error` and `provisioning_state_changed_at`). Existing tenants default to `shared` / `ready` via DB-level defaults; no behavior change.

  Adds a `TenantProvisioner` adapter interface (`packages/authhero/src/provisioning`) and a `NoopTenantProvisioner` implementation, exposed via `AuthHeroConfig.provisioner`. Lays the groundwork for provisioning per-tenant Cloudflare Workers from the control-plane API; the noop is correct for `shared` tenants and stands in until the WFP provisioner is wired in.

## 2.12.0

### Minor Changes

- 64e5f01: Add support for the RFC 8693 token-exchange grant (`urn:ietf:params:oauth:grant-type:token-exchange`) at `/oauth/token`. Lets a confidential client exchange a self-issued access token for a new access token scoped to a different organization (and optionally downscoped). The new token records the acting client in the RFC 8693 `act` claim for audit.

  The exchange enforces, in order:
  - Client authentication (`client_secret` or `client_assertion`). Public clients are rejected.
  - The exchanging client's `organization_usage` must not be `deny` (the default for new/DCR'd clients), so token-exchange is opt-in per client.
  - The client's `grant_types` allowlist must include the token-exchange grant (existing OAuth check).
  - The `subject_token` must be a JWT issued by this server (verified against the tenant JWKS), unexpired, and not already carrying an `act` claim (no re-exchange).
  - The target `organization` must exist and the user must be a member — or hold the global `admin:organizations` permission on the target resource server when the tenant has `inherit_global_permissions_in_organizations` enabled (same bypass the refresh-token grant uses).
  - Requested `scope` must be a subset of the subject token's scopes (downscope only).

  Only `subject_token_type=urn:ietf:params:oauth:token-type:access_token` is accepted today. Foreign token types would require a per-tenant registration flow and are not in scope.

  Adds `GrantType.TokenExchange` and `LogTypes.SUCCESS_EXCHANGE_SUBJECT_TOKEN_FOR_ACCESS_TOKEN` / `FAILED_EXCHANGE_SUBJECT_TOKEN_FOR_ACCESS_TOKEN` to `@authhero/adapter-interfaces`.

## 2.11.0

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

## 2.10.0

### Minor Changes

- 3bef633: Add custom domain certificate upload (PEM) for adapters that can terminate TLS at the edge.
  - `@authhero/adapter-interfaces`: new `customDomainCertificateUploadSchema` (`{ certificate, private_key }` PEM-validated) and an optional `uploadCertificate(tenant_id, id, cert)` method on `CustomDomainsAdapter`.
  - `@authhero/cloudflare-adapter`: implements `uploadCertificate`, forwarding `custom_certificate` and `custom_key` to Cloudflare's Custom Hostnames API (BYOC). Cert and key are not persisted by authhero.
  - `authhero`: new `PUT /custom-domains/{id}/certificate` management-api route, scoped to `update:custom_domains`. Returns 501 if the configured adapter doesn't implement `uploadCertificate`.

  This is an authhero extension beyond Auth0's API surface — Auth0's `self_managed_certs` mode requires customers to run their own reverse proxy. Here we let the Cloudflare edge terminate TLS with a customer-supplied cert.

## 2.9.1

### Patch Changes

- 1fb1bd1: Security hardening across the auth-api token paths. Defaults stay Auth0-faithful; stricter behavior is opt-in.
  - **authorization_code grant**: removed the `DEFAULT_CLIENT` secret fallback in `/oauth/token`. Anyone holding that one secret could previously substitute it for any other client's `client_secret` when exchanging a code. The "temporary" cross-tenant workaround is gone — cross-tenant scenarios must be modeled explicitly.
  - **authorization_code grant**: the code is now bound to the client it was issued to (RFC 6749 §10.5 / OIDC Core §3.1.3.2). Exchanging a code with a different `client_id` than the one that initiated `/authorize` is rejected with `invalid_grant`. Status code follows the existing `client.auth0_conformant` pattern from `refresh-token.ts` — `403` by default (Auth0 behavior), `400` when `auth0_conformant === false` (RFC behavior).
  - **authorization_code grant**: aligned the existing code-reuse rejection on the same `auth0_conformant` gate. Previously returned `400 invalid_grant` unconditionally; now `403` by default (matching Auth0) and `400` only when the client opts out.
  - **passwordless OTP**: added a per-(tenant, username) `brute-force` rate-limit check at the start of `passwordlessGrantUser`. Covers both `/passwordless/verify_redirect` and the `/oauth/token` OTP grant. Opt-in — only active when `data.rateLimit` is configured. A 6-digit numeric OTP is ~20 bits of entropy and was previously brute-forceable inside the 10-minute window. See [Rate Limit Adapter](/customization/adapter-interfaces/rate-limit) for the integration contract.
  - **/oauth/revoke**: confidential clients (those with a registered `client_secret`) MUST now authenticate per RFC 7009 §2.1. A missing secret on a confidential client returns `401 invalid_client` rather than silently no-op'ing. Public clients (no registered secret) continue to revoke without authenticating.
  - **management-api middleware**: removed the `AUDIENCE_EXEMPT_PREFIXES` carve-out for `/api/v2/users` and `/api/v2/users-by-email`. Tokens hitting these routes must now carry `urn:authhero:management` in `aud`. External callers still issuing tokens with the legacy audience need to migrate.
  - **scope filtering**: new tenant flag `flags.restrict_undefined_scopes` (default `false`). When `false` or absent the token's `scope` claim preserves Auth0's legacy behavior — every requested scope, defined on the API or not, is echoed verbatim. When `true`, the claim is restricted to scopes defined on the targeted resource server plus the standard OIDC scopes. Applies symmetrically to RBAC-enabled and RBAC-disabled APIs so the posture is consistent. Opt in for defense-in-depth against scope-string forgery.

## 2.9.0

### Minor Changes

- 8b9ef23: Add support for Client ID Metadata Documents (CIMD)

  The authorization server can now accept an https URL as the `client_id`, fetching and validating the client's metadata document at request time instead of requiring pre-registration or DCR. This is the preferred MCP client-registration mechanism (SEP-991) and mirrors Auth0's CIMD support.
  - New per-tenant flag `client_id_metadata_document_registration` (matches Auth0). When enabled, the AS metadata advertises `client_id_metadata_document_supported: true`.
  - Added the RFC 8414 `.well-known/oauth-authorization-server` metadata endpoint alongside `.well-known/openid-configuration`.
  - CIMD clients are resolved ephemerally (no DB record), validated against Auth0's ruleset (URL constraints, document `client_id` must match the URL, supported grant types / auth methods), fetched over SSRF-safe HTTPS, and required to use PKCE (S256) for code flows.

## 2.8.0

### Minor Changes

- 1b7a39b: Add `ProxyRoutesAdapter` interface and the `ProxyRoute` / `MiddlewareConfig` zod schemas. The contract lives here so every database adapter (`@authhero/kysely-adapter`, `@authhero/drizzle`, `@authhero/aws-adapter`) can implement it as part of `DataAdapters.proxyRoutes`, and `authhero` can ship the management API natively.
- 1b7a39b: Proxy v2: replace the legacy `path_pattern` + `upstream_type` + fixed two-phase middleware model with a JSON-configured route schema (`match` + ordered `handlers`) and a Hono-native execution model. Routes now match on path **plus** method, host pattern (`*.example.com`), request headers, and query params. Handlers are composable `(c, next) => Response` middleware compiled into a per-host Hono sub-app — they can short-circuit, reorder (e.g. `cache` before `basic_auth`), and post-process responses. Built-in handlers cover the legacy custom-domains proxy: `http`, `service_binding` (Cloudflare bindings via the new `bindings` option on `createProxyApp`), `redirect`, `static`, `cors`, `basic_auth`, `headers`, `cache`, `forwarded_headers` (X-Real-IP / X-Original-URL / X-Forwarded-\*), `rewrite_cookies` (upstream `Domain=`), and `rewrite_location` (3xx Location origin). New `createHttpProxyAdapter` reads route config from a remote AuthHero control plane over `client_credentials`, with an optional `createCacheApiHostCache` layer that uses `caches.default` for per-colo warmth (no KV needed). AuthHero exposes the privileged `GET /api/v2/proxy/control-plane/hosts/:host` endpoint via the new `proxyControlPlane` config option. Kysely and Drizzle adapters ship forward migrations that backfill existing rows; the legacy `path_pattern`/`upstream_type`/`upstream_url`/`preserve_host`/`middleware` columns are replaced with JSON `match` and `handlers`.

## 2.7.0

### Minor Changes

- 28a6135: Add in-process minting of grant-bounded service tokens for named M2M clients.
  - `@authhero/adapter-interfaces`: `EmailServiceSendParams` and `SmsServiceSendParams` now accept an optional `createServiceToken({ clientId, scope, audience?, expiresInSeconds?, customClaims? })` callback. Custom service adapters can use it to obtain a Bearer token for a DB-registered client without a stored secret or round-trip to the token endpoint.
  - `authhero`: new `createClientServiceToken` helper signs a `client_credentials`-shaped JWT locally, rejecting any audience or scope not covered by the client's existing `client_grant` records. The hook `api.token.createServiceToken` now accepts an optional `clientId` (and `audience`) to opt into the named-client path; without `clientId` the legacy `auth-service` minter is unchanged. The built-in email and SMS dispatch sites pass a tenant-bound minter into the adapter.

## 2.6.1

### Patch Changes

- 528e196: Move `kysely` from `dependencies` to `peerDependencies` in `@authhero/kysely-adapter` so consumers control the installed version and avoid duplicate Kysely instances.

  Switch every adapter package's `.d.ts` bundling from `dts-bundle-generator` to `rollup-plugin-dts` (the same tool already used by `authhero`). Adds `export *` for previously-unexported adapter modules in `@authhero/adapter-interfaces` so the new bundler emits them (the old tool re-exported them implicitly).

## 2.6.0

### Minor Changes

- dcc6501: Migrate to Zod 4 and `@hono/zod-openapi` v1. The `@hono/zod-openapi` peer dependency now requires `^1.4.0` — consumers must upgrade alongside this release.

## 2.5.0

### Minor Changes

- 1bcf864: Match Auth0's log-stream wire shape and emit additional Auth0-compatible audit events.
  - HTTP log-stream payloads now wrap the event body under a `data` key (with `log_id` and `description` at the top level), matching Auth0's wire format. Logstash/Datadog pipelines using `%{[data]}` templates will now resolve correctly instead of producing literal `_split_type_failure` tags.
  - New audit events emitted: `si`/`fi` (invite accept), `sv`/`fv` (email verification ticket), `svr`/`fvr` (verification email sent), `fcpr` (failed change-password request), `scoa`/`fcoa` (cross-origin authentication).
  - Passwordless OTP exchange now emits `sepotpft`/`fepotpft` instead of the password-OTP (MFA) codes `seotpft`/`feotpft`. Adds the new `SUCCESS_EXCHANGE_PASSWORDLESS_OTP_FOR_ACCESS_TOKEN` log type to the catalog.

## 2.4.0

### Minor Changes

- b6e628b: Add shared `logTypeDescriptions`, `logTypeCategories`, `getLogTypeDescription`, `getLogTypeCategory`, and `LogCategory` exports so admin UIs can render log type labels and pick icons without duplicating the lookup tables. Also added the missing `INFORMATION` ("i") log type code.

## 2.3.0

### Minor Changes

- 3b086bc: Add `from_date` / `to_date` (Unix seconds) query params to the `GET /api/v2/logs` endpoint and propagate them through the kysely, drizzle, and Cloudflare Analytics Engine adapters. The admin UI now exposes these as filter inputs and reads `length` as the total count, fixing pagination beyond the first page when the backend reports `length` instead of `total`.

## 2.2.0

### Minor Changes

- 5e35511: Update for the new UI

### Patch Changes

- 5e35511: Add optional `options.configuration.realm` to connections. When set on an import-mode DB connection, it overrides the `realm` sent in the upstream password-realm grant (which previously always defaulted to the connection name). Exposed in the admin UI under the Import Mode credentials section.

## 2.1.0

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

## 2.0.0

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

## 1.19.0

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

- 1ea694f: Honor the OIDC `claims` request parameter (OIDC Core 5.5). `/authorize` now parses the `claims` parameter (JSON-encoded individual claim requests for `id_token` and/or `userinfo`), persists the request on the login session, and emits the requested standard claims at both `/userinfo` and in the ID Token regardless of scope. Adds `claims_parameter_supported: true` to the discovery document. Closes the `oidcc-claims-essential` WARNING in the OIDC conformance Basic/Hybrid/Implicit/Form-Post/Dynamic plans (issue #781).
- 1ea694f: OIDC connections can now choose how client credentials are sent to the upstream token endpoint via `options.token_endpoint_auth_method` (`client_secret_basic` — default — or `client_secret_post`). This fixes providers like JumpCloud that reject HTTP Basic auth at the token endpoint with `invalid_client`. The setting is editable in the react-admin connection form on the OIDC strategy.

  Under the hood the OIDC strategy uses `ExtendedOAuth2Client`, a small subclass of arctic's `OAuth2Client` (`strategies/internal-oauth2.ts`) that overrides `validateAuthorizationCode` for the `client_secret_post` path. Arctic's PKCE/URL/auth-URL logic and `OAuth2Tokens` shape are reused unchanged. Other strategies (Apple, Facebook, GitHub, Google, Microsoft, Vipps, generic OAuth2) still use arctic directly — they will be migrated in a follow-up PR.

- 1ea694f: Promote `disable_sign_ups` from `client_metadata` to a typed top-level `boolean` field on `Client`, and add a new `hide_sign_up_disabled_error` flag for enumeration-safe sign-up blocking.

  When `disable_sign_ups` is true and `hide_sign_up_disabled_error` is also true, the identifier screen no longer reveals that an email is unknown: it advances to the OTP/password challenge as if the account existed and fails generically at credential check. Skips OTP/magic-link delivery to unknown addresses in this stub path. Useful for tenants where email enumeration is a stronger concern than the UX cost of stranded users.

  Adds a migration that copies `client_metadata.disable_sign_ups = "true"` into the new column and removes the key from `client_metadata` so there is a single source of truth going forward. The legacy `client_metadata.disable_sign_ups` key is no longer read by the engine.

## 1.18.0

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

- 2ea1664: Add OIDC Hybrid Flow support. `response_type` now accepts `code id_token`, `code token`, and `code id_token token` — the `/authorize` redirect returns a code in the same response as an `id_token` and/or `access_token` carried in the fragment (or via `response_mode=form_post`). The front-channel id_token includes `c_hash` (always) and `at_hash` (when an access_token is co-issued) per OIDC Core 3.3.2.11. Discovery's `response_types_supported` advertises the three new values, closing the Auth0 parity gap on hybrid response types. The new `oidcc-hybrid-certification-test-plan` is wired into the conformance runner.

## 1.17.0

### Minor Changes

- 0c662c0: Add deployment history for actions and fix the runtime lookup that prevented Auth0-style actions from firing.
  - The post-login (and other code-hook) dispatcher previously only resolved code via the legacy `data.hookCode` table. Actions created through the Auth0-compatible `POST /api/v2/actions/actions` API live in `data.actions` and were silently skipped at runtime. `handleCodeHook` now resolves `code_id` from `data.actions` first and falls back to `data.hookCode`, so deployed actions bound to a trigger actually run.
  - New `actionVersions` adapter (kysely + stub for drizzle) plus a `2026-05-10` migration creating the `action_versions` table. A version row is snapshotted on every action create and on every `POST /api/v2/actions/actions/:id/deploy`, with the latest snapshot marked `deployed: true` and any prior versions cleared.
  - New management API routes: `GET /api/v2/actions/actions/:actionId/versions`, `GET /api/v2/actions/actions/:actionId/versions/:id`, and `POST /api/v2/actions/actions/:actionId/versions/:id/deploy` (rollback). Rollback re-deploys the rolled-back version's code via the configured `codeExecutor` and snapshots a new version row so history reflects the rollback.
  - Deleting an action now also removes its version history.

## 1.16.0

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

- 45f719e: Add opt-in per-tenant signing keys with control-plane fallback.
  - `SigningKey` gains an optional `tenant_id` field. Existing rows (where `tenant_id IS NULL`) are treated as the shared control-plane bucket — no migration needed.
  - The kysely keys adapter now exposes `tenant_id` as a filterable lucene field (e.g. `q: "type:jwt_signing AND tenant_id:foo"`, or `-_exists_:tenant_id` for the control-plane bucket).
  - New `signingKeyMode` config in `init({ ... })` accepts `"control-plane" | "tenant"` or a resolver `({ tenant_id }) => …`. Mirrors the `userLinkingMode` pattern so tenants can be migrated one at a time. Default is `"control-plane"`, preserving the legacy behavior where every tenant shares one key pool.
  - When a tenant resolves to `"tenant"`, signing prefers the tenant's own key and falls back to the control-plane key if the tenant has no non-revoked key yet. JWKS for that tenant publishes the union of both buckets so tokens minted by either still verify during rollout.
  - The management API `GET /signing`, `POST /signing/rotate`, `PUT /signing/{kid}/revoke`, and `GET /signing/{kid}` now scope to the `tenant-id` header. Rotating with a tenant header revokes only that tenant's keys and mints the new key with `tenant_id` set; calls without the header continue to operate on the control-plane bucket.

  Transitional: once every tenant has its own key, `signingKeyMode`, the control-plane fallback, and the legacy `tenant_id IS NULL` bucket can be removed.

### Patch Changes

- 7dd280c: Stop advertising endpoints and response types we don't actually implement in `/.well-known/openid-configuration`:
  - Removed `device_authorization_endpoint` (`/oauth/device/code`) — no device-code route is registered.
  - Removed `mfa_challenge_endpoint` (`/mfa/challenge`) — Universal-Login MFA lives at `/u2/mfa/*` and is a UI flow, not the headless Auth0 `mfa-challenge` API.
  - Narrowed `response_types_supported` to `["code", "token", "id_token", "id_token token"]`. The hybrid variants (`code token`, `code id_token`, `code id_token token`) were advertised but never handled; they remain unsupported by design (see the AuthHero vs Auth0 docs for the rationale). Clients should use `code` + PKCE.

  `device_authorization_endpoint` and `mfa_challenge_endpoint` are also dropped from `openIDConfigurationSchema` in `@authhero/adapter-interfaces`.

- 7dd280c: OIDC implicit-flow correctness fixes uncovered while wiring up the `oidcc-implicit-certification-test-plan`:
  - Use the IANA-canonical ordering for combined `response_type` values: `AuthorizationResponseType.TOKEN_ID_TOKEN` is now `"id_token token"` (was `"token id_token"`), and `/.well-known/openid-configuration` advertises `response_types_supported` in the canonical OIDC Core 3.2 order. The `/authorize` endpoint canonicalises the order of any incoming `response_type` before validation, so requests using either order continue to be accepted.
  - For clients with `auth0_conformant: false`, scope-driven claims are now included in the ID Token whenever an ID Token is issued at the authorization endpoint — i.e. for any `response_type` containing `id_token` (Implicit `id_token` / `id_token token`, Hybrid `code id_token` / `code id_token token`). Previously only the bare `id_token` response type qualified, which tripped the OIDF conformance check `VerifyScopesReturnedInAuthorizationEndpointIdToken` for `id_token token` flows.
  - The OIDC Core 5.4 scope-to-claim mapping (profile/email/address/phone) is now shared between the ID Token and `/userinfo` via a single `buildScopeClaims` helper. Previously the ID Token only emitted a 6-claim subset of profile (`name`, `given_name`, `family_name`, `nickname`, `picture`, `locale`) and skipped address/phone entirely, while `/userinfo` emitted the full set. The ID Token now matches `/userinfo`: `middle_name`, `preferred_username`, `profile`, `website`, `gender`, `birthdate`, `zoneinfo`, `updated_at`, `address`, `phone_number`, `phone_number_verified` are all included when the corresponding scope is requested and the user has the value set.
  - Silent-auth (`prompt=none`) responses now pick the URL fragment for any non-`code` response_type, not just `token` and `id_token token`. Previously a `prompt=none` request with `response_type=id_token` and no active session returned its `error=login_required` via the URL query, which the OIDF check `RejectErrorInUrlQuery` flags. Same predicate covers the silent-auth success path and is forward-compatible with hybrid response types.
  - `createAuthTokens` now falls back to looking up the session's `authenticated_at` to populate `auth_time` when the caller hasn't supplied one. Code-flow and silent-auth callers already compute it, but the universal-login implicit/hybrid path went straight from credential submission to `createAuthTokens` without that step, so `oidcc-max-age-1` failed for implicit with "auth_time claim is missing from the id_token, but it is required for a authentication where the max_age parameter was used".

## 1.15.0

### Minor Changes

- 639ab29: Add lazy-migration support from an upstream Auth0 tenant. Two flows are gated by the existing `connection.options.import_mode` flag (already part of the Auth0 connection schema):
  - **Password fallback** — when a `Username-Password-Authentication` connection has `import_mode: true`, password logins that miss locally (no user, or no matching hash) fall back to the upstream Auth0's password-realm grant. On success the user/profile is fetched from `/userinfo` and the bcrypt hash is stored locally so subsequent logins are served entirely from authhero. No M2M token required.
  - **Refresh-token proxy** — when a `strategy: "auth0"` connection has `import_mode: true`, refresh-token grant requests whose token doesn't match any local row are forwarded to the upstream `/oauth/token` and the response is relayed verbatim (rotation, error shapes, etc.). Existing Auth0 sessions keep working until the next interactive login migrates the user via the password-fallback path.

  Configuration uses standard `connections` records — no new tenant fields, no new management API routes. A new `Strategy.AUTH0 = "auth0"` value identifies the upstream-source connection (filtered out of the universal-login button list automatically). The connection's `options` re-uses existing fields: `token_endpoint`, `userinfo_endpoint`, `client_id`, `client_secret`, `import_mode`. The react-admin connection edit form gains a dedicated section for these fields when `strategy === "auth0"`.

## 1.14.0

### Minor Changes

- 85d1d06: Add `/login/callback` as the new path for the upstream connection callback. The existing `/callback` route continues to work but is now marked as deprecated in the OpenAPI spec.

  Connections can also override the redirect_uri sent to the upstream IdP via the new `options.callback_url` field. When set, the strategy uses that URL verbatim; when unset, it falls back to the legacy `${authUrl}callback`. This lets operators flip individual connections to `/login/callback` (or any other registered redirect URI) one at a time as they update each IdP's allowed redirect URIs — no big-bang migration required.

## 1.13.0

### Minor Changes

- e0cd449: Add Home Realm Discovery (HRD) via `domain_aliases` on connection options. When a user enters their email at the universal-login identifier prompt, authhero now looks for an enterprise/social connection whose `options.domain_aliases` contains the email's domain and, on a match, redirects straight to that IdP — skipping the password / OTP step.
  - New optional field: `Connection.options.domain_aliases: string[]` (Auth0-compatible, stored in the existing `options` JSON column — no DB migration).
  - Domain matching is case-insensitive and exact (no wildcards).
  - Only enterprise/social strategies are eligible; HRD ignores `domain_aliases` set on `Username-Password-Authentication`, `email`, or `sms` connections.
  - Domain match wins over an existing local-password user with the same email.
  - The react-admin connection edit form now exposes a Domain Aliases input on non-database connections.

- 86fe6e8: Support `private_key_jwt` and `client_secret_jwt` client authentication at `/oauth/token` (RFC 7523 §3 / OIDC Core §9). Clients can now authenticate by sending a signed JWT in `client_assertion` instead of a `client_secret`.

  How it works:
  - The client posts `client_assertion=<JWT>` and `client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer`. `client_id` may be sent as a form field or omitted (in which case it's derived from the assertion's `sub` claim).
  - For `private_key_jwt` (asymmetric), the assertion is verified against the client's `registration_metadata.jwks` (inline) or `client_metadata.jwks_uri` (fetched with the same SSRF guard used by request objects). RS256/RS384/RS512 + ES256/ES384/ES512 are accepted.
  - For `client_secret_jwt` (HMAC), the assertion is verified against the client's stored `client_secret`. HS256/HS384/HS512 are accepted.
  - The verifier enforces RFC 7523 claims: `iss == sub == client_id`, `aud` matching the token endpoint URL or the OP issuer, required `exp` (with 30 s leeway), optional `nbf`. `alg=none` is rejected.
  - Sending both `client_secret` and `client_assertion` is rejected with `invalid_request`.
  - All existing grants (authorization_code, client_credentials, refresh_token) honor the assertion: their `client_secret` comparison is skipped when the request authenticated via assertion. `code_verifier` (PKCE) still applies to the authorization-code grant when present.

  Schema / discovery:
  - `Client.token_endpoint_auth_method` now accepts `client_secret_jwt` and `private_key_jwt` alongside the existing values. Dynamic Client Registration accepts the same values for `token_endpoint_auth_method`.
  - Discovery's `token_endpoint_auth_methods_supported` now lists `["client_secret_basic", "client_secret_post", "client_secret_jwt", "private_key_jwt"]`.

  For replay protection, this release validates `exp` (and the optional `nbf`) but does not yet track `jti`. Most basic OIDC conformance test plans pass with `exp`-only; FAPI requires `jti` tracking, which can be added later as a separate change.

- 3891832: Support EC signing keys (ES256/ES384/ES512) for ID and access tokens. The signing algorithm is now derived from the key material at issue time, so a tenant can swap its `jwt_signing` key from RSA to EC P-256/P-384/P-521 (via `createX509Certificate({ keyType: "EC-P-256" })`) without changing any other configuration. RSA keys continue to sign with RS256.

  Discovery now advertises `id_token_signing_alg_values_supported: ["RS256", "ES256", "ES384", "ES512"]`, and `/.well-known/jwks.json` publishes EC keys with the proper `kty`/`crv`/`x`/`y` members and an explicit `alg`. The exported `jwksSchema` no longer requires `n` and `e` (those are now optional, alongside the new EC fields), so consumers narrowing on `kty` before reading members may need a small adjustment.

  PS256/PS384/PS512 are not yet supported; they require an explicit per-key alg field and will follow in a subsequent change.

### Patch Changes

- f41b85c: Verify signed Request Objects at `/authorize` (RFC 9101 / OIDC Core §6.1) and add support for `request_uri` (§6.2). Previously the `request=` JWT was decoded without checking its signature — any caller could forge claims and have them merged into the authorization request. That hole is now closed.

  Behaviour changes:
  - `request=` JWTs are signature-verified against the client's keys. `alg=none` (unsigned request objects) is rejected. HS256/HS384/HS512 verify against `client_secret`; RS*/ES* verify against the client's `registration_metadata.jwks` (inline) or `client_metadata.jwks_uri` (fetched). The verifier also enforces `iss == client_id` (when present), `aud` matching the OP issuer, and `exp`/`nbf` with 30s leeway.
  - `request_uri` is now accepted. The URL is fetched with an SSRF guard (https-only by default, blocks `localhost` and private/loopback/link-local IPv4 + IPv6 ranges, 5s timeout, 64 KiB body cap) and the JWT body runs through the same verifier.
  - Sending both `request` and `request_uri` is rejected with HTTP 400 per the spec.
  - Discovery now advertises `request_uri_parameter_supported: true` and adds `request_object_signing_alg_values_supported: ["RS256","RS384","RS512","ES256","ES384","ES512","HS256","HS384","HS512"]`.

  For tests/local development, set `ALLOW_PRIVATE_OUTBOUND_FETCH: true` on the env binding to relax the SSRF guard (allows `http://`, `localhost`, and private IPs).

## 1.12.0

### Minor Changes

- 32aacc6: Action secrets PATCH now preserves existing values when an incoming secret omits its `value` (matched by `name`). The `value` field is optional on writes so admin UIs can round-trip a masked secrets list without overwriting stored values.
- a4e29bd: Add a `RateLimitAdapter` interface and an opt-in Cloudflare implementation
  backed by the Workers Rate Limiter binding. The cloudflare adapter accepts
  `rateLimitBindings` (per-scope: `pre-login`, `pre-user-registration`,
  `brute-force`) and returns a `rateLimit` adapter when at least one binding
  is configured. Missing bindings or thrown errors fail open so a misconfigured
  deploy never locks users out.

  The password grant now consults `data.rateLimit?.consume("pre-login", ...)`
  keyed by `${tenantId}:${ip}` when the tenant has
  `suspicious_ip_throttling.enabled` and the IP is not in the allowlist. The
  Workers Rate Limiter only supports 10s/60s windows, so the configured
  `max_attempts` is intentionally not honored — see the Durable Object
  follow-up note in `packages/cloudflare/src/rate-limit/index.ts` for the
  plan to support tenant-tunable thresholds.

- 32aacc6: Capture `console.*` output from dynamic code hooks and emit a log entry for every execution.
  - Added `SUCCESS_HOOK` (`"sh"`) log type and a new `CodeExecutionLog` shape on `CodeExecutionResult.logs`.
  - The Cloudflare and Local executors now shadow `console` inside the sandbox and return up to 50 captured entries (each truncated to 500 chars) per execution.
  - `handleCodeHook` now writes a `SUCCESS_HOOK` log on success and a `FAILED_HOOK` log on failure, with `hook_id`, `code_id`, `trigger_id`, `duration_ms`, recorded `api_calls`, and the captured `logs` array on the log's `details` payload — surfacing dynamic-action execution in the tenant log feed for debugging.

- 6e5762c: Add `theme.page_background.logo_placement` (`widget` | `chip` | `none`) to control where the tenant logo renders on the universal-login page. Defaults to `widget` (the widget's own internal header). When set to `chip` or `none`, the widget's internal logo is suppressed via `theme.widget.logo_position = "none"` so there's no duplicate.
- 32aacc6: Add `default_client_id` to the tenant schema. `/connect/start` now prefers this client as the login_session anchor for tenant-level DCR consent flows, falling back to the first available client so a brand-new tenant can still bootstrap its first integration. Roughly analogous to Auth0's "Default App" / Global Client.

## 1.11.0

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

## 1.10.3

### Patch Changes

- e5cbfe7: Advertise `end_session_endpoint` in `/.well-known/openid-configuration` when the tenant flag `oidc_logout.rp_logout_end_session_endpoint_discovery` is enabled (off by default, matching Auth0). Required for OIDC RP-Initiated Logout. Also adds the optional `end_session_endpoint` field to the `openIDConfigurationSchema`.
- dd071e0: Add `Cache-Control: no-store` and `Pragma: no-cache` headers to the token endpoint response (per RFC 6749 §5.1) and advertise `grant_types_supported` in the OpenID Connect discovery document. Reject refresh-token exchanges where the refresh token's `client_id` does not match the authenticating client. Implement `POST /oauth/revoke` per RFC 7009 (refresh-token revocation, with `client_secret_basic` and `client_secret_post` client authentication).

## 1.10.2

### Patch Changes

- 3230b9b: Hook metadata bag + control-plane template inheritance.

  Adds a free-form `metadata: Record<string, unknown>` field to all hook variants (web, form, template, code), persisted as JSON in kysely + drizzle. Two well-known keys are defined:
  - `metadata.inheritable: true` — when set on a hook on the control-plane tenant, the multi-tenancy runtime fallback surfaces that hook on every sub-tenant's `hooks.list` and `hooks.get`. Inherited hooks are read-only from the sub-tenant's perspective: writes go through the base adapter's `tenant_id` WHERE clause and are silent no-ops on cross-tenant rows.
  - Template options. The dispatcher forwards `hook.metadata` to the template function. The `account-linking` template reads `metadata.copy_user_metadata: true` to merge the secondary user's `user_metadata` into the primary's on link (primary wins on key conflicts; `app_metadata` is never copied).

  Includes the kysely migration `2026-04-29T10:00:00_hooks_metadata` adding the `metadata` column.

## 1.10.1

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

## 1.10.0

### Minor Changes

- ba03e14: Drop `dcr_allowed_integration_types` tenant flag and per-tenant allowlist check on `/connect/start`. `integration_type` is now an optional free-form label — `enable_dynamic_client_registration` alone gates the connect flow. Existing callers that pass `integration_type` continue to work; the value still flows into the IAT constraints and consent screen when supplied.

## 1.9.0

### Minor Changes

- 2578652: Allow http `return_to` on `/connect/start` for loopback hosts and tenant-allowlisted dev origins.

  `GET /connect/start` previously required `return_to` to be `https://<domain>` and rejected all `http://` schemes. That broke local-dev integrators (e.g. WordPress under `wp-env` at `http://127.0.0.1:8888`).

  The new rule:
  - HTTPS is always permitted (no behavior change).
  - HTTP is permitted iff:
    1. The host is loopback — `localhost`, `127.0.0.1`, or `[::1]` (any port). Aligned with RFC 8252 §7.3.
    2. The exact origin (scheme + host + port) appears in the new tenant flag `allow_http_return_to`.
  - `0.0.0.0` is always rejected; `localhost.<anything>` is not pattern-matched; trailing dots and case variations are normalized.
  - `domain` and `return_to` still must agree on scheme + host + port. `domain` may now be passed as a fully-qualified origin (`http://127.0.0.1:8888`); bare host[:port] continues to mean implicit `https://`.

  The consent screen at `/u2/connect/start` shows a "Local development" badge when `domain` is loopback or matches the tenant allowlist, so a user can spot a phishing attempt that claims a `localhost` callback they didn't initiate.

  A new `flags.allow_http_return_to: string[]` field is added to the tenant schema. Default `[]`. Each entry must be a fully-qualified `http://` origin with no path/query/fragment; malformed entries are rejected on write.

## 1.8.0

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

## 1.7.0

### Minor Changes

- 9145dbd: Preserve `user_id`, `audience`, and `scope` on outbox-delivered log entries. Previously, when `logMessage` was routed through the outbox (e.g., successful login via `post-user-login` hook), the `AuditEvent` → `LogInsert` transform dropped these fields: `actor.id` ignored `params.userId` in favor of only `ctx.var.user_id`, and `audience` was hardcoded to `""` because the `AuditEvent` schema lacked those fields.
  - Add optional `audience` and `scope` to `AuditEventInsert`.
  - `buildAuditEvent` now falls back `actor.id` to `params.userId`, sets `actor.type = "user"` for user-initiated events, and categorizes them as `"user_action"`.
  - `toLogInsert` maps `event.audience` and `event.scope` through to the log row.

- 9145dbd: Drop the multi-statement transaction from `refreshTokens.update`. The previous implementation ran UPDATE + SELECT + UPDATE inside `db.transaction()` to extend the parent `login_session` expiry, which on async HTTP drivers (PlanetScale, D1) meant three sequential round-trips plus BEGIN/COMMIT and held a row lock on `login_sessions` across the whole transaction — creating a hot-row hotspot when multiple refresh tokens shared a `login_id`.
  - Add optional `UpdateRefreshTokenOptions.loginSessionBump` to the adapter interface. The caller now provides `login_id` and the pre-computed new `expires_at`, so the adapter avoids a read-before-write.
  - `refreshTokens.update` issues the refresh-token and login-session UPDATEs concurrently via `Promise.all`, collapsing wall-clock latency to roughly one round-trip on async drivers. The bump is idempotent (`WHERE expires_at_ts < new`) and self-healing (next refresh re-bumps on a transient failure), so strict atomicity is not required.
  - Fix `ctx.req.header["x-real-ip"]` / `["user-agent"]` — Hono exposes `header` as a function, so bracket access has been silently writing empty strings to `device.last_ip` / `device.last_user_agent` since the grant landed. Use `ctx.req.header("x-real-ip")` and skip the `device` write entirely when IP and UA are unchanged.

## 1.6.0

### Minor Changes

- 7d9f138: Soft-revoke refresh tokens instead of hard-deleting them. Adds a `revoked_at` field to the `RefreshToken` schema, a `revokeByLoginSession(tenant_id, login_session_id, revoked_at)` adapter method, and a `refresh_tokens.revoked_at_ts` column. The logout route now issues a single bulk UPDATE (fixing a pagination bug where sessions with >100 refresh tokens were not fully revoked), and the refresh-token grant rejects revoked tokens with an `invalid_grant` error.

## 1.5.0

### Minor Changes

- 931f598: Add `GET /authorize/resume` endpoint mirroring Auth0's terminal login-session resumption point.

  Sub-flows now persist the authenticated identity onto the login session (new `auth_strategy` and `authenticated_at` columns on `login_sessions`) and 302 the browser to `/authorize/resume?state=…`. The resume endpoint owns (a) hopping back to the original authorization host when the browser is on the wrong custom domain so the session cookie lands under the right wildcard, and (b) dispatching based on the login-session state machine to the final token/code issuance or to the next MFA/continuation screen.

  The social OAuth callback is migrated as the first consumer: the old 307-POST cross-domain re-dispatch in `connectionCallback` is replaced by a plain 302 to `/authorize/resume`, and the OAuth code exchange now always runs once on whichever host the provider called back to. Subsequent PRs will migrate the password / OTP / signup / SAML sub-flows to the same pattern, after which the ad-hoc `Set-Cookie` forwarding layers in Universal Login can be removed.

## 1.4.1

### Patch Changes

- 1d15292: Hide `registration_completed_at` from management API responses and hook payloads. The field is internal — used only by the self-healing post-user-registration re-enqueue logic — and is now stripped from `auth0UserResponseSchema`, the `GET/PATCH /users/:user_id` responses, all webhook bodies (via `invokeHooks`), the outbox `target.after` payload, and the `onExecutePostLogin` / `onExecutePreUserUpdate` / `onExecutePre|PostUserDeletion` event objects.

## 1.4.0

### Minor Changes

- d84cb2f: Complete the transaction fixes

## 1.3.0

### Minor Changes

- 2f6354d: Make session lifetime cofigurable

## 1.2.0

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

## 1.1.0

### Minor Changes

- 3da602c: Trim transactions

## 1.0.0

### Major Changes

- 20d5140: Add support for dynamic code

  BREAKING CHANGE: `DataAdapters` now requires a `hookCode: HookCodeAdapter` property. Adapters implementing `DataAdapters` must provide a `hookCode` adapter with `create`, `get`, `update`, and `remove` methods for managing hook code storage. See `packages/kysely/src/hook-code/` for a reference implementation.

## 0.155.0

### Minor Changes

- a59a49b: Implement disable-sso

## 0.154.0

### Minor Changes

- fa7ce07: Updates for passkeys login

## 0.153.0

### Minor Changes

- 884e950: Update outbox

## 0.152.0

### Minor Changes

- f3b910c: Add outbox pattern

## 0.151.0

### Minor Changes

- 3e74dea: Update handling of host headers
- 022f12f: Move email and sms to adapters

## 0.150.0

### Minor Changes

- 164fe2c: Added passkeys

## 0.149.0

### Minor Changes

- 64e858a: Add mfa with logging

## 0.148.0

### Minor Changes

- 469c395: Language refactor

## 0.147.0

### Minor Changes

- 5e73f56: Remove magic strings
- 5e73f56: Replace magic strings

## 0.146.0

### Minor Changes

- 318fcf9: Update widget links
- 318fcf9: Update widget links

## 0.145.0

### Minor Changes

- 30b5be1: Add support for set_user_root_attributes

## 0.144.0

### Minor Changes

- dcbd1d7: Store the used connection on the login_session

## 0.143.0

### Minor Changes

- 39df1aa: Change url of enter-code page

## 0.142.0

### Minor Changes

- 1a72b93: Added error pages and fixed provider user id

## 0.141.0

### Minor Changes

- 3de697d: Add support for http validation of domains

## 0.140.0

### Minor Changes

- 7154fe1: Update refresh-tokens schema

## 0.139.0

### Minor Changes

- 2617efb: Update stylig for widget

## 0.138.0

### Minor Changes

- 192f480: First step in refresh tokens refactor

## 0.137.0

### Minor Changes

- 0719de4: Add username to indetifier array

## 0.136.0

### Minor Changes

- d7bcd19: Add hook templates

## 0.135.0

### Minor Changes

- 65321b7: Update for forms, flows and u2 login

## 0.134.0

### Minor Changes

- a5c1ba9: Add mfa signup

## 0.133.0

### Minor Changes

- 7adc7dc: Add the password fields to the connection entity

## 0.132.0

### Minor Changes

- 131ea43: Add more node fields

## 0.131.0

### Minor Changes

- c5935bd: Update the new widget endpoints

## 0.130.0

### Minor Changes

- ac8af37: Add custom text support

## 0.129.0

### Minor Changes

- a8e70e6: Update schemas to remove old fallbacks

## 0.128.0

### Minor Changes

- 6585906: Move universal login templates to separate adapter

## 0.127.0

### Minor Changes

- fd374a9: Set theme id
- 8150432: Replaced legacy client

## 0.126.0

### Minor Changes

- 154993d: Improve react-admin experience by clearing caches and setting cores

## 0.125.0

### Minor Changes

- 491842a: Bump packages to make sure the universal_login_templates is available

## 0.124.0

### Minor Changes

- 2af900c: Create a per user session cleanup
- 2be02f8: Add dynamic liquid templates

## 0.123.0

### Minor Changes

- 2d0a7f4: Add a auth0-conformance flag

## 0.122.0

### Minor Changes

- 9d6cfb8: Wrap adapters as part of the multi-tenant package

## 0.121.0

### Minor Changes

- 2853db0: Only show the selected connections for a client
- 967d470: Add a metadata field to roles and resource-servers

## 0.120.0

### Minor Changes

- 00d2f83: Update versions to get latest build

## 0.119.0

### Minor Changes

- 8ab8c0b: Start adding xstate

## 0.118.0

### Minor Changes

- b7bb663: Make organizations lowercase

## 0.117.0

### Minor Changes

- 8611a98: Improve the multi-tenancy setup

## 0.116.0

### Minor Changes

- 9c15354: Remove shadcn and updated widget

## 0.115.0

### Minor Changes

- f738edf: Add checkpoint pagination for organizations

## 0.114.0

### Minor Changes

- 17d73eb: Change name of organization flag and add OR support in lucence queries
- e542773: Fixes for syncing resources servers and global roles

## 0.113.0

### Minor Changes

- d967833: Add a stencil-js widget for login

## 0.112.0

### Minor Changes

- ae8553a: Add is_system to all adapters

## 0.111.0

### Minor Changes

- 906337d: Add flows support

## 0.110.0

### Minor Changes

- a108525: Add flows

## 0.109.0

### Minor Changes

- 1bec131: Add stats endpoints and activity view

## 0.108.0

### Minor Changes

- 0e906aa: Generalize the base adapter

## 0.107.0

### Minor Changes

- 212f5c6: Update the connection schema for password strength

## 0.106.0

### Minor Changes

- f37644f: Update the node types for the forms

## 0.105.0

### Minor Changes

- 40caf1a: Add support for different connections for different clients. And support sorting.

## 0.104.0

### Minor Changes

- 125dbb9: Flow updates

## 0.103.0

### Minor Changes

- b0c4421: Add oidc and icon_url
- c96d83b: Added dispaly name on connections

## 0.102.0

### Minor Changes

- 0566155: Get provider from connection
- 0566155: Remove country 3 and country name fields

## 0.101.0

### Minor Changes

- 0ffb5ca: Add support for password strength

## 0.100.0

### Minor Changes

- 3a0d8ee: Add geo info

## 0.99.0

### Minor Changes

- a3c69f0: Add support for logs with cloudflare sql

## 0.98.0

### Minor Changes

- 6067f00: Update the hook names

## 0.97.0

### Minor Changes

- Update the logs schemas

## 0.96.0

### Minor Changes

- Added invites

## 0.95.0

### Minor Changes

- Merge settings and tenants table

## 0.94.0

### Minor Changes

- Add settings endpoint

## 0.93.0

### Minor Changes

- Add new events and update chadcn layout

## 0.92.0

### Minor Changes

- Remove disable signup from legacy client

## 0.91.0

### Minor Changes

- 149ab91: Drop the old application table
- b0e9595: Add client grants

## 0.90.0

### Minor Changes

- Update to use new clients

## 0.89.0

### Minor Changes

- Create new clients table

## 0.88.0

### Minor Changes

- Changed to LegacyClient as a first step in the refactor

## 0.87.0

### Minor Changes

- Get organizations crud working like auth0

## 0.86.0

### Minor Changes

- Add users to organizations

## 0.85.0

### Minor Changes

- Added organizations

## 0.84.0

### Minor Changes

- Add cache adapter

## 0.83.0

### Minor Changes

- Add type to keys

## 0.82.0

### Minor Changes

- Add user roles

## 0.81.0

### Minor Changes

- fc8153d: Update structure and endpoints

## 0.80.0

### Minor Changes

- Add roles

## 0.79.0

### Minor Changes

- Add resource servers, rules and permissions

## 0.78.0

### Minor Changes

- Remove vendorsettings

## 0.77.0

### Minor Changes

- Add client_metadata to client type

## 0.76.0

### Minor Changes

- Update the themes entity

## 0.75.0

### Minor Changes

- Add themes endpoints

## 0.74.0

### Minor Changes

- Refactor log types

## 0.73.0

### Minor Changes

- Use countrycode from vendor settings if available

## 0.72.0

### Minor Changes

- Add text form component

## 0.71.0

### Minor Changes

- Preserve app_metadata fields during /u/check-account; guard updating app_metadata.strategy; add test.

## 0.70.0

### Minor Changes

- Added state and nonce to codes

## 0.69.0

### Minor Changes

- Add redirect_uri to codes

## 0.68.0

### Minor Changes

- Add code_challenge to codes table

## 0.67.0

### Minor Changes

## 0.66.0

### Minor Changes

- Add a login_completed flag to the login sessions

## 0.65.0

### Minor Changes

- Add a form_id property to hooks

## 0.64.0

### Minor Changes

- Add form components schemas

## 0.63.0

### Minor Changes

- Update forms schema

## 0.62.0

### Minor Changes

- Update the forms fileds

## 0.61.0

### Minor Changes

- Add forms

## 0.60.0

### Minor Changes

- Update the post users

## 0.59.0

### Minor Changes

- Separated the connections option schema

## 0.58.0

### Minor Changes

- Create sms users

## 0.57.0

### Minor Changes

- Add a otp grant flow for token

## 0.56.0

### Minor Changes

- Sms support

## 0.55.0

### Minor Changes

- Add a getByDomain function for cutsom domains and a tenant-id middleware

## 0.54.0

### Minor Changes

- Add domain verification info

## 0.53.0

### Minor Changes

- Make the cloudflare custom domains adapter use another adpater for storage

## 0.52.0

### Minor Changes

- Set the session id on login sessions

## 0.51.0

### Minor Changes

## 0.50.0

### Minor Changes

- Add an optional session refrence to login_sessions and cleanup old tables

## 0.49.0

### Minor Changes

## 0.48.0

### Minor Changes

- Get passwords can return nul

## 0.47.0

### Minor Changes

- Add custom domains table and adapter

## 0.46.0

### Minor Changes

- Handle expires at for sessions

## 0.45.0

### Minor Changes

- Update entities for sessions and refresh tokens

## 0.44.0

### Minor Changes

- Recreate the tables for sessions and refresh tokens

## 0.43.0

### Minor Changes

- make it possible to create a tenant with an id

## 0.42.0

### Minor Changes

- Update session entity

## 0.41.0

### Minor Changes

- 23c2899: Use default audience from tenant for refresh token

## 0.40.0

### Minor Changes

- Add refresh tokens to jwt

## 0.39.0

### Minor Changes

- Store refresh tokesn

## 0.38.0

### Minor Changes

- Add table for refresh tokens

## 0.37.0

### Minor Changes

- Optimized bundles

## 0.36.0

### Minor Changes

- use default listparams

## 0.35.0

### Minor Changes

- migrate connection auth
- a0a18c9: move most of authorize endpoint

## 0.34.0

### Minor Changes

- add password routes

## 0.33.0

### Minor Changes

- add sendgrid and postmark mail services
- migrate dbconnections and setup email providers

## 0.32.1

### Patch Changes

- update all build packages

## 0.32.0

### Minor Changes

- add hooks to add claims to token

## 0.31.0

### Minor Changes

- set used_at for codes

## 0.30.0

### Minor Changes

- fix incorrect imports

## 0.29.1

### Patch Changes

## 0.29.0

### Minor Changes

- add silent tokens

## 0.28.0

### Minor Changes

- switch back to native enum

## 0.27.0

### Minor Changes

- moved token types from the interfaces to the authhero package

## 0.26.0

### Minor Changes

- add ip to logins table

## 0.25.0

### Minor Changes

- added email providers and removed tickets
- Added email providers

## 0.24.0

### Minor Changes

- add code verifier to codes table

## 0.23.0

### Minor Changes

- make strategy mandatory for connections

## 0.22.1

### Patch Changes

- remove the iife build files

## 0.22.0

### Minor Changes

- Get the demo project rendering

## 0.21.0

### Minor Changes

- Added a act-as property to the auth params

## 0.20.3

### Patch Changes

- Expose the migration script for kysely and add authhero test

## 0.20.2

### Patch Changes

- Update packages

## 0.20.1

### Patch Changes

- Add prompt to login sessions

## 0.20.0

### Minor Changes

- Add ui_locales to authparams

## 0.19.0

### Minor Changes

- Add freja as connection type

## 0.18.0

### Minor Changes

- Expose app_metadata and user_metadata

## 0.17.1

### Patch Changes

- Add missing properties

## 0.17.0

### Minor Changes

- Change to use a json field for connection options

### Patch Changes

- Add more properties to connection options

## 0.16.0

### Minor Changes

- Remove old properties of connections

## 0.15.6

### Patch Changes

- Change the allowed_clients on the application to be string in kysely and array of strings in interfaces

## 0.15.5

### Patch Changes

- Changed so promptsetting uses a partial for the update

## 0.15.4

### Patch Changes

- Change order of default and optional

## 0.15.3

### Patch Changes

- Make properties with defaults optional

## 0.15.2

### Patch Changes

- Make application default to empty arrays and a nanoid for secret

## 0.15.1

### Patch Changes

- Make options optional

## 0.15.0

### Minor Changes

- Add prompt settings and update the connection entity
- Add prompt settings adapter

## 0.14.0

### Minor Changes

- Refine the jswks typs

## 0.13.0

### Minor Changes

- Remove certificate type
- Remove the certificate type and add new update method

## 0.12.0

### Minor Changes

- Updated the certificate entity

### Patch Changes

- Made certificate properties optional

## 0.11.9

### Patch Changes

- Remove the otp table

## 0.11.8

### Patch Changes

- Removed unused tables

## 0.11.7

### Patch Changes

- Add the user id to the codes entity

## 0.11.6

### Patch Changes

- Rebuilt the interfaces

## 0.11.5

### Patch Changes

- Added a connection_id property to the codes

## 0.11.4

### Patch Changes

- Add samlp specific validation for application

## 0.11.3

### Patch Changes

- Simplify client

## 0.11.2

### Patch Changes

- Refactor applications and clients

## 0.11.1

### Patch Changes

- Update the application types

## 0.11.0

### Minor Changes

- Add the addons property

### Patch Changes

- Update the applications schema to handle addOns

## 0.10.5

### Patch Changes

- Added pre-user-signup hook type

## 0.10.4

### Patch Changes

- Add more log types

## 0.10.3

### Patch Changes

- Handle boolean values

## 0.10.2

### Patch Changes

- Fix typo in property

## 0.10.1

### Patch Changes

- Add properties to hooks

## 0.10.0

### Minor Changes

- Updated the types for logins and fixed the packaging for authhero

## 0.9.2

### Patch Changes

- Fix plural on the logins adapter

## 0.9.1

### Patch Changes

- Centralized all codes to the codes table and added a new logins table for the login sessions. The old tables will be removed in the next update

## 0.9.0

### Minor Changes

- Added themes and changed primary key for sessions

## 0.8.0

### Minor Changes

- Moved bcrypt out of adapter

## 0.7.0

### Minor Changes

- Updated the builds and d.ts files

## 0.6.0

### Minor Changes

- Added a package for kysely

## 0.5.3

### Patch Changes

- Change the otp to be code or link

## 0.5.2

### Patch Changes

- 3625688: Build client adapters

## 0.5.1

### Patch Changes

- Add plural s to clients

## 0.5.0

### Minor Changes

- Add a temporary client adapter until we can pass the tenant_id

## 0.4.0

### Minor Changes

- Update the adapters
- Update the OTP entity to not include the client_id and tenant_id

## 0.3.1

### Patch Changes

- Created a new build for the adapters

## 0.3.0

### Minor Changes

- Updated the adapter for otps

## 0.2.2

### Patch Changes

- Missed doing a manula build

## 0.2.1

### Patch Changes

- Added missing exports, updated readme

## 0.2.0

### Minor Changes

- Update the Session and UniversalLoginSession adapter

## 0.1.3

### Patch Changes

- Add typescritpt types

## 0.1.2

### Patch Changes

- Update package json with correct path to artefacts

## 0.1.1

### Patch Changes

- Fixed the npm publishing so it's only including the dist folder

## 0.1.0

### Minor Changes

- Added package for apapter interfaces
