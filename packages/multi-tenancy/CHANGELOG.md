# @authhero/multi-tenancy

## 15.21.0

### Minor Changes

- 8369a61: Config sync can encrypt secrets with the recipient tenant's own key. That key also opens the secrets the tenant inherits, so keep it away from the tenant's operators.
  - `createDispatchSyncConfig` and `createDispatchSyncDefaults` take `recipientEncryption`, with a function that returns the tenant's key and the key ring that opens the stored secrets. A sync sends nothing when the tenant has no key or a secret cannot be opened, and never falls back to a shared key.
  - `initMultiTenant` takes `recipientKeyId`. Pass it together with `recipientEncryption`, so the sync status computes the same hash. If it fails or returns no id for a tenant, a rollout syncs that tenant in its last wave, so it does not hold up the others, and `reconcileConfigDrift` counts it in `failedLookups`. A new key id makes the next sync write the secrets again.
  - `createWfpTenantApp` takes `encryptionKeys`: the tenant's own keys by id, and which one to write with. A new key can be read with before it is used for writing. The worker refuses an encrypted push with a secret that is not under one of these keys.
  - `applyResolvedConfigBlock` takes `ownKeyIds`, and `assertEncryptedForRecipient` does the same check, for hosts with a receiver of their own.
  - A resource server's `signing_secret` is left out of encrypted pushes. A value the worker already has is kept.
  - `@authhero/cloudflare-adapter` accepts `authhero` 10 as a peer, which `@authhero/multi-tenancy` requires.
  - Hosts on `authhero` 9 with `@authhero/multi-tenancy` 15.6 to 15.18 cannot install this version of `@authhero/cloudflare-adapter`, because its peer range now starts at `@authhero/multi-tenancy` 15.21, which needs `authhero` 10.10 or later. Upgrade `authhero` and `@authhero/multi-tenancy` together with it.
  - `authhero` exports `mapSecretFields`, which applies a function to the secret fields of a config row.

  Nothing changes without these options. Upgrade the tenant workers before you set `recipientEncryption`: an older worker answers `404` and nothing is written.

### Patch Changes

- 558220c: Add descriptions and keywords to the npm packages, and point links at `www.authhero.net` and `docs.authhero.net`. The READMEs of the AGPL-3.0 packages no longer say MIT.
- 00a22b0: `GET /api/v2/users/{user_id}/logs` validates `q` and answers 400 for unsupported input, such as `OR` or a filter on `user_id`.

  Values placed in internal `q` filters are escaped.

  With the database adapters, parentheses and a leading minus on a bare term, as in `Anna (Work)` or `-jane`, now answer 400. Put such text in quotes to search for it: `"Anna (Work)"`.

- 772474d: Add `createUserDataEncryption`, which seals and opens personal data with a key per user and purpose (#1979). Keys are stored only wrapped, under key-encryption keys from a provider. `createTenantKeyEncryptionKeys(ENCRYPTION_KEY)` is a ready-made one that derives a key per tenant from the existing `ENCRYPTION_KEY`. Replacing `ENCRYPTION_KEY` then requires that the user keys are wrapped again before the old value is dropped.

  **Breaking for code that calls or implements `ErasureStorage`:** every user key now has a random `key_id`. `keys.insertFirst` requires it, and `keys.get` takes it instead of the version. Nothing else in these two packages changes incompatibly. The drizzle migration `0038_user_key_ids` adds the column and a unique index to `user_keys`.

  It is not used by AuthHero yet: no login, event or archive is encrypted, and nothing changes unless a host calls it.

  `@authhero/multi-tenancy` accepts `@authhero/adapter-interfaces` 5.x as well as 4.x.

- Updated dependencies [00a22b0]
- Updated dependencies [5ce38e2]
- Updated dependencies [39d1bf9]
- Updated dependencies [00a22b0]
- Updated dependencies [f1301e2]
- Updated dependencies [de5fdcd]
- Updated dependencies [91c6781]
- Updated dependencies [558220c]
- Updated dependencies [7e75666]
- Updated dependencies [91c6781]
- Updated dependencies [00a22b0]
- Updated dependencies [8369a61]
- Updated dependencies [411313f]
- Updated dependencies [bbf57bc]
- Updated dependencies [00a22b0]
- Updated dependencies [772474d]
- Updated dependencies [5e11e26]
- Updated dependencies [7e75666]
  - @authhero/adapter-interfaces@5.0.0
  - authhero@10.10.0

## 15.20.0

### Minor Changes

- e812514: Choose a tenant's Management API rate limit tier in the admin UI, on its Operations page.
  - List your tiers in the new `initMultiTenant` option `managementApiRateLimitTiers`, e.g. `["standard"]`. `GET /tenants/deployment-options` returns them as `management_api_rate_limit_tiers`. Without it the setting is hidden, unless the tenant already has a tier.
  - Only operators with `update:tenants` on the control plane see it.
  - For a tenant with its own Worker, saving also starts the operation that delivers the tier: a sync for a synced tenant, a redeploy for any other.

## 15.19.0

### Minor Changes

- 66c0724: Add per-tenant rate limits for the Management API.
  - A tenant's new `management_api_rate_limit` field names a tier, such as `standard`. The tier's limits come from the `rateLimit` adapter, in the scopes `management-api:{tier}:read`, `:write` and `:heavy` (exports and imports).
  - **Nothing changes until you set it.** A tenant without a tier, or a deployment without a `rateLimit` adapter, is not limited.
  - Only the control plane can set or change the tier, with `PATCH /tenants/{id}` or `tenantDefaults`. Control-plane callers are not limited.
  - A refused request gets a `429` with `Retry-After` and writes no `fapi` log entry.
  - The Management API now exposes `Retry-After` to browsers through CORS.

  Apply the migration before deploying: `0037_tenant_management_api_rate_limit` for drizzle, `2026-12-28T12:00:00_tenant_management_api_rate_limit` for kysely.

- ce6c8cc: Management API rate limits for tenants with their own Worker (`deployment_type: "wfp"`).
  - `createCloudflareWfpD1Provisioner` takes `managementApiRateLimits`, with limits per tier and group. They become rate limit bindings on every tenant Worker, and `createWfpTenantApp` uses them without more setup. Without the option nothing changes.
  - A Worker gets its bindings when its script is uploaded, so upgrade existing tenants after adding or changing a limit.
  - The tier is written to the tenant's own database when it is provisioned, and by every `sync-defaults` operation. The control plane's value replaces the tenant's, and an unset tier clears it.
  - Changing the tier does not start a sync, and does not show as drift. Run a `sync-defaults` operation after changing it.
  - Upgrade both packages together, and redeploy the tenant Workers. An older tenant Worker ignores the tier.

- 213e796: The defaults sync now removes the copies of control plane hooks that were deleted or are no longer shared. Until now it only added and updated rows, so in a tenant with its own database such a hook kept running, with its stored secrets.

  This covers the copies the defaults sync wrote. A tenant that also ran "Sync config" (`sync-defaults` with a resolved parent chain) has a second copy of the hook under its own id. That copy keeps running, with its secrets, until you run "Sync config" with "Remove unshared" (`prune`) for the tenant.

  After a sync that wrote every hook and its code, the copies the control plane no longer sends are disabled and removed, together with the actions and hook code only they ran. Code is also removed when its action was deleted under the hook, or when the hook moved to other code. The result has a new `withdrawnHooks` field with the counts, or the reason nothing was removed.

  Copies are removed only when the payload carries the new `hookSet`, which lists the shared hooks and code and says when they were read. A payload from an older control plane, one without hooks, or one that does not match its `hookSet` removes nothing. The hooks of a payload older than the last one applied are ignored, and an older sync that is still running stops when a newer one starts. The time is stored in `config_synced_at` of the control plane's row in the tenant's database.

  The tenant's own rows are not touched, and no other entity is removed.

  To get the effect, upgrade both the control plane and the tenant workers, in any order, and run the defaults sync once for each tenant. For tenants that also ran "Sync config", run that with "Remove unshared" as well. The target of a defaults sync must be the tenant's own database, never the control plane's.

### Patch Changes

- 52b586b: Stop returning and logging the tenant setting `mfa.twilio.auth_token` in clear text.
  - The tenant endpoints return `********` in its place, as the Guardian Twilio endpoint already did. A tenant export that includes credentials still contains the token. Code that read the token from `GET /tenants/settings` or `GET /tenants` no longer gets it.
  - A tenant write that leaves the token out, blank or as `********` keeps the stored one, so saving a whole tenant record back is safe. The Guardian Twilio endpoint now trims the token too, so whitespace alone no longer replaces it.
  - Audit events redact `auth_token`, and `twilio_token` as well.
  - `@authhero/multi-tenancy` now requires `authhero` 10.8.1 or later as a peer.
  - The admin UI shows the masked token as an empty field with a "Leave blank to keep the current value" hint.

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
- Updated dependencies [20b5b46]
- Updated dependencies [adf2fac]
- Updated dependencies [66c0724]
- Updated dependencies [ce6c8cc]
- Updated dependencies [52b586b]
- Updated dependencies [20074df]
- Updated dependencies [561c911]
- Updated dependencies [f19df6a]
  - @authhero/adapter-interfaces@4.50.0
  - authhero@10.9.0

## 15.18.0

### Minor Changes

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

### Patch Changes

- 0abfa4a: Code hooks that a tenant inherits from the control plane at read time now run. Their code and secrets were looked up in the tenant itself, where they don't exist, so the hook was listed but did nothing.
  - The code and secrets of an inherited hook are loaded from the control plane, for every trigger. The event, the API calls, the logs and the execution record stay in the tenant. A tenant's own hook can only run the tenant's own code, whatever `code_id` it is created with.
  - User writes made through the management API run inherited code hooks as well.
  - The control-plane defaults projection copies the actions and hook code that inheritable hooks run into a Workers for Platforms tenant's database, with their secrets encrypted under the control-plane key. Sync the defaults again to bring them to tenants that already exist.

  Before you upgrade, check which code hooks the control plane shares with its tenants: they start running for every tenant that inherits at read time.

- Updated dependencies [e827663]
- Updated dependencies [0abfa4a]
- Updated dependencies [0abfa4a]
  - authhero@10.8.0
  - @authhero/adapter-interfaces@4.49.0

## 15.17.2

### Patch Changes

- 6293848: The synced-entity guard no longer applies to the control plane tenant itself. A control-plane connection or role carrying `is_system: true` could not be edited on the very tenant that owns it (403 "This connection is a system resource and cannot be modified"). `createProtectSyncedMiddleware` takes an optional `controlPlaneTenantId`, which `initMultiTenant` now passes.
- Updated dependencies [82bfb70]
- Updated dependencies [0cb35a1]
- Updated dependencies [fb0d5d7]
- Updated dependencies [6cf5982]
  - authhero@10.3.0

## 15.17.1

### Patch Changes

- 3a5654f: Require the accounts of a domain to sign in through the company's Google Workspace connection. Off by default: list the domains in `options.enforced_domains` on the `google-apps` connection. The Google button then lets users choose an account and sends a Workspace account to its connection, and every other way into a protected account is refused, also through linked identities, existing sessions and refresh tokens. See the docs page "Google Workspace Enforcement" for what happens to existing sessions when you turn it on.
- bad3ac4: Let plus-addresses (`user+tag@example.com`) skip Home Realm Discovery for a connection, so that they continue with the application's normal login steps. Off by default: set `options.hrd_skip_plus_addresses: true` on the connection. Domains with an enforced Google Workspace sign-in ignore the option.
- Updated dependencies [3a5654f]
- Updated dependencies [bad3ac4]
  - authhero@10.2.0
  - @authhero/adapter-interfaces@4.45.0

## 15.17.0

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

### Patch Changes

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

- Updated dependencies [77a1340]
- Updated dependencies [1e64f3f]
- Updated dependencies [516e2f7]
  - authhero@10.0.0
  - @authhero/adapter-interfaces@4.43.0

## 15.16.0

### Minor Changes

- 0c40e39: Add `syncManagementApi`, which brings the Management API of an existing installation up to date after an upgrade.

  New Management API scopes never reached installations that already existed: `seed()` skipped the resource server and the admin role when they were there, so new endpoints answered `Insufficient scope`. Call the sync right after the database migrations:

  ```ts
  await migrateToLatest(db);
  await syncManagementApi(createAdapters(db), { tenantId: "control_plane" });
  ```

  It adds missing scopes to the `urn:authhero:management` resource server and grants the new ones to the `Tenant Admin` role. Nothing is removed, sensitive scopes are reported instead of granted, and a permission that was removed from the role is not granted again. Running it again changes nothing. Users have to log in again to get the new permissions.
  - `seed()` runs the sync when the Management API already exists.
  - Creating a tenant no longer gives an existing `Tenant Admin` role every management scope. It runs the same sync, so sensitive scopes and scopes you removed stay off the role. Granting the self-service `Tenant Creator` role runs the sync too, instead of adding only its own three scopes to the Management API.
  - `create-authhero`: the `local` template's `migrate` script includes the sync, and the Cloudflare templates have `sync:local` and `sync:remote`. The seed helper waits for wrangler to report its URL before it seeds, and `seed:remote` uses `wrangler.local.toml`.

### Patch Changes

- b7f5fff: Management API alignment with Auth0 for write-only fields and partial updates:
  - Proxy routes return `password_hint` for a `basic_auth` handler's password and `request_hint` for a `headers` handler's request header values instead of the values, also in the failed-events listing. A write keeps a stored value it leaves out or sends blank, a write that changes the upstream must send kept request header values again (400 `invalid_body`), and so must a write whose handlers of a type no longer match the stored ones one-to-one.
  - A connection PATCH that keeps a stored `client_secret`, `app_secret`, `twilio_token` or `configuration.client_secret` while changing a field that decides where it is sent (endpoints, issuer, domain, Microsoft tenant, Twilio account, strategy) must send the secret again (400 `invalid_body`). The admin connection form marks the secret field when this happens.
  - PATCH routes for connections, the email provider, email templates, flows, hooks, migration sources, organizations and their enabled connections, prompts, proxy routes and resource servers only write the fields in the request, so schema defaults no longer reset stored values.
  - `PATCH /connections/{id}/clients` skips platform-managed clients, as `PATCH /clients/{id}/connections` does.
  - Multi-tenancy: a role's permissions and an action's deploys follow the lock of a system or synced entity. A tenant keeps enabling its own clients on inherited connections.

- 8bd57e1: Extend the protection of inherited connections to their SCIM settings: for a system connection, and for a connection whose parent tenant allows no changes, creating, updating or deleting its SCIM configuration and tokens is refused. Reading them is still allowed.
- Updated dependencies [0c40e39]
- Updated dependencies [e51d2ec]
- Updated dependencies [e1984fc]
- Updated dependencies [c3f0117]
- Updated dependencies [b7f5fff]
- Updated dependencies [8bd57e1]
- Updated dependencies [f9974be]
- Updated dependencies [0c40e39]
- Updated dependencies [e0f58a5]
- Updated dependencies [9b234e2]
- Updated dependencies [ce24906]
- Updated dependencies [713a9fb]
  - @authhero/adapter-interfaces@4.42.0
  - authhero@9.48.0

## 15.15.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [c6c04d7]
- Updated dependencies [9e7ed9b]
- Updated dependencies [5445b5c]
- Updated dependencies [f338992]
- Updated dependencies [f338992]
- Updated dependencies [e1cbf00]
- Updated dependencies [6f4662b]
- Updated dependencies [aa02e66]
  - authhero@9.45.0
  - @authhero/adapter-interfaces@4.39.0

## 15.14.0

### Minor Changes

- e4f78ea: Choose the universal login per tenant. The new tenant flag `flags.universal_login_version` (`"2"` → `/u2`, `"1"` or unset → `/u`) sets the default for a tenant's applications, and `client_metadata.universal_login_version` (`"2"` or `"1"`) still overrides it per application. Unset tenants behave as before, so no data migration is needed. New tenants created by `seed` or the multi-tenancy `POST /tenants` get `"2"`. Adds a `login-migration` CLI (`count`, `check`, `flip`, `rollback`) for moving tenants to `/u2`. `CreateTenantParams` now accepts `flags`, and the DynamoDB adapter stores flags passed on create (it dropped them before, including flags from multi-tenancy `tenantDefaults`).

### Patch Changes

- Updated dependencies [9a92e84]
- Updated dependencies [12746a2]
- Updated dependencies [b6c7fe7]
- Updated dependencies [5b0c6b8]
- Updated dependencies [0a7eb4f]
- Updated dependencies [e4f78ea]
  - authhero@9.42.0
  - @authhero/adapter-interfaces@4.37.0

## 15.13.2

### Patch Changes

- a94f12c: Replace the `pre-account-action` trigger with a generic `pre-screen` trigger (AuthHero extension; Auth0 has no pre-login trigger).

  `pre-screen` runs before every universal-login screen is shown (`event.transaction.phase: "render"`) and when it is submitted (`"submit"`), on all u2 screens and the classic `/u` pages that have the same screen, including the login screens (identifier, password, passwordless code, signup), password reset, MFA, consent and the account pages. Screens are named with Auth0's Universal Login vocabulary (`login-id`, `login-password`, `reset-password-request`, `mfa-otp-challenge`, ...) plus AuthHero-only names for the account, connect and self-service screens. Actions can continue, `api.redirect.sendUserTo(url, { query })` or `api.access.deny(reason)`. A binding picks its screens in `metadata.screens` (empty = all); render fails open unless the binding sets `metadata.fail_closed`, submit always fails closed. The config callback is `onExecutePreScreen`.

  **Removed:** the `pre-account-action` trigger, the `onExecutePreAccountAction` config callback and their types. No tenant used it. The management API now refuses `pre-account-action` with a 400; hooks still stored with it are ignored, and tenant imports and multi-tenancy syncs skip them with a log line. Its operation names live on as `event.operation` in the submit phase.

  Replacing a trigger's bindings (`PATCH /actions/triggers/{id}/bindings`) now keeps the hook `metadata` of actions that stay bound, so screen filters and custom-provider message types survive a reorder.

- Updated dependencies [546f80d]
- Updated dependencies [ca127df]
- Updated dependencies [cbf9117]
- Updated dependencies [e269dcd]
- Updated dependencies [a94f12c]
- Updated dependencies [04fc344]
- Updated dependencies [4c3426f]
- Updated dependencies [2f802fa]
- Updated dependencies [4c3426f]
  - authhero@9.40.0
  - @authhero/adapter-interfaces@4.35.0

## 15.13.1

### Patch Changes

- d1486b7: `tenantDefaults` now also reach tenants with their own database (`deployment_type: "wfp"`). The provisioning seed that creates the tenant's own row in its database carries the tenant's settings (sessions, MFA, attack protection, flags, sender and so on) from its row on the control plane, through an allowlist. The control plane's own seeded row stays minimal, identity and deployment fields are not copied, the Twilio `auth_token` is stripped, and an existing row is never overwritten.

## 15.13.0

### Minor Changes

- 7e13f47: Copy-once defaults for new tenants (#1753). A new `tenantDefaults` option on `setupMultiTenancy` and `initMultiTenant` sets the tenant row's own settings (MFA, attack protection, flags, sessions and so on) when a tenant is created. They are the tenant's own afterwards: a change to the defaults does not reach existing tenants, the tenant can change every value, and a value in the create request wins. It can be a function, so a plan can decide the values later. Unset changes nothing.

### Patch Changes

- 1784005: A new tenant with its own database gets its default client in that database. `createWfpTenantApp` now runs `provisionDefaultClients` at the end of `/internal/sync-defaults` (needs `TENANT_ID` in the Worker's environment), through the adapter that encrypts the client secret, and skips the Management API client. `initMultiTenant` no longer runs the tenant `afterCreate` sync of the control plane's resource servers and roles for a `wfp` tenant when `databaseIsolation.onProvision` is set. With the default `getAdapters` that sync wrote them to the control plane's own database under the tenant's id, where nothing reads them; a `shared` tenant keeps it.
- Updated dependencies [b0cb2c3]
- Updated dependencies [a6e447d]
- Updated dependencies [9c185ad]
  - @authhero/adapter-interfaces@4.30.0
  - authhero@9.35.0

## 15.12.0

### Minor Changes

- 5d51b37: Show a user their own tenant-creation limit. `GET /tenants/creation-limit` returns `{ key, used, limit, source }` for the caller (`limit: null` is unlimited; `source` is `override`, `default` or `none`). The admin shows "2 of 3 tenants used" next to Create in the tenants list and in the create form, and says so when the limit is reached.

## 15.11.0

### Minor Changes

- 5d57aa2: Add `tenantCreationLimits` to `initMultiTenant` to cap how many tenants a non-operator can create. `perUser` (a number, `null` for unlimited, or a function of the user) refuses `POST /tenants` with `403` once the caller owns that many tenants, and a user with a tenant still `pending` cannot create another (`blockWhilePending`, on by default). An operator can raise or lift the limit for one user with `app_metadata.tenant_limit` (a number or `"unlimited"`). Callers holding `delete:tenants`, `admin:organizations`, `create:tenant_operations` or `create:rollouts` are exempt. If the counts cannot be read the request is refused with `503`. Unset, behaviour is unchanged.

## 15.10.1

### Patch Changes

- a25eec1: Require `authhero` ^9.33.0 as a peer dependency. The tenant creator and owner roles rely on two things in authhero: an organization-scoped token is bound to the tenant its organization names (9.32.0), and the tenant operations routes check which tenant the caller may reach and know the `retry:tenant_provisioning` scope (9.33.0). With an older authhero a self-service creator's token is not bound to its tenant, and `read:tenant_operations` shows every tenant's operations. Upgrade `authhero` and `@authhero/multi-tenancy` together.
- Updated dependencies [87f2e7a]
- Updated dependencies [1bdd870]
  - authhero@9.34.0
  - @authhero/adapter-interfaces@4.29.0

## 15.10.0

### Minor Changes

- 006428a: Fix the creator of a new tenant getting no role in it when the host uses `initMultiTenant`, and stop giving self-service creators every management scope.
  - `initMultiTenant` now creates the "Tenant Admin" role and assigns it to the creator in the tenant's organization. It was only created when `accessControl.issuer` was set, and `initMultiTenant` never set it, so the creator became a member of the organization with no role. `setupMultiTenancy` keeps its rule; set `accessControl.provisionRoles: true` to opt in there.
  - An existing role is topped up on the next tenant creation with scopes added to the Management API since it was created (permissions an operator added are kept), instead of being returned as it was.
  - New "Tenant Owner" role (`ownerRoleName`): every management scope except `create:tenants`, `delete:tenants`, `admin:organizations`, `access:all_organizations`, the rollout scopes and the tenant-operation scopes. A creator gets Tenant Admin only if they already hold the operator scopes globally (`create:tenants`, `delete:tenants`, the rollout scopes and the tenant-operation scopes), so the role in the organization never grants more than they had; everyone else gets Tenant Owner, including a self-service creator and a creator who has only `create:tenants`. This changes what a creator who does not hold those scopes gets compared to before, when everyone got Tenant Admin (on the `issuer` path). Existing creators keep the role they have.
  - A test freezes the owner role's scope list, so a newly added management scope has to be placed on purpose.

  Closes #1719.

- 829e519: The tenant operations routes on the control plane now check which tenant the caller may reach. Before, any control-plane token with `read:tenant_operations` could read the operations of every tenant, and one with `create:tenant_operations` could enqueue any kind of operation on any tenant.

  Operators still reach every tenant: machine tokens and callers holding `create:tenant_operations`, `create:rollouts` or `admin:organizations`, as long as the token is not scoped to an organization (an organization-scoped token carries its organization role's permissions, which the stock Tenant Admin role fills with every management scope). Everyone else reaches only the tenants whose organization they belong to, the rule `GET /tenants` already uses. A tenant they cannot reach answers `404` on `GET /tenants/{id}/operations` and `GET /operations/{id}`, and on `POST /tenants/{id}/operations`.

  New scope `retry:tenant_provisioning` (added to the seeded Management API scopes): on its own it only allows `{ "kind": "upgrade" }` on a reachable tenant whose `provisioning_state` is `failed`, and any other kind or state is `403`; a second retry while an `upgrade` for the tenant is `pending` or `running` is `409`. `create:tenant_operations` stays the operator scope. The admin's setup page offers Retry to users with either scope. Resource servers seeded before this scope existed need it added; `selfServiceSignup` adds it for you.

  `selfServiceSignup` now also gives the `Tenant Creator` role `read:tenant_operations` and `retry:tenant_provisioning`, so a new user sees the steps and failure reason of their own tenant's provisioning and can retry it. It also adds those scopes to the Management API resource server if it does not define them. **Upgrade authhero and `@authhero/multi-tenancy` together**: an authhero without the reach check would let any holder of `read:tenant_operations` read every tenant's operations.

  Closes #1720.

### Patch Changes

- Updated dependencies [829e519]
  - authhero@9.33.0

## 15.9.0

### Minor Changes

- fd986c0: Bind an organization-scoped control-plane token to the tenant its organization names. Such a token carries the permissions of that organization's roles, and on the control plane an organization is a tenant, but the management API let it act on any tenant by naming it in `tenant-id`, including the control plane itself. A member of one tenant's organization who held a role with `update:users` or `update:roles` could change the control plane's users and roles and make themselves an operator, and any Tenant Admin could manage other tenants' users and clients.

  The management API now answers `403` when the token's tenant is the control plane, the token carries an organization (`org_name`, or `org_id`, resolved to the organization's name on the control plane) and the request's tenant is not that tenant. The match ignores case. An `org_id` that names no organization is refused, and a failing organization lookup is a `500`.

  The tenants router in the control plane's own context stays reachable (`/tenants`, `/tenants/{id}` and what hangs off it), since it checks access per organization itself. `/tenants/settings`, `/tenants/{id}/operations` and `/tenants/{id}/config-sync` are not exempt: the first acts on the tenant the request is in, the others do no per-organization check. Tokens without an organization claim, and tokens issued by a child tenant, are not affected. A caller who needs to work on the control plane or across tenants has to use a token that is not scoped to an organization.

  Deleting a tenant with an organization-scoped token no longer falls back to the user's membership of the target organization: an organization-scoped token can now delete only the tenant its own organization names. A token that carries only `org_id` has its organization's name resolved, so it can still delete its own tenant. `/tenants/{id}/operations` and `/tenants/{id}/config-sync` are no longer exempt from the binding in the control plane's context.

  `GET /tenants` now treats a token that carries only `org_name` as organization-scoped, like one with `org_id`. Before, a name-only organization token holding `admin:organizations` received every tenant; it now gets only the tenants of the organizations it belongs to.

  An organization that cannot be resolved (an `org_id` that names no organization) is now refused on the tenants router too, not only elsewhere.

- e2cb332: Add `selfServiceSignup` to `initMultiTenant`, so people who sign up on the control plane can create their own tenant. Once a user's email is verified they get a global role, `Tenant Creator` by default (rename it with `selfServiceSignup: { roleName }`), that carries only `create:tenants` on the Management API. Never `read:tenants`, `delete:tenants` or `admin:organizations`.

  Users who arrive verified (social, passwordless) get it at registration, password sign-ups when they verify. Only the control plane tenant is affected, existing users are not backfilled, and it is off by default. It runs through `onExecutePostUserRegistration` and `onExecutePostUserUpdate` ahead of your own hooks, and it needs `controlPlane` to be set. The role is created on first use and `create:tenants` is added to an existing role if missing; other permissions on it are kept. `createSelfServiceSignupHooks` is exported for hosts that wire hooks themselves.

  Closes #1717.

### Patch Changes

- Updated dependencies [fd986c0]
- Updated dependencies [488ee5a]
- Updated dependencies [a6c737d]
- Updated dependencies [bde32b7]
- Updated dependencies [940c435]
- Updated dependencies [087b9ba]
  - authhero@9.32.0
  - @authhero/adapter-interfaces@4.28.0

## 15.8.0

### Minor Changes

- 57667a9: Guide a user from no tenants to a ready tenant (issue #1712). The tenants view shows an empty state instead of an empty table: with `create:tenants` it welcomes the user and offers to create the first tenant, without it it says who can give access. What the screens offer now follows the `permissions` claim of the user's token, so Create, Rollouts and Retry are only shown to users who may use them, and the tenant settings are no longer requested (and retried) without `read:tenants`. The create form lowercases the id as it is typed and checks it as a DNS label, shows the server's refusal on the id field, shows the tenant's hostname when the server sends one, and hides "Parent tenant" when there is nothing to inherit from. A created tenant opens on a setup page that follows its provisioning, shows the steps and the provisioner's error only to users who may read operations, offers a retry on failure to users who may start one, and opens the tenant once it answers. Until the user has a tenant they can open, the layout leaves out the sidebar, the tenant switcher, search and refresh, and the tenants list takes a user whose only tenants are being set up (or failed) to the setup page. A new tenant's dashboard shows a getting-started checklist (an application of its own, a first login, a user, its own branding), worked out from what the tenant has; the card goes away once every step is done, or when dismissed.

  `initMultiTenant` accepts `tenantHostTemplate` (for example `"{id}.auth.example.com"`), served as `tenant_host_template` by `GET /tenants/deployment-options`.

  `GET /tenants` with a search (`q`) for an organization-scoped user now searches every tenant they can access and pages the matches. It used to page their memberships first, so only one page of them was searched, and it combined the search with the tenant ids in a query not every adapter could parse. A search that matches more than 10,000 tenants is refused with 400 rather than answered in part.

### Patch Changes

- Updated dependencies [fb6746b]
  - authhero@9.31.0
  - @authhero/adapter-interfaces@4.27.0

## 15.7.1

### Patch Changes

- 3a21229: `POST /tenants` requires the `create:tenants` scope. Before, it declared no scope, so any valid management token could create a tenant, while updating and deleting tenants already required `update:tenants` and `delete:tenants`. Under AuthHero's management API, a token without the scope now gets 403 before the `beforeCreate` hook or provisioning runs. A host that mounts `createMultiTenancy()` or `setupMultiTenancy().app` in its own app does not get that check: it has to authenticate the caller and enforce the declared scopes itself. Grant `create:tenants` to the users or clients that create tenants: a self-service flow that lets any signed-in user create a tenant needs it in their roles.

  `GET /tenants` still declares no scope. When a control-plane tenant is configured, it lists only the tenants whose organizations the caller belongs to, unless the caller has a global `admin:organizations` permission. Without a control-plane tenant it lists every tenant. `read:tenants` stays required on the other read routes (`GET /tenants/settings` and the config-sync routes).

## 15.7.0

### Minor Changes

- 8345e52: Let a cluster limit which deployment types new tenants may use. `initMultiTenant({ deploymentTypes: { allowed: ["wfp"] } })` makes `POST /tenants` default to `wfp` (with its own D1), refuses `shared`, and stops `PATCH /tenants/settings` from moving a tenant onto a type the cluster can't host. The new `GET /tenants/deployment-options` endpoint tells the admin UI which types to offer; with a single type the choice is hidden. Without the option both types stay available and `shared` remains the default.

## 15.6.1

### Patch Changes

- 7fca267: `initMultiTenant` accepts `databaseIsolation` and passes it to its provisioning hooks, so `onProvision` and `onDeprovision` run when a tenant is created or deleted. Before, the option was not part of its config and was never read.
- af55620: `POST /tenants` refuses an id that differs from an existing tenant's only in letter case (409). An organization name reaches a token in lowercase and is matched against the tenant id ignoring case, so two such tenants cannot be told apart by their members' tokens: a member of `ACME` would also pass for `acme`. An identical id is still refused by the adapter as before, and existing tenants are not touched.
- Updated dependencies [44293e2]
  - authhero@9.30.0

## 15.6.0

### Minor Changes

- 2207af4: The `sync-defaults` operation now carries the control plane's public signing keys to a WFP tenant, next to the resolved config block. A tenant that never got the provisioning seed (one onboarded by hand), or has not seen a key rotation, can verify control-plane tokens after the next sync, and a rotated key no longer needs a re-seed. The keys are outside the block and its hash, so drift status is unchanged; the receiver adds missing keys by `kid` and a dry run writes nothing. A push without keys, from an older control plane, still works. `@authhero/multi-tenancy` exports `buildControlPlaneSigningKeys` and `applyControlPlaneSigningKeys` for hosts that wire their own transport.
- 6897384: `PATCH /tenants/{id}` changes a tenant's `config_sync` mode and parent on the control plane, by id. It is for control-plane callers only (organization-scoped tokens get `403`) and writes only the fields the body names. Until now the mode could only be changed through `PATCH /tenants/settings`, which acts on the tenant named by the request.

  With `tenantDispatch`, a request for a tenant that runs in its own worker is forwarded to that worker, and `/tenants/settings` is the tenant's own and still is. The control plane's tenant records (the list, `/tenants/{id}`, config-sync status, operations) are not in the tenant's database, so `ManagementApiExtension` has a new `controlPlane` flag, which `@authhero/multi-tenancy` sets on `/tenants`: those requests are now served by the control plane even when the `tenant-id` header names a `wfp` tenant. Both packages are needed for this: with an older `authhero`, the flag is ignored and the request is still forwarded.

### Patch Changes

- Updated dependencies [0c5d015]
- Updated dependencies
- Updated dependencies [34f2ecd]
- Updated dependencies [08f89af]
- Updated dependencies [2207af4]
- Updated dependencies [e38186d]
- Updated dependencies [6897384]
- Updated dependencies [254f94f]
  - authhero@9.29.0
  - @authhero/adapter-interfaces@4.26.0

## 15.5.0

### Minor Changes

- 5283b2c: Add an optional `storedDataAdapter` to `initMultiTenant`: the same data adapter as `dataAdapter`, but the layer that returns secrets as stored (ciphertext). A sync copies secrets as stored, so the block it pushes to a tenant, and the hash of that block, are computed over ciphertext. The sync status (`expected_hash` and `drifted`), `GET /tenants/{id}/config-sync/verify`, the fleet rollouts and the in-process sync read through `dataAdapter`, and when that layer decrypts they hash plaintext instead. The two never agreed, so a control plane that encrypts at rest and pushes to tenants with their own database showed every tenant as drifted even though `verify` passed. Pass the layer the `syncDefaults` transport reads through as `storedDataAdapter`. It is used only to build and hash config blocks and for the in-process sync; requests are still served through `dataAdapter`. Without it the behaviour is unchanged.

## 15.4.2

### Patch Changes

- 278a5ea: Fix `PATCH /api/v2/tenants/settings` resetting `deployment_type` to `shared` and `provisioning_state` to `ready` whenever the body omitted them, and the same for the defaults nested in `mfa`: a body that patched one factor also switched the MFA policy and every other factor off. The PATCH body now applies only the keys present (new `tenantPatchSchema`); create defaults are unchanged.
- Updated dependencies [7aaaeae]
- Updated dependencies [278a5ea]
  - authhero@9.28.3
  - @authhero/adapter-interfaces@4.25.1

## 15.4.1

### Patch Changes

- 85d4aa6: - Admin: only verify an Action before saving when the server enforces verification (`verification_required`), and treat a server without the generation route (authhero before 9.28) as having no generation options instead of blocking saves or showing an error.
  - Correct stale peer dependency ranges: `@authhero/cloudflare-adapter` now requires `authhero@^9.28.0` and `@authhero/multi-tenancy@^15.4.0`, and `@authhero/multi-tenancy` requires `@authhero/adapter-interfaces@^4.25.0` (it listed a non-existent `^14.0.0`).
- Updated dependencies [76a0e54]
  - authhero@9.28.1

## 15.4.0

### Minor Changes

- c88aa0e: Show what a sync changes. The `sync-defaults` result now also carries `rows` (each change as `{entity, key, action}` with `added`, `changed`, `skipped` or `delete`) and a capped `error_messages`, and the tenant Operations page gets a _Config sync changes_ card with the latest preview and sync grouped by entity, plus the same view in an expanded operation. The operations API now accepts `prune` in a sync's input: it was dropped before, so _Remove unshared_ had no effect.
- 2278144: Each isolate now remembers a tenant's `config_sync` mode for 10 seconds instead of 30, so it notices a flip within that time, and `initMultiTenant` takes `configSyncCacheTtlMs` to set it. Logins on a deployment that caches the client bundle can still take up to 15 minutes to follow a flip.
- c0344ca: Verify a tenant's config on demand. `GET /api/v2/tenants/{id}/config-sync/verify` compares a tenant's config with what its parents publish, read-only, and answers `ok` with the differences (`missing`, `extra`, `changed`, `stale`, by entity and key, never content) and errors. A tenant that inherits on read is compared the way shadow mode does; a synced tenant is checked with a sync dry run against its own rows, so a deleted or edited copy shows up although the stored hash matches, and a tenant with its own database goes through the `syncDefaults` transport. The tenant's sync status card gets a _Verify_ button.
- 1485753: Add a `detach` tenant operation: a synced tenant leaves its parent. The copies a sync delivered become the tenant's own rows (or are removed with `clean`), platform rows stay as copies, and the tenant gets the new `config_sync` mode `detached`, no parent and no sync state, so it neither inherits nor is synced again. The tenant Operations page gets _Preview detach_ and _Detach_. `tenants.update` in the kysely and drizzle adapters now clears `parent_tenant_id`, `config_sync_hash` and `config_synced_at` when given an explicit `null`. The tenant has to be `synced` (a tenant that inherits on read would lose what it inherits), email provider, branding and prompt settings are not touched, and a platform email provider stays hidden after a detach. The operation works on tenants in the control plane's database; a transport for tenants with their own database is a follow-up.
- 734eb8e: Detach for tenants with their own database. `createDispatchDetach` (`@authhero/cloudflare-adapter/wfp`) pushes a `detach` to the tenant worker's new `/internal/detach` route, which converts (or with `clean` removes) the synced copies in the tenant's own database. The control plane checks that the tenant can be detached from its own row and marks it detached only when the worker reports a full success. The Workflows executor runs `detach` (`runDetachOperation`), and `detachTenantRows`, `assertDetachEligible`, `markTenantDetached` and `emptyDetachResult` are exported from `@authhero/multi-tenancy`. A `detach` run also drops the remembered sync mode of the instance that ran it.
- cf6d9bf: Hide the inheritance controls on tenants that have nothing below them. The tenant settings (`GET`/`PATCH /api/v2/tenants/settings`) carry a computed `has_children` (and, from the multi-tenancy router, `is_control_plane`). The admin hides the _Publishing_ card on a tenant without child tenants, the _Rollouts_ button when the control plane has none, the _Source_ column of connections, hooks and resource servers on a tenant that has no children, no parent and is not synced, and the _Parent_ and _Config sync_ columns of the tenants list while the control plane is the only tenant. It keeps showing them while the answer is loading or when the server does not send it. The count of child tenants quotes the tenant id in its query, and the AWS adapter now filters a `parent_tenant_id:<id>` query by the parent instead of treating it as free text.
- fe7f43e: Close the sync gaps from the config inheritance epic: a tenant's own connection, resource server or action with the same key now wins instead of getting a synced copy beside it (reported as `skip ...`, and no unique-index error for resource servers), a newly synced connection is enabled on the tenant's clients that list their connections explicitly, and email provider, branding and prompt settings are replaced when the parent locks them (`override: none` or `enforce`).
- 2c2b0f2: Remove synced copies a parent stopped sharing: `sync-defaults` takes `input.prune`, the sync detects stale `sy` rows in the tenant's own database (also over the dispatch transport and `/internal/sync-config`), and a dry run lists them. The tenant Operations page gets a _Remove unshared_ option.
- 461932f: The control plane carries out the team changes that tenants register as requests (issue #1550). `initMultiTenant({ tenantMemberRequests: { getBackend } })` adds the `tenant-members-request` tenant operation, which reads the request from the tenant, runs it against the tenant's team (checking the tenant and that the requester still belongs to it) and answers the request with the outcome. `memberRequests.enqueue` is what the notify endpoint calls, once per request however often it is told, and `memberRequests.reconcile` is the sweep for requests that were never run or whose run failed, which a tenant worker cannot do itself. `createDispatchTenantMemberRequestStore` and `POST /internal/tenant-member-requests` on the tenant worker reach requests in a tenant's own database.

### Patch Changes

- a780679: Name the tenant an inherited row comes from when the origin is not in the tenant's chain, and leave out the Delete button on an enforced inherited row
- 95df4a5: Run config inheritance shadow mode in a tenant worker. `createWfpTenantApp` takes `inheritanceShadow` (`true` or the usual options): after a request is answered, it compares what the projected control-plane rows give the tenant with what its parent chain resolves to, under `ctx.waitUntil` so the Worker keeps it alive, and logs the differences as `cfgdiff` in the tenant's own logs. The shadow reporter now returns the comparison it starts so a host can wait for it.
- Updated dependencies [c88aa0e]
- Updated dependencies [1485753]
- Updated dependencies [820d44f]
- Updated dependencies [cf6d9bf]
- Updated dependencies [02d3f45]
- Updated dependencies [b0b6c22]
- Updated dependencies [5e85ab2]
- Updated dependencies [e8bf02b]
- Updated dependencies [3bcd1d4]
- Updated dependencies [1a9d2a9]
  - authhero@9.27.0
  - @authhero/adapter-interfaces@4.24.0

## 15.3.0

### Minor Changes

- d6e483f: Admin UI for config inheritance. New `GET /api/v2/tenants/{id}/config-sync` (scope `read:tenants`; the control plane for any tenant, a tenant for its own) returns a tenant's parent, sync mode, applied and expected hash, a `drifted` flag, its parent chain and an `inherited` map from the id of each inherited row to the ancestor that published it; `initMultiTenant` wires it and `getConfigSyncStatus` is exported. In the admin: publishing fields (scope, override, enforce) on actions, hooks, connections and resource servers, an inherited-from notice that locks rows whose parent allows no changes, a source column on the lists, parent tenant on create and in settings, a sync status card (with drift and a force sync) on the settings advanced tab and the tenant operations page, and a rollouts page to start, follow, pause and resume fleet rollouts. Setting or changing a tenant's `parent_tenant_id` (on create and `PATCH /tenants/settings`) now requires a control-plane token, like `config_sync`, since the parent decides whose published config a tenant receives; an unchanged value is still accepted.
- 4ead040: Add a per-tenant `config_sync` mode (`inherit-on-read`, the default, or `synced`). In `synced` mode the runtime fallback adapters, system resource server scopes, client URL merging, inherited actions and control-plane service tokens read only the tenant's own database. The mode is looked up through one shared resolver with a 30 second per-isolate cache, exposed as `multiTenancyConfig.resolveControlPlane` even when the host passes none. Only a control-plane credential can change it (`403` for a tenant's own admin, unchanged values are accepted so the admin UI can round-trip the record); it can be set in the admin UI under Settings → Advanced. Shadow mode skips synced tenants. New nullable `tenants.config_sync` column (kysely migration, drizzle `0014`).
- df0cb5b: Add the resolved config block for tenant config sync. `buildResolvedConfigBlock` merges a tenant's parent chain (actions, code hooks with their hook code, connections, resource servers and more) and `applyResolvedConfigBlock` materialises it under the tenant's own id with deterministic row ids, a content hash stored in the new `tenants.config_sync_hash` / `config_synced_at` columns (an up-to-date push is a no-op), a dry run, explicit opt-in deletes and a key-ring check that refuses to write when the tenant cannot decrypt a key id in the payload. The drizzle adapter now honours `importMetadata.id` for actions and hook code. `config_sync_*` is ignored on tenant PATCH.
- bc2fc83: Add staged fleet rollouts of synced config. A `config-sync` rollout syncs every synced tenant below a root as one `sync-defaults` operation per tenant, in waves (a canary, then cumulative percentages), ordered by depth so parents go before children, with a failure-rate health gate that pauses the rollout, resume, and per-wave progress. New management routes `POST/GET /rollouts`, `GET /rollouts/{id}`, `POST /rollouts/{id}/pause|resume` (scopes `read:rollouts`, `create:rollouts`, `update:rollouts`) and a `rollout_id` filter on a tenant's operations. Triggers: management-API writes to actions, hooks, hook code, connections and resource servers record a coalesced rollout request (new `actions`, `hooks` and `hookCode` entity hooks; the entity hook wrapper now passes extra create arguments through), `reconcileConfigDrift` compares each synced tenant's applied hash with its chain's current hash, writes `cfgdrift` logs and starts a rollout for what drifted, and `advanceRollouts` moves open rollouts along from a scheduled handler. `initMultiTenant` returns the `rollouts` deps and accepts a `rolloutExecutor`. The `rollouts` table gains `config` and `paused_reason` (kysely migration, drizzle control-plane `0002`).
- d01fb3d: Hide platform-scoped rows that a config sync delivered into a tenant from that tenant's management API. Actions (with versions and executions), hooks, hook code, connections, resource servers and, for tenants that receive config, the email provider with `scope: "platform"` and a synced id are missing from lists, answer 404 on get/update/delete, cannot be referenced by hooks or bindings, and are left out of tenant exports. The MCP endpoint, which calls these routes, follows. Control-plane credentials still see them, and code hooks that run inline in a management request read an unfiltered stack (`getExecutorData`), so platform hooks keep running. `protect-synced` now also enforces `override` and `enforce` on synced copies of connections, resource servers, actions and hooks, and refuses edits to code copied for a hook. New exports: `isSyncedRowId`, `withPlatformRowsHidden`, `getExecutorData`.
- 938f6eb: Add the `sync-defaults` tenant operation. `POST /tenants/{id}/operations` with `{ "kind": "sync-defaults", "input": { "dry_run": true } }` syncs a tenant's resolved parent-chain config into its database as a tracked operation with step events and history, returns the diff of a dry run in the operation's `result`, and leaves a queryable `failed` row (returned with `201`) when a row or the transport fails. `initMultiTenant` wires an inline executor that syncs tenants sharing the control plane's database in-process; `syncDefaults` takes a transport for tenants with their own database. On Cloudflare, `runSyncDefaultsOperation` runs it as a Workflows instance (the executor now accepts `sync-defaults`), `createDispatchSyncConfig` pushes the resolved block to the new tenant route `/internal/sync-config` (true dry run, key-ring check, no seeds or signing keys), and the reconciler resolves a completed sync correctly. Operation `input` can now be set at creation, the recorder can store a `result`, and an executor binding can list the `kinds` it runs (others answer `501`). The admin UI gets "Preview sync" and "Sync config" actions with the diff shown per operation.

### Patch Changes

- 6669ed1: Make rolling back a synced tenant safer and document the migration. An inheritable control-plane hook is no longer listed twice for a tenant that holds its synced copy of it (for example after flipping `config_sync` back to `inherit-on-read`). Creating a tenant or changing its `config_sync` through the tenants routes now drops the sync mode the runtime remembers for it in that instance (other instances still take up to 30 s); new optional `onConfigSyncChange` on `MultiTenancyConfig`, wired by `initMultiTenant`.
- Updated dependencies [a6b9648]
- Updated dependencies [4ead040]
- Updated dependencies [df0cb5b]
- Updated dependencies [500811d]
- Updated dependencies [bc2fc83]
- Updated dependencies [d01fb3d]
- Updated dependencies [938f6eb]
  - authhero@9.26.0
  - @authhero/adapter-interfaces@4.23.0

## 15.2.0

### Minor Changes

- f69bc42: Add the parent-chain resolver for tenant config inheritance and a shadow mode. `resolveTenantChain` and `mergeConfig` merge a tenant's ancestors (nearest wins, hooks and actions add up, secrets layered, `override` respected). With `inheritanceShadow` enabled on `initMultiTenant` or `createRuntimeFallbackAdapter`, reads start a background comparison against read-time inheritance and log differences as log type `cfgdiff`, queryable per tenant. The result is never used to serve requests.
- 649cf6a: Add the schema for tenant config inheritance: `tenants.parent_tenant_id` and the publishing fields `scope` (local/shared/platform), `override` (none/secrets/fields) and `enforce` on connections, actions, hooks, resource servers, branding, prompt settings and email providers. All columns are nullable and unset reads as today's behaviour; existing `is_system` rows and hooks flagged `metadata.inheritable` are backfilled to `scope: shared`. Nothing reads the fields yet. `parent_tenant_id` is validated for existence, cycles and a maximum depth of 2 when a tenant is created or updated through the multi-tenancy tenants routes.

### Patch Changes

- Updated dependencies [f69bc42]
- Updated dependencies [649cf6a]
- Updated dependencies [19c1394]
- Updated dependencies [a9316c6]
- Updated dependencies [fe91508]
  - @authhero/adapter-interfaces@4.22.0
  - authhero@9.25.0

## 15.1.2

### Patch Changes

- 56a0205: Fix list pagination. With `include_totals=true` the management API now follows Auth0: `length` is the number of items on the returned page and `total` is the overall match count (previously `length` carried the overall count and `total` was missing for most lists, e.g. `/users`). The tenants list now reports `total` too, and the drizzle/kysely tenants adapters return their counts under `totals` as the adapter interface specifies. The admin UI reads `total`, so all pages in tables such as users are reachable.
- Updated dependencies [56a0205]
- Updated dependencies [b5576e2]
- Updated dependencies [406f0b2]
  - authhero@9.24.1

## 15.1.1

### Patch Changes

- 7fe898e: Fix `initMultiTenant` never running its protection of synced entities. It registered the guard on the app after `init()` had mounted the management routes, so Hono never ran it. Child tenants could modify or delete roles and connections synced from the control plane. Resource servers were unaffected, because they have their own check.

  `init()` gains a `managementApiMiddleware` option. It runs inside the management API after authentication and tenant resolution, and before the route handlers. `initMultiTenant` now installs the guard through it. If you set up multi-tenancy by hand with `app.use("/api/v2/*", createProtectSyncedMiddleware())`, that call never ran. Pass the middleware as `init({ managementApiMiddleware: [createProtectSyncedMiddleware()] })` instead.

- Updated dependencies [20528c7]
- Updated dependencies [ee38a67]
- Updated dependencies [7fe898e]
- Updated dependencies [5a1a8f3]
  - authhero@9.22.0

## 15.1.0

### Minor Changes

- de15e05: Fix per-tenant database isolation. The adapters from `databaseIsolation.getAdapters` were replaced by every AuthHero route group with a stack built from the startup `dataAdapter`, so the auth API, universal login, u2, SAML, SCIM and management API read and wrote the shared database instead of the tenant's.
  - `authhero`: new optional `ctx.var.baseData` request variable. When an earlier middleware installs a raw adapter there, every route group composes its per-request stack (and drains the outbox and writes logs) on top of it instead of `dataAdapter` / `managementDataAdapter`.
  - `@authhero/multi-tenancy`: `createDatabaseMiddleware` sets `ctx.var.baseData` and no longer writes to the runtime's `env` object, which Cloudflare Workers share between requests; it puts `data` on a per-request copy instead. The package's own routes and middleware read the adapter stack from `ctx.var.data`, falling back to `ctx.env.data` when mounted outside AuthHero.

  Both packages must be upgraded together for isolation to take effect.

### Patch Changes

- Updated dependencies [de15e05]
- Updated dependencies [48aaf03]
- Updated dependencies [e988384]
- Updated dependencies [2913547]
- Updated dependencies [f91ca54]
  - authhero@9.21.0
  - @authhero/adapter-interfaces@4.19.0

## 15.0.2

### Patch Changes

- b18cb2e: Fix the dead documentation links in the README. They pointed at
  `authhero.net/packages/multi-tenancy/*`, which does not exist; the chapters are
  published at `docs.authhero.net/customization/multi-tenancy/*`.
- Updated dependencies [e5c33c6]
  - authhero@9.11.1

## 15.0.1

### Patch Changes

- 4ff665a: Escape all values interpolated into Lucene `q` filters with `escapeLuceneValue`. Follow-up to the tokenize-before-OR-split fix (#1264): the remaining raw interpolations (emails, usernames, user ids, client ids, linked_to lookups, entity names in the multi-tenancy sync hooks, and the SCIM/DCR lookups) now go through the shared escaping helper, so a value containing whitespace, quotes or `OR` can never widen a query into extra clauses. The kysely resourceServers list's single-clause fast path now unquotes the operand (via `unquoteLuceneValue`) so quoted values keep matching.
- Updated dependencies [2e77d57]
- Updated dependencies [86e991b]
- Updated dependencies [6aaafb4]
- Updated dependencies [c60fee4]
- Updated dependencies [bb9da90]
- Updated dependencies [318af44]
- Updated dependencies [f2f8ff4]
- Updated dependencies [33e4190]
- Updated dependencies [4ff665a]
- Updated dependencies [c86912c]
- Updated dependencies [90b21e4]
- Updated dependencies [6744248]
- Updated dependencies [b775994]
  - authhero@9.10.0
  - @authhero/adapter-interfaces@4.12.0

## 15.0.0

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

- ee69820: Make the global `admin:organizations` org-membership bypass consistent across grants and adapters, and close a related privilege-escalation on the Drizzle adapter (#1198).
  - **Parity across all three org gates.** The refresh-token grant, token-exchange grant, and `calculateScopesAndPermissions` now share one `userHasGlobalOrgAdminPermission` helper. Previously the scopes-permissions gate only checked _role-derived_ global permissions, so a user granted `admin:organizations` **directly** (not via a role) passed the refresh-token gate but was still rejected with 403 once an `audience` was present. All three now honor both directly-assigned and role-derived global permissions, matched against the Management API audience.
  - **Drizzle `userRoles.list` scope fix (privilege escalation).** `list(..., "")` (global / tenant-level roles) guarded on truthiness, so the empty-string scope fell through to "all scopes" and returned the user's roles across _every_ organization. Consumers that read global roles this way — the `admin:organizations` bypass and the `globalRoles` bucket in `calculateScopesAndPermissions` — would therefore apply an **org-scoped** user's role permissions at the tenant level, letting an admin of a single organization mint a token carrying those permissions globally (e.g. listing every organization without any global grant). Only affected Drizzle (SQLite/D1) deployments; Kysely already scoped correctly. `list(..., "")` now filters `organization_id = ""`, matching Kysely and the documented contract (`undefined` = all scopes, `""` = global only, `"<id>"` = that org).
  - **Audience tightening in tenant provisioning.** `@authhero/multi-tenancy`'s global-admin check now requires `admin:organizations` to be granted on the Management API audience, so an identically named permission on an unrelated resource server can no longer masquerade as the global escape hatch.

  Note: this repairs the code paths, but a user must still actually hold `admin:organizations` on a global role/permission (and the tenant must enable `inherit_global_permissions_in_organizations`) to bypass org membership. A "tenant-admin"-style global role that lacks that specific permission is still rejected by design.

- Updated dependencies [2b9e5ca]
- Updated dependencies [57eca12]
- Updated dependencies [47851c3]
- Updated dependencies [ee69820]
- Updated dependencies [f1cbb4c]
- Updated dependencies [a5cb3a3]
- Updated dependencies [177c0a9]
- Updated dependencies [a7cca7b]
  - authhero@9.0.0
  - @authhero/adapter-interfaces@4.3.0

## 14.27.1

### Patch Changes

- c3c4546: chore: apply repo-wide Prettier formatting

  Formatting-only sweep, no behavior change. Generated output (Stencil loader/hydrate,
  drizzle-kit migration metadata, the built tailwind CSS blob) is now listed in
  `.prettierignore` so it is not reformatted on every build, and `lint-staged` runs in
  the pre-commit hook to keep formatting from drifting again.

- Updated dependencies [c3c4546]
- Updated dependencies [089c6d2]
  - @authhero/adapter-interfaces@4.2.1
  - authhero@8.26.1

## 14.27.0

### Minor Changes

- 74f1373: Auto-provision a default/anchor client at tenant creation (issue #1007).

  New tenants now come with a designated interactive default client by construction, so tenant-level flows that need an anchor (e.g. the DCR `/connect/start` consent flow) no longer silently fall back to an arbitrary — possibly M2M — client.
  - New shared `provisionDefaultClients()` helper (exported from `authhero`) creates an interactive first-party "Default App", sets `tenant.default_client_id` to it, and provisions an M2M "API Explorer" client authorized against the Management API. It is idempotent and import-safe: it respects an already-set `default_client_id`, reuses an existing interactive client instead of duplicating, and skips the M2M client when one already exists. The Default App is created with no connections, so all of the tenant's connections are offered at login.
  - Wired into both tenant-creation paths: the `seed`/bootstrap script and the multi-tenancy `afterCreate` provisioning hook (pooled tenants; isolated tenants are seeded via their own database provisioning).
  - `/connect/start` now falls back to the first _interactive_ client (via the new `isInteractiveClient` helper) instead of `clients[0]`, so it never anchors on an M2M client.
  - `PATCH /tenants/settings` now rejects a `default_client_id` that doesn't reference an existing, interactive client (both the management-api and multi-tenancy handlers).
  - Provisioning now recovers from a partial prior run: if the M2M "API Explorer" client exists but its Management API grant is missing (e.g. a run that failed between creating the client and its grant), a re-run restores the grant instead of returning early.

### Patch Changes

- Updated dependencies [74f1373]
- Updated dependencies [2f62e0b]
  - authhero@8.18.0

## 14.26.0

### Minor Changes

- 88f2bf7: Record tenant lifecycle operations and expose them via the management API (issue #1026, phase 1).
  - `@authhero/multi-tenancy` gains an operations module: `runRecordedTenantOperation` wraps `databaseIsolation.onProvision` so every provision writes a `tenant_operations` row with step events (no behavior change — recording is skipped when the adapters are absent and is warn-only on write failure), plus `createInlineExecutor` / `enqueueTenantOperation` implementing the row-first executor contract the Cloudflare Workflows engine plugs into next. `initMultiTenant` wires a default inline executor for `upgrade` operations when `tenantUpgrade` is configured.
  - `authhero` mounts `GET /api/v2/operations/{id}`, `GET/POST /api/v2/tenants/{id}/operations` (new scopes `read:tenant_operations`, `create:tenant_operations`) when the control-plane operations adapters are present, with a new `tenantOperationExecutor` config binding.
  - `@authhero/cloudflare-adapter`'s WFP provisioning hook accepts an optional step reporter and surfaces `provision-resources` / `seed-defaults` boundaries; reporting can never fail a provision.

### Patch Changes

- d8dac78: Add the `@authhero/cloudflare-adapter/workflows` subpath (issue #1026 phase 2): durable provision-as-workflow for WFP tenants on Cloudflare Workflows.
  - `runProvisionOperation` runs the provisioner steps (via the provider-agnostic `TenantProvisionerSteps` contract) as one durable engine step each — with the defaults seed as a retried step _before_ `ready` and a `verify` step that throws until the tenant D1 actually holds signing keys and its tenant row. "Ready over an empty D1" is no longer possible.
  - `createCloudflareWorkflowsExecutor` implements the row-first `TenantOperationExecutor` contract over a structural Workflows binding (no `cloudflare:workers` import in the library; the downstream worker owns the ~10-line `WorkflowEntrypoint` shell — see `entrypoint.example.ts`).
  - `reconcileTenantOperations` sweeps operations stuck in `pending`/`running` whose engine instance died before its terminal write, copying terminal engine states into the control-plane log (run from a `scheduled` handler, at least daily).
  - `createWfpWorkflowProvisioningHook` replaces inline provisioning with a durable enqueue on tenant create; upgrade/deprovision keep delegating to the inline hook. Wire with `databaseIsolation.recordProvisionOperations: false` (new `@authhero/multi-tenancy` flag) since the workflow owns the operation row.

- Updated dependencies [6258d34]
- Updated dependencies [5b50504]
- Updated dependencies [88f2bf7]
- Updated dependencies [7023dd5]
  - authhero@8.15.0
  - @authhero/adapter-interfaces@3.6.0

## 14.25.1

### Patch Changes

- 3b77bf0: Seed the FK-target `tenants` rows into a WFP tenant's database via the defaults
  payload, so a freshly provisioned tenant worker can write — not just read
  (#972).

  A freshly migrated tenant D1 only has the empty `tenants` table the migrations
  create. D1 enforces the `tenant_id -> tenants(id)` foreign key, so every
  tenant-scoped insert (the tenant's own `POST /api/v2/connections`, and the
  projected control-plane defaults keyed under the control-plane tenant id)
  FK-failed with a 500 until those rows existed.
  - `@authhero/multi-tenancy`: `ControlPlaneDefaultsPayload` now carries a
    `tenants` array of minimal (`id` + `friendly_name`) seed rows, gated by a new
    `tenants` flag on `DefaultsPayloadEntities` (default `true`).
    `buildControlPlaneDefaultsPayload` takes an optional `targetTenantId` and
    emits the control-plane tenant row plus the target tenant's own row;
    `applyControlPlaneDefaultsPayload` upserts those rows **first**
    (create-if-missing, so a re-sync never clobbers a tenant's later edits) and
    reports the outcome under `result.tenants`.
  - `@authhero/cloudflare-adapter`: `createDispatchSyncDefaults` passes the target
    tenant id through to the payload build, so a `/internal/sync-defaults` push
    seeds both FK-target rows before applying the defaults.

- Updated dependencies [3b77bf0]
- Updated dependencies [3b77bf0]
  - authhero@8.7.0

## 14.25.0

### Minor Changes

- 02449c8: Add a transport-agnostic control-plane defaults **wire contract** to
  `@authhero/multi-tenancy` for pushing shared state into per-tenant databases
  (e.g. a Workers-for-Platforms tenant's D1):
  - `buildControlPlaneDefaultsPayload(controlPlaneAdapters, controlPlaneTenantId, entities?)`
    reads the control plane's inheritable connections, `is_system` resource
    servers, `inheritable` hooks, email provider, branding, prompt settings, and
    its **public** `jwt_signing` keys into a `ControlPlaneDefaultsPayload`.
  - `applyControlPlaneDefaultsPayload(payload, targetAdapters, controlPlaneTenantId, options?)`
    applies a payload to a tenant adapter, reusing the same idempotent upsert/filter
    path as `projectControlPlaneDefaults` and adding a dedicated signing-key path.

  Signing keys are projected as a first-class but **security-sensitive** entity:
  `pkcs7` (private key) is stripped on build and re-stripped on apply, keys are
  stored with no `tenant_id` (so `listControlPlaneKeys` resolves them for
  verification), and they are create-if-missing by `kid`.

  `authhero` now exports `listControlPlaneKeys`, `resolveSigningKeys`, and
  `resolveSigningKeyMode` so the control-plane key selection has a single source
  of truth reused by the projection.

### Patch Changes

- Updated dependencies [02449c8]
- Updated dependencies [02449c8]
  - authhero@8.5.0

## 14.24.1

### Patch Changes

- c76247b: Fix tenant deletion returning a 500 instead of the real status, and make tenant create/delete authorization symmetric.
  - **Single Hono instance.** The build no longer inlines a second copy of Hono. The Rollup `external` config only matched the bare `hono` package, so the subpath import `hono/http-exception` was still bundled — giving the package its own `HTTPException` class. The host app's `instanceof HTTPException` check then failed and legitimate 401/403/404s surfaced as generic 500s. Subpath exports are now externalized too, so `hono` (and `@hono/zod-openapi`) resolve to the host app's single instance.
  - **Super-admin delete path.** `DELETE /tenants/{id}` now lets a non-org-scoped control-plane token carrying the `delete:tenants` scope (or `admin:organizations`, mirroring the list route) delete any tenant without per-organization membership. Previously a tenant created via the API/UI by a global admin — who is deliberately not added to the tenant's organization by the provisioning hook — became undeletable through the API.

- Updated dependencies [70e2dae]
- Updated dependencies [c76247b]
- Updated dependencies [70e2dae]
  - authhero@8.4.1

## 14.24.0

### Minor Changes

- 51993f6: Add control-plane defaults projection for Workers-for-Platforms tenants, plus keyed (multi-key) encryption at rest.

  WFP tenants run in their own Worker with their own database and cannot read the control plane's database at request time, so runtime fallback has nothing to resolve against. Instead, the control plane's inheritable defaults (connections, `is_system` resource servers, `inheritable` hooks, email provider, branding, prompt settings) are now **projected into each tenant's own database under the control plane tenant id** — the existing `withRuntimeFallback` resolves them with no read-path change.

  `@authhero/multi-tenancy` adds:
  - `projectControlPlaneDefaults(config, targetTenantId)` — idempotent (upsert-by-id) projection of the control plane's defaults bundle into a tenant database.
  - `createDirectRolloutAdapter(config)` returning a `ControlPlaneRolloutAdapter` (`syncDefaults` / `syncDefaultsToTenants`). The adapter is the seam for execution strategy: inline today, swappable for a durable Cloudflare Workflows implementation later without changing callers.

  `authhero` adds keyed encryption so a tenant can hold inherited secrets at rest without being able to decrypt them:
  - The `enc:v1:` field-encryption format gains an optional key id (`enc:v1:<keyId>:<payload>`), fully backward compatible with existing unkeyed values.
  - `createEncryptedDataAdapterWithKeyRing(data, ring, { resolveEncryptKeyId })` encrypts each tenant's secrets under a key selected from a `KeyRing` (e.g. control-plane-tenant rows under a control-plane-only key id), choosing the key on read from the id embedded in the ciphertext.
  - New low-level helpers `encryptFieldWithRing`, `decryptFieldWithRing`, `parseKeyId`, and the `KeyRing` / `EncryptKeyIdResolver` types.

  Existing single-key `createEncryptedDataAdapter` and all current ciphertext are unchanged.

### Patch Changes

- Updated dependencies [51993f6]
  - authhero@8.3.0

## 14.23.1

### Patch Changes

- aedf807: Add a Danger zone to the tenant settings Advanced tab with a confirmation-gated delete button, hide the default delete button at the top of the settings edit page, and fix the access check on `DELETE /tenants/{id}` so tokens carrying an `org_name` claim that matches the target tenant pass without a redundant control-plane membership lookup (which was rejecting valid org-scoped tokens).
- Updated dependencies [aedf807]
- Updated dependencies [aedf807]
  - @authhero/adapter-interfaces@3.1.1
  - authhero@7.2.2

## 14.23.0

### Minor Changes

- dcc6501: Migrate to Zod 4 and `@hono/zod-openapi` v1. The `@hono/zod-openapi` peer dependency now requires `^1.4.0` — consumers must upgrade alongside this release.

### Patch Changes

- Updated dependencies [1fd754b]
- Updated dependencies [dcc6501]
  - authhero@5.9.0
  - @authhero/adapter-interfaces@2.6.0

## 14.22.0

### Minor Changes

- 14a66d6: Remove the `auth:read` / `auth:write` super-scopes. Every management-api route now requires its specific Auth0-style scope (e.g. `read:users`, `create:clients`, `update:connections`). Tokens that previously relied on `auth:read` or `auth:write` must be reissued with the granular scopes for each endpoint they call.

### Patch Changes

- Updated dependencies [667681b]
- Updated dependencies [14a66d6]
  - authhero@5.7.0

## 14.21.0

### Minor Changes

- 063910b: Add a `resolveControlPlane` option to `initMultiTenant` and `withRuntimeFallback` for per-tenant runtime inheritance. The resolver receives `{ tenant_id }` and returns the control plane (`{ tenantId, clientId? }`) to inherit from, or `undefined` to opt that tenant out of inheritance entirely. Mirrors the shape of `signingKeyMode` / `userLinkingMode` in authhero so isolated tenants can be excluded from connection, hook, resource-server, and email-provider fallback without forking the adapter setup.

  Access control, sync direction, and tenant management routing continue to use the static `controlPlane.tenantId` and are not affected by the resolver. Existing static `controlPlaneTenantId` / `controlPlaneClientId` usage is unchanged.

### Patch Changes

- 063910b: Stop merging control-plane client URLs into `clients.get`/`getByClientId` at the adapter layer. The merge previously surfaced inherited `callbacks`, `web_origins`, `allowed_logout_urls`, and `allowed_origins` everywhere the adapter was read — including the management API, which caused the admin UI to display (and on save, persist) URLs that actually belonged to the control-plane client. The URL merge now happens in authhero's `getEnrichedClient` helper, which only auth-flow code paths use; storage reads from the management API and DCR see the tenant's raw stored values.

  The `mergeClientWithFallback` helper is now exported from `@authhero/multi-tenancy` so external runtimes can apply the merge themselves if they bypass `getEnrichedClient`.

- Updated dependencies [063910b]
- Updated dependencies [9a57e8f]
- Updated dependencies [9a57e8f]
  - authhero@5.3.1

## 14.20.3

### Patch Changes

- 85d1d06: Fix `GET /api/v2/tenants` returning 403 for users who only have organization membership (no `read:tenants` or `auth:read` scope). The route now requires authentication only; the handler filters by control-plane organization membership and returns an empty list when the user has no accessible tenants.
- Updated dependencies [85d1d06]
- Updated dependencies [85d1d06]
  - authhero@4.112.0
  - @authhero/adapter-interfaces@1.14.0

## 14.20.2

### Patch Changes

- e79c7d9: Fix tenant-list authorization bypass for org-scoped tokens. `GET /tenants` previously returned every tenant whenever the caller's token carried `admin:organizations` or `auth:read`, but `admin:organizations` is also granted via org-scoped roles — so any organization admin received cross-tenant visibility. The full-access shortcut now only applies when the token has no `org_id` claim, and the route additionally requires the `read:tenants` or `auth:read` scope.

## 14.20.1

### Patch Changes

- 3230b9b: Hook metadata bag + control-plane template inheritance.

  Adds a free-form `metadata: Record<string, unknown>` field to all hook variants (web, form, template, code), persisted as JSON in kysely + drizzle. Two well-known keys are defined:
  - `metadata.inheritable: true` — when set on a hook on the control-plane tenant, the multi-tenancy runtime fallback surfaces that hook on every sub-tenant's `hooks.list` and `hooks.get`. Inherited hooks are read-only from the sub-tenant's perspective: writes go through the base adapter's `tenant_id` WHERE clause and are silent no-ops on cross-tenant rows.
  - Template options. The dispatcher forwards `hook.metadata` to the template function. The `account-linking` template reads `metadata.copy_user_metadata: true` to merge the secondary user's `user_metadata` into the primary's on link (primary wins on key conflicts; `app_metadata` is never copied).

  Includes the kysely migration `2026-04-29T10:00:00_hooks_metadata` adding the `metadata` column.

- Updated dependencies [6ddeedc]
- Updated dependencies [3230b9b]
  - authhero@4.107.0
  - @authhero/adapter-interfaces@1.10.2

## 14.20.0

### Minor Changes

- d288b62: Add support for dynamic workers

### Patch Changes

- Updated dependencies [d288b62]
  - authhero@4.98.0

## 14.19.1

### Patch Changes

- 0a3d5d3: Gate resource server scope inheritance on is_system flag and match by id instead of identifier. Apply scope inheritance to the management API adapter so is_system resource servers show their effective scopes from the control plane.

## 14.19.0

### Minor Changes

- 20d5140: Add support for dynamic code

  BREAKING CHANGE: `DataAdapters` now requires a `hookCode: HookCodeAdapter` property. Adapters implementing `DataAdapters` must provide a `hookCode` adapter with `create`, `get`, `update`, and `remove` methods for managing hook code storage. See `packages/kysely/src/hook-code/` for a reference implementation.

### Patch Changes

- Updated dependencies [20d5140]
  - @authhero/adapter-interfaces@1.0.0
  - authhero@4.91.0

## 14.18.0

### Minor Changes

- f3b910c: Add outbox pattern

### Patch Changes

- Updated dependencies [f3b910c]
  - @authhero/adapter-interfaces@0.152.0
  - authhero@4.82.0

## 14.17.0

### Minor Changes

- 3e74dea: Update handling of host headers

### Patch Changes

- Updated dependencies [3e74dea]
- Updated dependencies [022f12f]
  - @authhero/adapter-interfaces@0.151.0
  - authhero@4.80.0

## 14.16.0

### Minor Changes

- 7c52f88: Fix setup guide bugs

### Patch Changes

- Updated dependencies [7c52f88]
  - authhero@4.76.0

## 14.15.0

### Minor Changes

- 5e73f56: Remove magic strings
- 5e73f56: Replace magic strings

### Patch Changes

- Updated dependencies [5e73f56]
- Updated dependencies [5e73f56]
  - @authhero/adapter-interfaces@0.147.0
  - authhero@4.67.0

## 14.14.0

### Minor Changes

- 7754a80: Create organization

### Patch Changes

- Updated dependencies [30b5be1]
  - @authhero/adapter-interfaces@0.145.0
  - authhero@4.63.0

## 14.13.0

### Minor Changes

- 1a72b93: Added error pages and fixed provider user id

### Patch Changes

- Updated dependencies [1a72b93]
  - @authhero/adapter-interfaces@0.142.0
  - authhero@4.58.0

## 14.12.0

### Minor Changes

- 818846d: Change to use auth0 instead of auth2

### Patch Changes

- Updated dependencies [818846d]
- Updated dependencies [6476145]
  - authhero@4.45.0

## 14.11.0

### Minor Changes

- b1e8715: Inherit scopes instead of syncing

## 14.10.0

### Minor Changes

- 44b76d9: Do not inherit data for the management api

### Patch Changes

- Updated dependencies [44b76d9]
  - authhero@4.29.0

## 14.9.0

### Minor Changes

- d1df006: Add fallback to control plane client

## 14.8.0

### Minor Changes

- a8e70e6: Fix fallbacks for sms service options
- a8e70e6: Update schemas to remove old fallbacks

### Patch Changes

- Updated dependencies [a8e70e6]
- Updated dependencies [a8e70e6]
  - authhero@4.27.0
  - @authhero/adapter-interfaces@0.129.0

## 14.7.0

### Minor Changes

- 8150432: Replaced legacy client

### Patch Changes

- Updated dependencies [fd374a9]
- Updated dependencies [8150432]
  - @authhero/adapter-interfaces@0.127.0
  - authhero@4.23.0

## 14.6.0

### Minor Changes

- 829afab: Hide sensistive info in management api

### Patch Changes

- Updated dependencies [5519225]
- Updated dependencies [829afab]
- Updated dependencies [76510cd]
  - authhero@4.12.0

## 14.5.0

### Minor Changes

- 9d6cfb8: Wrap adapters as part of the multi-tenant package

### Patch Changes

- Updated dependencies [9d6cfb8]
  - @authhero/adapter-interfaces@0.122.0
  - authhero@4.9.1

## 14.4.0

### Minor Changes

- 967d470: Add a metadata field to roles and resource-servers

### Patch Changes

- Updated dependencies [2853db0]
- Updated dependencies [967d470]
- Updated dependencies [8315e5c]
- Updated dependencies [a98dbc4]
- Updated dependencies [58ca131]
  - @authhero/adapter-interfaces@0.121.0
  - authhero@4.8.0

## 14.3.0

### Minor Changes

- d7e8c95: Update dependencies

## 14.2.0

### Minor Changes

- fb3b47e: Remove hard coded control-plane tenant id

### Patch Changes

- Updated dependencies [fb3b47e]
  - authhero@4.1.0

## 14.1.0

### Minor Changes

- 489db0b: Remove the connection sync
  Created a saas multi-tenant guide

## 14.0.0

### Major Changes

- 3d3fcc0: Move logic over to multi-tenancy

### Minor Changes

- 3d3fcc0: Migrate connections

### Patch Changes

- Updated dependencies [3d3fcc0]
- Updated dependencies [3d3fcc0]
  - authhero@4.0.0

## 13.20.0

### Minor Changes

- b7bb663: Make organizations lowercase

### Patch Changes

- Updated dependencies [b7bb663]
  - @authhero/adapter-interfaces@0.118.0
  - authhero@3.6.0

## 13.19.0

### Minor Changes

- 8611a98: Improve the multi-tenancy setup

### Patch Changes

- Updated dependencies [8611a98]
  - @authhero/adapter-interfaces@0.117.0
  - authhero@3.5.0

## 13.18.0

### Minor Changes

- 6dcb42e: Refactor assets

## 13.17.0

### Minor Changes

- 71b01a6: Move authhero to peer dependency

### Patch Changes

- Updated dependencies [71b01a6]
  - authhero@3.3.0

## 13.16.0

### Minor Changes

- 9c15354: Remove shadcn and updated widget

### Patch Changes

- Updated dependencies [9c15354]
  - @authhero/adapter-interfaces@0.116.0
  - authhero@3.2.0

## 13.15.0

### Minor Changes

- 8858622: Move fallbacks to multi-tenancy package

### Patch Changes

- Updated dependencies [63e4ecb]
- Updated dependencies [8858622]
  - authhero@3.1.0

## 13.14.0

### Minor Changes

- 44b751a: Sync connections

## 13.13.3

### Patch Changes

- authhero@3.0.0

## 13.13.2

### Patch Changes

- authhero@2.0.0

## 13.13.1

### Patch Changes

- Updated dependencies [928d358]
  - authhero@1.4.0

## 13.13.0

### Minor Changes

- efaad87: Check for permissions rather than scopes for tenants

## 13.12.1

### Patch Changes

- Updated dependencies [f738edf]
  - @authhero/adapter-interfaces@0.115.0
  - authhero@1.3.0

## 13.12.0

### Minor Changes

- c8c83e3: Add a admin:organizations permission to hande organizations in the control_plane

### Patch Changes

- Updated dependencies [c8c83e3]
  - authhero@1.2.0

## 13.11.0

### Minor Changes

- 17d73eb: Change name of organization flag and add OR support in lucence queries
- e542773: Fixes for syncing resources servers and global roles

### Patch Changes

- Updated dependencies [17d73eb]
- Updated dependencies [e542773]
  - @authhero/adapter-interfaces@0.114.0
  - authhero@1.1.0

## 13.10.1

### Patch Changes

- Updated dependencies [d967833]
  - @authhero/adapter-interfaces@0.113.0
  - authhero@1.0.0

## 13.10.0

### Minor Changes

- aaf0aa0: Fix paging issue for scopes
- aaf0aa0: Update permissions casing

### Patch Changes

- Updated dependencies [aaf0aa0]
- Updated dependencies [aaf0aa0]
  - authhero@0.309.0

## 13.9.0

### Minor Changes

- bbe5492: Add real scopes

### Patch Changes

- Updated dependencies [bbe5492]
  - authhero@0.308.0

## 13.8.1

### Patch Changes

- Updated dependencies [63f9c89]
  - authhero@0.307.0

## 13.8.0

### Minor Changes

- 0f8e4e8: Change from main to control plane
- 3a180df: Fix organization names for main tenant

### Patch Changes

- Updated dependencies [0f8e4e8]
- Updated dependencies [3a180df]
  - authhero@0.306.0

## 13.7.0

### Minor Changes

- aba8ef9: Handle org tokens for the main tenant

### Patch Changes

- Updated dependencies [aba8ef9]
  - authhero@0.305.0

## 13.6.0

### Minor Changes

- 1c36752: Use org tokens for tenants in admin

### Patch Changes

- Updated dependencies [1c36752]
  - authhero@0.304.0

## 13.5.0

### Minor Changes

- b778aed: Seed mananagement roles and create organizations

### Patch Changes

- Updated dependencies [b778aed]
  - authhero@0.303.0

## 13.4.0

### Minor Changes

- 283daf2: Refactor multi-tenancy package
- ae8553a: Add is_system to all adapters

### Patch Changes

- Updated dependencies [283daf2]
- Updated dependencies [ae8553a]
  - authhero@0.302.0
  - @authhero/adapter-interfaces@0.112.0

## 13.3.0

### Minor Changes

- e87ab70: Move tenants crud to multi-tenancy package

## 13.2.0

### Minor Changes

- 9e34783: Sync resource servers for multi tenancy setup

## 13.1.3

### Patch Changes

- Updated dependencies [906337d]
  - @authhero/adapter-interfaces@0.111.0

## 13.1.2

### Patch Changes

- Updated dependencies [a108525]
  - @authhero/adapter-interfaces@0.110.0

## 13.1.1

### Patch Changes

- Updated dependencies [1bec131]
  - @authhero/adapter-interfaces@0.109.0

## 13.1.0

### Minor Changes

- ee4584d: Small update for getting local mode working smoothly

## 13.0.0

### Patch Changes

- Updated dependencies [6929f98]
  - authhero@0.294.0

## 12.0.0

### Patch Changes

- Updated dependencies [85b58c4]
  - authhero@0.293.0

## 11.0.0

### Patch Changes

- Updated dependencies [973a72e]
  - authhero@0.292.0

## 10.0.2

### Patch Changes

- Updated dependencies [0e906aa]
  - @authhero/adapter-interfaces@0.108.0
  - authhero@0.291.2

## 10.0.1

### Patch Changes

- Updated dependencies [212f5c6]
  - @authhero/adapter-interfaces@0.107.0
  - authhero@0.291.1

## 10.0.0

### Patch Changes

- Updated dependencies [5ed04e5]
  - authhero@0.291.0

## 9.0.1

### Patch Changes

- Updated dependencies [f37644f]
  - @authhero/adapter-interfaces@0.106.0
  - authhero@0.290.1

## 9.0.0

### Patch Changes

- Updated dependencies [40caf1a]
  - @authhero/adapter-interfaces@0.105.0
  - authhero@0.290.0

## 8.0.0

### Patch Changes

- Updated dependencies [125dbb9]
  - @authhero/adapter-interfaces@0.104.0
  - authhero@0.289.0

## 7.0.0

### Patch Changes

- Updated dependencies [c51ab9b]
  - authhero@0.288.0

## 6.0.0

### Patch Changes

- Updated dependencies [b0c4421]
- Updated dependencies [c96d83b]
  - @authhero/adapter-interfaces@0.103.0
  - authhero@0.287.0

## 5.0.0

### Patch Changes

- Updated dependencies [65db836]
  - authhero@0.286.0

## 4.0.0

### Patch Changes

- Updated dependencies [e04bae4]
  - authhero@0.285.0

## 3.0.0

### Patch Changes

- Updated dependencies [6952865]
  - authhero@0.284.0

## 2.0.0

### Patch Changes

- Updated dependencies [0566155]
- Updated dependencies [0566155]
  - @authhero/adapter-interfaces@0.102.0
  - authhero@0.283.0

## 1.0.0

### Minor Changes

- 8ab05b4: Add multi-tenancy package

### Patch Changes

- Updated dependencies [8ab05b4]
  - authhero@0.282.0
