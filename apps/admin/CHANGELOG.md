# @authhero/admin

## 0.47.2

### Patch Changes

- 00a22b0: Searching for plain text with parentheses or a leading minus, such as `Anna (Work)` or `-jane`, works again: those words are searched for as written.
- 7e75666: Fix `password_no_personal_info` on database connections. The comparison was the wrong way around: a password was only refused when it was itself a part of the user's email or name, so `Jane.Example1` was accepted for Jane Example.
  - A password is now refused when it contains the user's `name`, `username`, `nickname`, `given_name`, `family_name`, a name in `user_metadata` or the part of the email before the `@`, or a word of these. Case and accents make no difference, and very short names are ignored. The exact rule is in the connections documentation.
  - The option is now also applied at signup (the universal-login screen and `/dbconnections/signup`) and when an invitation is accepted. Before, those flows skipped it.
  - A password reset checks the code first, and the code stays usable after a policy error.

  The option is still off by default. Login never checks it, so existing passwords keep working.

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
  - @authhero/widget@0.45.16

## 0.47.1

### Patch Changes

- 9d53586: Clear a tenant's `provisioning_error` when a later provision or upgrade succeeds. The error of the failed attempt used to stay on the tenant after it was `ready` again.
  - `tenants.update` now clears `provisioning_error` when it is `null`. An `undefined` value still leaves it as it is.
  - A tenant that already shows an old error keeps it until its next provision or upgrade: success clears it, a failure replaces it.
  - Upgrade the packages together: an older database adapter ignores the `null`.

- Updated dependencies [9d53586]
  - @authhero/adapter-interfaces@4.50.1
  - @authhero/widget@0.45.15

## 0.47.0

### Minor Changes

- e812514: Choose a tenant's Management API rate limit tier in the admin UI, on its Operations page.
  - List your tiers in the new `initMultiTenant` option `managementApiRateLimitTiers`, e.g. `["standard"]`. `GET /tenants/deployment-options` returns them as `management_api_rate_limit_tiers`. Without it the setting is hidden, unless the tenant already has a tier.
  - Only operators with `update:tenants` on the control plane see it.
  - For a tenant with its own Worker, saving also starts the operation that delivers the tier: a sync for a synced tenant, a redeploy for any other.

## 0.46.1

### Patch Changes

- d618b38: Show only the raw UTC value in date tooltips, instead of repeating the full local date before it.
- f2b3a6a: Remove the "Universal Login experience" select from the Prompts page. The classic login no longer exists, so the choice had no effect. The "Last used" badge description now covers every login method, not only social connections.
- bf5b6fb: Remove the copy button from ID columns in tables, where it got in the way of clicking the row. Detail pages keep theirs.
- 52b586b: Stop returning and logging the tenant setting `mfa.twilio.auth_token` in clear text.
  - The tenant endpoints return `********` in its place, as the Guardian Twilio endpoint already did. A tenant export that includes credentials still contains the token. Code that read the token from `GET /tenants/settings` or `GET /tenants` no longer gets it.
  - A tenant write that leaves the token out, blank or as `********` keeps the stored one, so saving a whole tenant record back is safe. The Guardian Twilio endpoint now trims the token too, so whitespace alone no longer replaces it.
  - Audit events redact `auth_token`, and `twilio_token` as well.
  - `@authhero/multi-tenancy` now requires `authhero` 10.8.1 or later as a peer.
  - The admin UI shows the masked token as an empty field with a "Leave blank to keep the current value" hint.

- 571e5de: The user menu shows your initials on AuthHero yellow when you have no picture of your own, instead of a color that differs per user.
- Updated dependencies [213e796]
- Updated dependencies [66c0724]
- Updated dependencies [20074df]
- Updated dependencies [561c911]
- Updated dependencies [f19df6a]
  - @authhero/adapter-interfaces@4.50.0
  - @authhero/widget@0.45.14

## 0.46.0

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

- fcb89bb: Warn on the action create and edit pages when the code does not export the handler that the selected trigger runs, with a one-click switch to the trigger it does export. The warning does not block saving. The trigger select now says when each trigger runs, and the hook create page explains why no action is offered when none supports the chosen trigger.
- eaf6bd6: The application page's login button is now called "Try login" and, without a ready custom domain, opens the login on the tenant's own host (`{tenant}.{issuer host}`) when that host answers discovery for itself. Installs without wildcard DNS or a certificate keep the previous address. The dashboard's "Login domain" and "Try login" use the same lookup.
- e827663: Show who acted as whom in the log list and the log details.
- Updated dependencies [e827663]
- Updated dependencies [0abfa4a]
- Updated dependencies [0abfa4a]
  - @authhero/adapter-interfaces@4.49.0
  - @authhero/widget@0.45.13

## 0.45.1

### Patch Changes

- 8235ff9: Don't send an empty `PATCH /api/v2/branding` when a save only changed the theme (for example picking a theme preset). The admin now skips the branding request, reads the tenant's own branding for the form instead, and leaves its branding ownership as it was, so a theme-only save no longer creates an empty branding row.
- 39d9d80: The test-login button keeps using `/u2/info`, which older AuthHero servers require; `authhero` now serves the login under `/u` and accepts both addresses.

  **Upgrade note:** if a proxy or firewall in front of the auth server picks out the login by its path, allow `/u/*` as well as `/u2/*`.

- Updated dependencies [39d9d80]
  - @authhero/widget@0.45.12

## 0.45.0

### Minor Changes

- 577e5df: Add color presets to the Theme tab. Picking one fills every light and dark color and the page background colors in the form; fonts, borders, layout and images stay, and nothing is saved until Save.

### Patch Changes

- 75e0d04: Explain what custom connections are for in the create form, and refuse `external` and values containing `|` as a custom strategy.
- dd91b3b: The admin's test-login link uses `prompt=login` instead of `screen_hint=login`, so it still forces the login page but now shows the signup link, as real users see it.
- Updated dependencies [721f5d6]
- Updated dependencies [c9d9837]
  - @authhero/widget@0.45.11
  - @authhero/adapter-interfaces@4.48.0

## 0.44.3

### Patch Changes

- 78b191e: Simplify the tenant creation copy to say a new cluster will be created for the tenant.

## 0.44.2

### Patch Changes

- Updated dependencies [6145aa4]
  - @authhero/adapter-interfaces@4.47.0
  - @authhero/widget@0.45.10

## 0.44.1

### Patch Changes

- Updated dependencies [8b3d70e]
- Updated dependencies [2ebba43]
  - @authhero/adapter-interfaces@4.46.0
  - @authhero/widget@0.45.9

## 0.44.0

### Minor Changes

- 2288ae4: Configure OIDC Back-Channel Logout on an application: a "Back-Channel Logout URI" field (https only) on the Details tab, stored as `oidc_logout.backchannel_logout_urls`.

  Saving an application now sends only the fields that changed instead of the whole record, and no longer writes `client_metadata.email_validation: "disabled"` to applications that never had it set.

- f2c31cd: Connection pages show the real URLs to register at the identity provider instead of an `{auth-domain}` placeholder: the callback URL of OAuth/OIDC connections and the ACS and SP metadata URLs of SAML connections, on the host the admin reaches the tenant on, plus a second callback/ACS URL for logins on the tenant's ready custom domain (callbacks stay on the host a login starts on). The client SSO tab gets an "IdP entity ID (issuer)" field for `addons.samlp.issuer`.

### Patch Changes

- 6293848: Saving a connection sends only the fields that changed instead of echoing the whole record, so locked and read-only fields (`is_system`, `scope`, `override`, `enforce`, `*_hint` options) are no longer posted back and concurrent edits to other fields are not overwritten. A changed `options` object is still sent whole, as the API replaces it.
- 2a44486: Keep the HTTP status of a refused request on multi-tenant deployments. The organization-scoped client dropped it, so a "not set up yet" 404 showed as an error: a Google Workspace connection without directory sync showed "Directory provisioning configuration not found" instead of the **Enable directory sync** button, and a connection without SCIM failed the same way. Other checks for a missing route or a refusal (universal login template, tenant operations, rollouts, tenant deployment options and creation limit, inherited branding) now read the status the same way.
- a541041: Mask secrets in the admin's JSON views and exports. The Raw JSON tabs, the JSON copy and download actions, the CSV exports and the "Try connection" result now show secret values (client secrets, passwords, tokens, private keys, provider credentials) as their first 4 characters followed by `••••••••`, so a pasted record no longer leaks them. The Management API is unchanged. Secret fields in forms gained a copy button, and a resource server's signing secret can be read from its Details tab.
- 787a197: The tenants empty state asks a user who cannot create a tenant yet because their email is not verified to verify it, instead of telling them to ask an admin.

## 0.43.2

### Patch Changes

- 9c1bec6: Add a **Skip HRD for plus-addresses** toggle (`options.hrd_skip_plus_addresses`) to the connection edit form.

  Also keep a Google Workspace connection's `map_user_id_to_id` in the saved options instead of leaving it out.

## 0.43.1

### Patch Changes

- 3d2d428: Fix broken images in two admin previews. The Universal Login preview opened in a new tab now resolves server-relative URLs (the built-in logo, powered-by mark, font and widget script) against the API origin, as the inline preview does. The email template preview now shows a logo only when it is an absolute http(s) URL, as sent emails do, so the built-in relative logo no longer renders as a broken image.
- Updated dependencies [3a5654f]
- Updated dependencies [bad3ac4]
  - @authhero/adapter-interfaces@4.45.0
  - @authhero/widget@0.45.8

## 0.43.0

### Minor Changes

- 7fbb852: Polish the dashboard for 1.0.
  - Destructive actions ask before they run, and singleton pages no longer offer a Delete that fails.
  - Lists explain an empty resource and tell a failed load apart from an empty one, with a retry. A search that matches nothing says so and offers to clear the filters, and empty tables in tabs say they have nothing yet. Edit pages show a skeleton while loading, and error toasts carry the server's message.
  - Search now works in the roles, APIs, email templates, log streams and flows lists, and lists without filters no longer show a disabled "Add filter" button.
  - Long forms, create pages and detail tabs are grouped into sections on their own cards. Every table has the same bordered frame, roomier rows, smaller grey header labels and the ID column first.
  - Dates are shown as readable local dates and times instead of ISO timestamps; recent activity such as logs shows relative times, and hovering a date shows the exact moment, including UTC.
  - IDs are shown in monospace with a copy button, and labels spell ID, IP, URL and URI in capitals. Create pages use the singular name ("Create application"), and a user's page is headed by their name or email instead of their ID.
  - The Team page gets search, paging, an error state and guards against removing yourself or the last member. Tenant settings validate their fields and gain the default application, logout URLs, non-persistent session lifetimes and device flow settings.
  - The browser tab names the section of the admin you are in ("Users - AuthHero Admin").
  - Custom pages share one header style, and icon buttons and form fields have accessible names.
  - List pages have one Export menu (CSV of all matching rows, JSON of the page or selection) instead of separate Export and JSON buttons.
  - Titles, sidebar entries, tabs and field labels use sentence case; the first tab is Details and the last Raw JSON on every record page.
  - Connections, applications, actions, custom domains and log streams can be filtered (strategy, type, trigger, status).
  - The dashboard shows linked stat cards (users, active users, logins, applications) with the change from the previous 30 days, one activity chart with a 7, 30 or 90 day switch, a tenant health checklist, tenant info with Try login, and recent activity in the Logs table. The chart now really loads 90 days.
  - A new tenant's dashboard is calmer: the chart and recent activity say there is no activity yet, the applications card counts the tenant's own applications (as Get started does), tenant health calls open items recommended, and the header's Create application stays away while Get started shows. A tenants list that fails to load says so with a retry instead of showing an empty table.
  - The Logs table shows each event with a Success, Failed, Warning or Info badge, links the user, and names the application.
  - States are coloured badges (green, amber, red, grey); inline messages share one Notice style and toasts are plain cards with a coloured icon.
  - Buttons follow one rule: black for the main action (Create on every list), white for the rest, solid red only to confirm a delete. View switches (Form/JSON, Table/JSON, Light/Dark) are one small pill switch.
  - Every record page has the same header: its name (the same as its breadcrumb), its badges beside it, and one line with ID, created and updated.
  - Removing a row (members, grants, scopes, routes, permissions, organizations, identities) always asks the same way and reports the server's error.
  - Selects show "Select…" when nothing is chosen.

### Patch Changes

- 32fac77: The dashboard makes fewer and lighter requests: its cards share one request for the tenant settings, clients and custom domains (cached on revisit), recent activity and the getting-started login check no longer ask the server to count every log, and each stat card shows as soon as its own data arrives.

## 0.42.1

### Patch Changes

- Updated dependencies [b29432e]
  - @authhero/widget@0.45.7

## 0.42.0

### Minor Changes

- 737e27f: Edit metadata in a key-value table or as JSON. User metadata, app metadata, application metadata and organization metadata now share one editor: a table with a row per key for everyday edits, and a JSON tab to paste or copy the whole object. Nested objects and arrays are kept and shown read-only in the table. Invalid JSON and duplicate or missing keys are shown inline and block saving, and an empty value is saved as `{}`, never `null`. Organizations can now edit their metadata in the admin.

### Patch Changes

- 5a90507: The connection field of a token exchange profile shows the right user id for `oidc`, `okta`, `oauth2` and `samlp` connections, which includes the connection name.
- Updated dependencies [f3106ea]
  - @authhero/adapter-interfaces@4.44.0
  - @authhero/widget@0.45.6

## 0.41.0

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

### Patch Changes

- Updated dependencies [77a1340]
- Updated dependencies [1e64f3f]
- Updated dependencies [516e2f7]
  - @authhero/adapter-interfaces@4.43.0
  - @authhero/widget@0.45.5

## 0.40.0

### Minor Changes

- f2ec0b7: Add a Provisioning tab to SAML, OIDC, Okta and Entra connections for SCIM: turn SCIM on and off, copy the SCIM endpoint URL, edit the user id attribute and attribute mapping (with reset to the server's default), and create, list and revoke SCIM tokens, with the token secret shown once. The SAML details tab gets an attribute mapping editor (`fieldsMap`) and additional signing certificates (`signingCerts`) for certificate rotation, each certificate showing its validity.

### Patch Changes

- e1984fc: Align the client endpoints with Auth0's `read:client_keys` scope. `client_secret`, `encryption_key`, `signing_keys` and `client_authentication_methods` are now write-only fields for callers without `read:client_keys` (or `read:client_credentials`):
  - `GET /api/v2/clients` (including `include_totals` and checkpoint paging), `GET /api/v2/clients/{id}` and the response of `PATCH /api/v2/clients/{id}` leave them out unless the token holds one of those scopes. A token with `read:client_keys` and without `read:clients` can now read clients too, as in Auth0.
  - Filtering (`q`) or sorting on one of these fields needs the same scope; without it the request fails with `400 invalid_query_string`.
  - `POST /api/v2/clients` still returns the new client with its `client_secret`.
  - Writing these fields needs the matching key scope, as in Auth0. `PATCH /api/v2/clients/{id}` that changes `client_secret`, `encryption_key` or `signing_keys` needs `update:client_keys`, and one that changes `client_authentication_methods` needs `update:client_credentials` (or `update:client_keys`). `POST /api/v2/clients` with a chosen `client_secret`, `encryption_key` or `signing_keys` needs `create:client_keys` (or `update:client_keys`), and with `client_authentication_methods` `create:client_credentials` (or `create:client_keys`). Without the scope the request fails with `403 insufficient_scope`. Sending back the stored value, an empty value where none is stored, or a blank `client_secret` is not a change and needs no extra scope; a generated secret on create needs none either.
  - `PATCH /api/v2/clients/{id}` writes only the fields in the request body. It no longer fills in the schema defaults for the fields left out, which reset them and generated a new `client_secret`. An empty `client_secret` keeps the stored one.
  - Admin UI: when the secret is not returned, the client details show that it is hidden and saving the form keeps it. With client credentials, the admin asks for `read:client_keys` and falls back to its previous scopes when the client's grant does not include it.

  **Upgrade note:** integrations that read `client_secret` (or the other fields above) from these endpoints need `read:client_keys`, and integrations that set them need the write scopes above. Grant them to their client grant or role before upgrading. The `Tenant Admin` and `Tenant Owner` roles created by `seed()` and the multi-tenancy package hold every Management API scope (apart from operator-only ones for owners), these included, so they are unaffected. `syncManagementApi` grants a scope to the admin role only when the Management API resource server did not define it yet; where the resource server has it and the role does not, the sync reports it as `notGranted`, and you can grant it with `grantScopes`, for example `grantScopes: ["read:client_keys", "update:client_keys"]`.

- c3f0117: User ids of `oidc`, `okta` and `oauth2` connections now include the connection, as in Auth0: new users get `{strategy}|{connection name}|{sub}` (for example `oidc|corporate-oidc|248289761001`), like `samlp` users already do. A login matches users of its own connection only, both by id and by email.
  - Existing users keep their `{strategy}|{sub}` id. A login still finds such a user when the user belongs to the connection the login comes through.
  - `POST /api/v2/users` and Custom Token Exchange `setUserByConnection` on `oidc`, `okta`, `oauth2` and `samlp` connections build the same id a login does, and `POST /api/v2/users` stores the connection's name.
  - The name of an `oidc`, `okta`, `oauth2` or `samlp` connection can no longer be changed (`PATCH /api/v2/connections/{id}` answers 400), as in Auth0. The admin UI shows the name of such a connection read-only.
  - When a first login on an `oidc`, `okta`, `oauth2` or `samlp` connection cannot store its user because a user of another connection has the same id, email or username, the login returns to the login page with `access_denied` instead of answering with a bare 409.
  - A login on an `oidc`, `okta`, `oauth2` or `samlp` connection requires a user id (subject) from the identity provider; an empty one returns to the login page with `access_denied`.
  - The account pages compare identities on the full id after the provider, so ids with more than one `|` show correctly.

  **Upgrade note:** someone who signs in through two `oidc`, `okta` or `oauth2` connections of the same strategy now has one user per connection, unless the users are linked. Email addresses are still unique per provider, so when the second connection asserts an email that a user of the first connection already has, the login through the second connection is refused: it returns to the login page with `access_denied`, and a failed-login log entry names the existing user and its connection. To let such a person keep signing in through both connections with one account, create the second connection's user without an email (`POST /api/v2/users` with that connection and the subject as `user_id`) and link it to the existing user (`POST /api/v2/users/{id}/identities`).

- b7f5fff: Management API alignment with Auth0 for write-only fields and partial updates:
  - Proxy routes return `password_hint` for a `basic_auth` handler's password and `request_hint` for a `headers` handler's request header values instead of the values, also in the failed-events listing. A write keeps a stored value it leaves out or sends blank, a write that changes the upstream must send kept request header values again (400 `invalid_body`), and so must a write whose handlers of a type no longer match the stored ones one-to-one.
  - A connection PATCH that keeps a stored `client_secret`, `app_secret`, `twilio_token` or `configuration.client_secret` while changing a field that decides where it is sent (endpoints, issuer, domain, Microsoft tenant, Twilio account, strategy) must send the secret again (400 `invalid_body`). The admin connection form marks the secret field when this happens.
  - PATCH routes for connections, the email provider, email templates, flows, hooks, migration sources, organizations and their enabled connections, prompts, proxy routes and resource servers only write the fields in the request, so schema defaults no longer reset stored values.
  - `PATCH /connections/{id}/clients` skips platform-managed clients, as `PATCH /clients/{id}/connections` does.
  - Multi-tenancy: a role's permissions and an action's deploys follow the lock of a system or synced entity. A tenant keeps enabling its own clients on inherited connections.

- 8bd57e1: Apply a connection's SCIM attribute mapping. Inbound SCIM now writes and reads users through the stored `mapping` (Auth0's `{ scim, auth0 }` format): core and enterprise-extension attributes, filtered multi-valued paths, and root profile fields or `app_metadata` / `user_metadata` paths as targets. `userName` filters and uniqueness use the mapped field, filters on unmapped attributes answer `invalidFilter`, and a PATCH `remove` clears the mapped field. Mappings are validated when written: unknown SCIM paths, identity or internal user fields and unsafe metadata paths are refused with a `400`. An empty or default mapping keeps the existing behaviour. PATCH paths qualified with the enterprise schema URN are supported, and `active` sent as the string `"False"` now deactivates the user.
- e0f58a5: Deprecate the classic universal login at `/u` (#1742). Every application now uses the widget login at `/u2` unless it is explicitly pinned to `/u`: an unset `flags.universal_login_version` on the tenant now means `/u2` (it used to mean `/u`). Only `"1"` on the tenant, or `client_metadata.universal_login_version = "1"` on an application, keeps `/u`. Requests served by `/u` log a deprecation warning once per tenant and carry an RFC 9745 `Deprecation` header. `login-migration rollback` now sets the tenant flag to `"1"` instead of removing it, and `check` reports a tenant without the flag as on `/u2`. The admin's "Use the widget login (/u2)" switch is on for tenants without the flag. `/u` and the classic login pages are removed in the next major release (10.0).

  **Migrating:** tenants that rely on the old default (no flag, no application override) move to `/u2` on upgrade. Before upgrading, make sure the widget bundle is served at `/widget/*` (through `widgetHandler`, or as static files under `/widget/` or `/u/widget/`); without it the `/u2` pages can't start. Confirm that `GET <base-url>/widget/authhero-widget.esm.js` returns the widget bundle (for example with `curl`; this works for any database, D1 included), and complete one login on `/u2` before upgrading. On a kysely database, `DATABASE_URL=... pnpm authhero login-migration check --all --base-url <url>` (run from a checkout of the authhero repository) also probes the URL, but it only confirms that some JavaScript is served there. To keep a tenant on `/u` for one more release, set its flag to `"1"` before upgrading with `PATCH /api/v2/tenants/settings` and `{"flags":{"universal_login_version":"1"}}`. Don't use `login-migration rollback` from an earlier version for this: it removes the flag, which now means `/u2`. See https://docs.authhero.net/customization/login-version.

- 9b234e2: Allow printable Unicode in group names, through SCIM `displayName` and the Management API alike. A name is 1–128 characters counted in code points, so `Säljare`, `営業チーム` and `🚀 Launch` are valid; control characters, line breaks, bidi controls, invisible format characters and unpaired surrogates are rejected with `400`. Names are stored and returned exactly as sent (no trimming or Unicode normalization) and compared exactly. Auth0 allows only printable ASCII, so such a group cannot be moved to Auth0 as it is; every name Auth0 accepts is still accepted. The rule is defined once as `groupNameError` in `@authhero/adapter-interfaces`. SCIM filters now also decode JSON `\uXXXX` escapes in string values. Compound SCIM `/Groups` filters now compare values exactly, like the targeted `displayName`/`externalId` lookups, instead of lowercasing them.
- ce24906: Microsoft Entra ID (`waad`) logins now match users of their own connection only, and use the email from Microsoft only when the connection names one directory. User ids stay `waad|{sub}`.
  - A login finds a user by id only when the user belongs to the connection the login comes through, also after a lost race on a first login. A user of another connection is never signed in, updated or linked; the login returns to the login page with `access_denied` and a failed-login log entry.
  - When `options.realms` is a directory (tenant) id or a domain, a login whose subject is not known yet also finds a user of the connection by email or username, if the ID token was issued by that directory (`tid` and `iss`).
  - When `options.realms` is unset, `common`, `organizations`, `consumers` or not a directory id or domain, logins match the subject only and the email is stored with `email_verified: false` (also for returning users), so it is not used for account linking. A linked primary's `email_verified` is left as it is. The same applies when the token has `xms_edov: false`. With a directory id or a domain, `email_verified` comes from the token as before.
  - A login without a subject is refused.
  - `POST /api/v2/users` on a `waad` connection stores the connection's name, also when the caller passes the connection's id, so the login finds the user. The id stays `waad|{user_id}`.
  - `options.realms` is trimmed before it is sent to Microsoft.
  - The admin UI calls the `waad` field "Realms" and explains it; the docs describe the matching rule and what to do when a sign-in is refused.

  **Upgrade note:** someone whose `waad` user belongs to a different connection than the one they now sign in through, or who was created in advance and signs in through a connection without a directory in Realms, is refused until an administrator sets Realms to the directory, links the identity, or moves the user. Users who signed in before through the same connection are not affected.

- Updated dependencies [0c40e39]
- Updated dependencies [f9974be]
- Updated dependencies [9b234e2]
  - @authhero/adapter-interfaces@4.42.0
  - @authhero/widget@0.45.4

## 0.39.0

### Minor Changes

- ec64dc9: Email provider page: add a Cloudflare option (no credentials; sends through the server's `emailService` adapter). A stored row with an unlisted provider name is now shown and kept on save, and the config-inheritance fields (`scope`, `override`, `enforce`) are preserved, so editing an inherited Cloudflare row doesn't break it.
- 3368ade: Nested groups and effective access in the admin UI (#1883 phase 2).
  - A **Nesting** tab on the group page shows the parent group, nests the group in another one or moves it back to the top level, and for tenant groups lists, adds and removes child groups. The **Members** tab lists users only.
  - An **Effective access** tab on the user page lists every role and permission the user gets, per API and organization, and where each comes from: direct, a role, or a group with how far up the tree it sits.
  - An API's **RBAC** tab sets the groups claim (tenant default, on or off) and the maximum number of permissions in a token. **Settings → Feature flags** sets the tenant default for the groups claim.

- 4adcb72: User groups in the admin UI (#1883).
  - **Identity → Groups**: list and search groups, create tenant groups, and edit a group's details, members and roles. Roles can be assigned at tenant level or per organization. Connection groups from SCIM are shown with their name, external id and members read-only.
  - A **Groups** tab on the user page lists the user's groups, and one on the role page lists the groups holding the role at tenant level.

- a150754: Database connections get two new options, both stored in the connection options (no migration):
  - `options.non_interactive`: the connection's users are created only by server-side flows (custom token exchange, including its action profiles, and the Management API) and sign in through session transfer. The connection is never offered for password login, signup or password reset, whatever its place in an application's connection list, and `/authorize?connection=`, the `/co/authenticate` realm and `/dbconnections` refuse it like a connection the application doesn't enable. Enabling it on an application lets that application accept session transfers for its users.
  - `options.disable_self_service_change_password` (Auth0): hides the "Forgot password" link, sends no reset email and makes `/dbconnections/change_password` answer `400 invalid_request`.

  Auth0 parity for `disable_signup`: `screen_hint=signup` no longer overrides it on the universal-login signup screens, and custom token exchange creates users in a connection with `disable_signup` (or `non_interactive`) whether or not the exchange application enables that connection. When a validate-registration hook, action or webhook, or a pre-registration hook or action, refuses a user created by custom token exchange, the token endpoint answers with an OAuth error body (`access_denied`).

  Both options are available in the admin UI's database connection settings.

### Patch Changes

- 09af5d3: Default powered-by logo link now points to https://www.authhero.net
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
  - @authhero/widget@0.45.3

## 0.38.2

### Patch Changes

- Updated dependencies [9d04975]
  - @authhero/widget@0.45.2

## 0.38.1

### Patch Changes

- f2ff306: Branding gets `powered_by_logo_link_url`, where the powered-by mark in the login page footer links to (opens in a new tab). Only an absolute http(s) URL is used; anything else leaves the mark without a link. On the built-in AuthHero mark it replaces the authhero.net link. The kysely, drizzle and DynamoDB adapters store it, in a new nullable column: run the kysely migration `2026-12-10T12:00:00_branding_powered_by_logo_link` or the drizzle migration `0030_branding_powered_by_logo_link` before saving it.

  A child tenant inherits the link together with the powered-by logo: only while it has no powered-by logo of its own, so a child's logo never links to the control plane's site. The admin Branding page edits it as "Powered-by logo link" under the powered-by logos.

- Updated dependencies [f2ff306]
  - @authhero/adapter-interfaces@4.40.0
  - @authhero/widget@0.45.1

## 0.38.0

### Minor Changes

- c6c04d7: Group the theme fields on Branding → Themes by what they affect: Colors, Page, Widget, Buttons and inputs, Typography and Other, with the rarely needed Auth0 compatibility fields last and collapsed. Each colour, the page background, the background image and the logo show their light and dark value side by side, and editing a dark field switches the preview to dark. The Page group and the Style tab link to the Universal Login template, which places the page chrome (header bar, theme switch, language picker). Stored values are kept and the Raw JSON round-trip is unchanged.
- c6c04d7: AuthHero default branding, a designed dark theme, and dark mode off by default.

  The built-in defaults are now AuthHero's own look instead of the previous purple theme and its externally hosted logo, favicon and font:
  - Palette: ink (`#18181B`) text and primary buttons on white with a warm grey page (`#F5F5F4`) in light mode; saffron (`#FFC93C`) buttons, links and focus on zinc surfaces (`#1C1C1F` card, `#111113` page) in dark mode. `DEFAULT_THEME` now has explicit `colors_dark` and a dark page background.
  - Logo, favicon and font (Familjen Grotesk, SIL Open Font License) are served by the package itself at `/assets/brand/*` and `/assets/fonts/*` (next to tenant uploads, not tied to a login version), and ship in `dist/assets/assets/` for deployments that serve static assets. No external CDN is used.
  - The built-in AuthHero logo, favicon, font and a "Powered by AuthHero" mark (`/assets/brand/authhero-powered-by.svg`, with a dark variant) fill every branding field a tenant leaves unset, field by field: the tenant's own value, then its control plane's, then the built-in one (the theme's logo and font win over the branding's). A fresh install looks branded without configuration, and a tenant that sets only its primary colour keeps the AuthHero assets and follows them when they change. Turn this off with `init({ builtInBranding: false })`.
  - `DEFAULT_THEME` no longer sets `fonts.font_url`; the built-in font comes in as `branding.font.url`. A tenant without a stored theme that sets its own branding font now gets it (the default theme's font used to win), and `builtInBranding: false` loads no built-in font. The classic pages (`Layout`, `AuthLayout`) load the branding font the same way, including a font-file URL, instead of always using the package font.
  - A tenant's favicon still only shows on its custom domain; the shared auth domain now shows the built-in AuthHero favicon instead of none (and none with `builtInBranding: false`).
  - The u2 login footer now also shows `branding.powered_by_logo_url` when the deployment sets no `poweredByLogo` in code; `poweredByLogo` still wins.

  Dark mode is now opt-in, and nothing is derived from the light colours:
  - With `branding.dark_mode` unset the login page is light and has no theme switch (a stored `dark_mode_toggle: true` no longer turns it on by itself). Setting `dark_mode` to `auto`, `light` or `dark` turns dark mode on, with the switch shown unless `dark_mode_toggle` is `false`.
  - In the dark scheme every colour the theme leaves unset comes from the AuthHero dark palette, and the page background from the AuthHero dark background (a background image stays). A dark primary set by the tenant carries its hover and focus colours and gets a readable label.
  - An organization's primary colour also replaces the dark primary (lightened until it reads on the dark card); its logo and page background replace the dark variants.

  Admin: Style > Color scheme has "Off (light only)" as the default, and the visitor switch only shows while dark mode is on. Themes > Dark shows the colours the login page uses ("Default" until you set your own, then "Custom"), with "Reset to default" per field and per colour group, and the contrast warnings cover the dark palette. "Generate from light" is gone. Logo URL (dark) and Background Color (dark) show what is used when they are empty.

  **Compatibility:**
  - Tenants with stored branding or theme values keep them and render unchanged in light mode.
  - Tenants that leave `dark_mode` unset now always get the light scheme; visitors whose system is set to dark no longer see a dark page.
  - Tenants that turned dark mode on and have their own light colours but no dark colours used to get a dark palette derived from their light colours; they now get the AuthHero dark palette. Store `colors_dark` on their theme to keep a brand-coloured dark scheme.
  - `GET /api/v2/branding` returns only what the tenant stores (`{}` when nothing is stored) instead of the built-in defaults, and the admin no longer saves an unchanged built-in or inherited theme. The admin shows the built-in assets and colours as the fallbacks of empty Style fields; `GET /api/v2/branding/inherited` reports `built_in_branding`. Saving in the admin used to store the defaults as the tenant's own values, so the tenant stopped following later default changes. Tenants that saved this way keep the old default values (for example `/u/brand` logo URLs); clear them in the admin to follow the defaults again.
  - Tenants that store branding without a logo, favicon, font or powered-by logo (and whose theme sets no logo or font) now show the AuthHero ones in their place. Deployments that don't want this should set `builtInBranding: false` before upgrading, or set those fields on the control plane.
  - Tenants that rely on the built-in defaults (no stored theme or branding) get the new AuthHero look. Deployments that want to keep a custom look should set it on the control plane before upgrading (child tenants inherit it), or store it on each tenant that relies on the defaults.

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

### Patch Changes

- f338992: Branding page polish: the menu item says "Branding" instead of "Brandings", the breadcrumb is just "Branding" instead of "Brandings > #branding", and the Delete button is gone. Branding is a per-tenant singleton with no delete endpoint, so the button only produced a 404. `TextInput` no longer passes its `parse` prop on to the DOM input. In the Typography group each text style is one field, with its unit (px or %) inside the input and a Bold toggle at its end, two styles per row when the form column is wide enough. The color scheme is one select instead of a "Color scheme" box with a Dark mode select and a "Let visitors choose light or dark" switch: "Always light" (the default), three "On" choices that show the theme switch, and "Always follow the visitor's system" and "Always dark", which lock the scheme and hide the switch. It writes `dark_mode` and `dark_mode_toggle` together, and a locked light scheme (what tenants moved to /u2 get) shows as "Always light". When the page is always light, the Theme tab says so and tones down the dark field labels; the fields stay editable and can be checked with the preview's Dark switch. The page no longer scrolls past its content on the Theme and Universal Login tabs, where hidden form controls of a switch or select stretched the document. Empty "Page background type" and "Logo placement" selects show their default ("Solid", "Inside widget"). An empty theme logo or font shows what the login page uses instead (the Style tab's value or the AuthHero default). Headings use sentence case, and the tab row scrolls instead of wrapping in a narrow column. A color's reset (×) sits inside its hex field, so light and dark fields line up. Selects no longer show a clear (×) button, which only blanked a value that was never saved. On the Style tab, the primary color, page background, logo and font show the theme's value ("From the theme") where the theme overrides them, instead of an empty field, and say when the field's own value is not used. Every numeric field shows its unit inside the input: px for logo height, border weights and corner radii, and ° for the gradient angle. Color swatches are round, as tall as the input, and filled entirely by the color, without the browser's grey picker frame. The Theme tab no longer shows fields the login page doesn't use: Captcha theme (the widget has no captcha yet), Logo placement (its header-bar value is deprecated in favour of the template's logo tag, and None duplicates Logo position) and the theme's display name. They can still be set through the API. The Theme tab drops its "the theme is the source of truth" notice, now that the Style fields show the theme's values, and the always-light notice, the Assets note and the Colors description are one line each. Raw JSON tabs across the admin show the record in a read-only code editor with syntax highlighting that follows the admin's light or dark mode. The Universal Login template is edited in a code editor with Liquid highlighting, and the editor and the template variables sit in cards like the rest of the page. On the Style tab, the primary color and the color scheme sit in a Colors card above the page background, and the Themes tab is renamed Theme. On a tenant that inherits from a control plane, the page names that tenant and says where each value comes from: theme values show "From main's theme" (with the control plane's id), inherited dark colors are marked Inherited instead of Custom, the Universal Login tab says when the built-in template is used, the legal links say they are not inherited, and Raw JSON shows only what the tenant stores. The color scheme's help text describes the selected choice. An inherited theme or Universal Login template is read-only, with a "Customize for this tenant" button that unlocks it for editing a copy. Locked fields are greyed out and can't be clicked, and a locked template editor is dimmed but can still be scrolled and copied from; dark color badges are hidden while the theme is read-only, and "Reset dark to default" is now "Reset dark colors". "Always light" is saved as a locked light scheme, so a child tenant can choose it over a control plane that offers dark mode. After saving, the form keeps the inherited values and the theme instead of showing only what the tenant stores until a reload. The save bar now hides when every edit is undone and after a save; it stayed up on forms whose record lacks some of their fields.
- afeb82f: On the Branding page, Cancel in the save bar now discards the unsaved edits, including those in the Theme tab's JSON editor. Before, it went back in the browser history, which on this page did nothing. An empty "Favicon URL (dark)" says "Using the light favicon" and shows that icon, like the dark logo field.
- 5445b5c: Branding gets `powered_by_logo_url_dark`, the powered-by mark of the login footer in dark mode, stored by the kysely, drizzle and DynamoDB adapters. Adds a nullable column through a drizzle migration (`0029_branding_powered_by_logo_dark`) and a kysely migration (`2026-12-09T12:00:00_branding_powered_by_logo_dark`). A child tenant inherits it like the dark favicon: only while it has no powered-by logo of its own. The admin Branding page edits it under the powered-by logo; when empty it shows what dark mode uses (the light logo, or the AuthHero dark mark).
- 6f4662b: Remove the remaining vendor-specific defaults. Emails no longer fall back to a hard-coded support URL when the tenant has no `support_url`; the built-in templates now leave the support sentence out in that case instead of rendering an empty "Contact us" link, and the email copyright line uses the tenant name. The classic `/u` pages render inline SVG icons instead of loading an icon font from an external host. Unused locale keys are removed. The admin client "Login" button falls back to the connected auth domain instead of a hard-coded host.
- Updated dependencies [5445b5c]
- Updated dependencies [e1cbf00]
  - @authhero/adapter-interfaces@4.39.0
  - @authhero/widget@0.45.0

## 0.37.2

### Patch Changes

- 3c4486e: Require dedicated tenant-data permissions for backups and restores. Existing tenants must register and grant `read:tenant_data` to backup operators and `create:tenant_data` to restore operators before they obtain new tokens.

  Exports redact stored credentials by default. To preserve them in a backup, grant `read:tenant_data_credentials` and set `include_credentials=true`, or select **Include tenant credentials** in the admin app. Password hashes keep their separate opt-in and permissions.

## 0.37.1

### Patch Changes

- Updated dependencies [3005b5e]
  - @authhero/widget@0.44.1

## 0.37.0

### Minor Changes

- 9e7fb96: Let tenants turn off the light/dark toggle on /u2 with the new `branding.dark_mode_toggle` setting (#1841). When it is `false`, the toggle is hidden in the settings chip, the phone footer and the `authhero:dark-mode-toggle` slot, and the `ah-dark-mode` cookie is ignored so `branding.dark_mode` always applies. Liquid templates get `page.dark_mode_toggle`, and full-document templates apply a fixed light/dark scheme too. Adds kysely and drizzle migrations, DynamoDB fields (which now also store `dark_mode`; partial branding updates now keep fields they omit, like the SQL adapters) and an admin switch. Unset keeps the current behaviour.

### Patch Changes

- Updated dependencies [6949904]
- Updated dependencies [9e7fb96]
  - @authhero/widget@0.44.0
  - @authhero/adapter-interfaces@4.38.0

## 0.36.1

### Patch Changes

- 7d01103: Bundle `@authhero/widget` into the admin instead of loading it from the auth server, so the prompt partials preview works when the server serves widget assets without CORS headers (Cloudflare static assets, CloudFront). The widget now exports its custom-elements build as `@authhero/widget/components/authhero-widget`.
- Updated dependencies [7d01103]
  - @authhero/widget@0.43.3

## 0.36.0

### Minor Changes

- e4f78ea: Add a "Login version" select to the application details tab (inherit from tenant, classic `/u`, widget `/u2`) bound to `client_metadata.universal_login_version`, and a "Use the widget login (/u2)" toggle for the tenant flag `flags.universal_login_version` on the Feature Flags tab.
- b6c7fe7: Close gaps in AuthHero as SAML identity provider:
  - `POST /samlp/{client_id}` accepts AuthnRequests over the HTTP-POST binding, which the IdP metadata already advertised.
  - AuthnRequests are read whatever namespace prefix the service provider uses (`samlp:`, `saml2p:`, default namespace), via the new `parseSamlAuthnRequest`.
  - Signed requests: with the SP's certificate in `addons.samlp.signingCert` (Auth0's setting), AuthnRequests and LogoutRequests must be signed with it. HTTP-Redirect query-string signatures are checked with WebCrypto (`verifyRedirectBindingSignature`), HTTP-POST XML signatures with the configured `samlVerifier`. `require_signed_requests` without a certificate still refuses every request.
  - The IdP metadata's `entityID` is now the issuer the assertions carry, instead of the SP's audience.
  - Admin: the client's SSO tab takes the SP's request signing certificate.

- 5b0c6b8: Add SAML connections (`samlp` strategy): AuthHero can now be the SAML service provider and sign users in through an upstream SAML 2.0 identity provider such as Okta, Microsoft Entra ID or ADFS, with Auth0-compatible options and endpoints.
  - `@authhero/saml`: AuthnRequest builder, HTTP-Redirect encoding with query-string signing (WebCrypto), IdP metadata parser, SP metadata builder and `validateSamlResponse`, which reads the assertion only from signed content and checks signature, InResponseTo, recipient, audience, issuer and validity window. Signatures are checked through the new `SamlSignatureVerifier` interface; `LocalSamlVerifier` (new `@authhero/saml/local-verifier` entry) implements it with xml-crypto and runs on Node.js and on Cloudflare Workers with `nodejs_compat`.
  - `@authhero/adapter-interfaces`: Auth0's `samlp` connection options (`signInEndpoint`, `signOutEndpoint`, `signingCert`, `metadataUrl`, `metadataXml`, `signSAMLRequest`, `protocolBinding`, `user_id_attribute`, `fieldsMap`, `entityId`, …). The user id is taken from `user_id_attribute`, else `fieldsMap.user_id` (as in Auth0), else the NameID; when migrating from Auth0, keep the same setting so users keep their ids.
  - `authhero`: the `samlp` strategy, the ACS on `POST /login/callback?connection=…`, SP metadata on `GET /samlp/metadata?connection=…`, single-use login state against replay, `init({ samlVerifier })`, metadata resolution on connection create/update, and Home Realm Discovery for SAML connections.
  - `@authhero/admin`: SAML fields on the connection details tab, with the ACS URL and entity ID to give the identity provider.

### Patch Changes

- Updated dependencies [5b0c6b8]
- Updated dependencies [e4f78ea]
  - @authhero/adapter-interfaces@4.37.0

## 0.35.1

### Patch Changes

- Updated dependencies [90a194e]
- Updated dependencies [7eacf33]
  - @authhero/adapter-interfaces@4.36.0

## 0.35.0

### Minor Changes

- a94f12c: Replace the `pre-account-action` trigger with a generic `pre-screen` trigger (AuthHero extension; Auth0 has no pre-login trigger).

  `pre-screen` runs before every universal-login screen is shown (`event.transaction.phase: "render"`) and when it is submitted (`"submit"`), on all u2 screens and the classic `/u` pages that have the same screen, including the login screens (identifier, password, passwordless code, signup), password reset, MFA, consent and the account pages. Screens are named with Auth0's Universal Login vocabulary (`login-id`, `login-password`, `reset-password-request`, `mfa-otp-challenge`, ...) plus AuthHero-only names for the account, connect and self-service screens. Actions can continue, `api.redirect.sendUserTo(url, { query })` or `api.access.deny(reason)`. A binding picks its screens in `metadata.screens` (empty = all); render fails open unless the binding sets `metadata.fail_closed`, submit always fails closed. The config callback is `onExecutePreScreen`.

  **Removed:** the `pre-account-action` trigger, the `onExecutePreAccountAction` config callback and their types. No tenant used it. The management API now refuses `pre-account-action` with a 400; hooks still stored with it are ignored, and tenant imports and multi-tenancy syncs skip them with a log line. Its operation names live on as `event.operation` in the submit phase.

  Replacing a trigger's bindings (`PATCH /actions/triggers/{id}/bindings`) now keeps the hook `metadata` of actions that stay bound, so screen filters and custom-provider message types survive a reorder.

### Patch Changes

- Updated dependencies [546f80d]
- Updated dependencies [a94f12c]
- Updated dependencies [4c3426f]
  - @authhero/adapter-interfaces@4.35.0

## 0.34.0

### Minor Changes

- 83b0f98: Admin UI for the `custom-email-provider` and `custom-phone-provider` triggers (issue #1797):
  - Both triggers appear on the Triggers page with starter code.
  - A binding can be limited to chosen message types, and the Triggers page shows what each binding delivers.
  - The email provider page has a "Custom (action)" provider.
  - The email provider and MFA SMS pages show which action delivers which messages, with a link to the trigger.

### Patch Changes

- Updated dependencies [3d07a99]
  - @authhero/adapter-interfaces@4.34.0

## 0.33.0

### Minor Changes

- ea41ccd: Branding editor: simple/advanced themes view (six core colours, the rest derived), a light/dark switch that edits the optional dark overrides (`colors_dark`, `widget.logo_url_dark`, `page_background.*_dark`) with a "Generate dark from light" action, WCAG contrast warnings, colour validation in `ColorInput`, a dark favicon field, and labels explaining that the theme wins over the Style tab. Clearing a field now actually saves (sent as an empty string, which also resets a dark override to derived).
- 1e1340b: Branding preview now renders through the server's own preview endpoint instead of a client-side widget pinned to unpkg 0.41.6. It adds a light/dark toggle (`BrandingPreview` accepts `colorScheme` and `onColorSchemeChange` so the theme form can drive it), OTP, MFA, consent and error screens, and respects the stored template and background image. `WidgetPreview` (prompt partials) loads the widget from the connected server's `/u/widget` and sets data as element properties instead of `dangerouslySetInnerHTML`.
- d70e034: Add an Amazon Data Firehose log stream type. A `firehose` stream (`sink`: `aws_region`, `delivery_stream_name`, `aws_access_key_id`, `aws_secret_access_key`, optional `newline_delimited`) is configured per tenant in the admin UI or the management API, and receives each audit event as one record in the Auth0 log stream payload format, sent with SigV4-signed `PutRecordBatch` calls. The secret key is write-only: never returned by the API, kept when an update omits it, and redacted from the audit log. Invalid sinks are rejected with a `400`. Events over Firehose's 1,000 KiB record limit have their `details` truncated; an event still over the limit after that (because of oversized top-level fields such as `description` or `user_agent`) is logged as an error and skipped, so it is not delivered to the stream. `firehose` is an AuthHero extension, not an Auth0 log stream type.

  `runOutboxRelay` now accepts `pipeline`, so events retried by the cron drain also reach the Pipelines archive. Previously, an event whose inline archive delivery failed was marked processed by the cron drain without being archived. Archive destinations are now built when the app is created, so an invalid `outbox.pipeline` config fails `init()` instead of failing requests after their writes committed.

  `LogsDestination` now recognises duplicate log inserts with the shared `isUniqueViolation` helper, so outbox replays on Postgres (SQLSTATE 23505) and drizzle (whose wrapped "Failed query" errors the old message check missed) are treated as already delivered instead of failing every retry before later destinations run.

- ee57a52: Make a log stream's `http_authorization` write-only, like the Firehose `aws_secret_access_key`. The management API no longer returns it (including Auth0's camelCase `httpAuthorization`) from list, get, create or update. A sink update that omits it or sends an empty string keeps the stored header, a new value replaces it, and `null` removes it. Stored credentials are only carried over when the stream keeps its type. API clients that read `sink.http_authorization` back will no longer see it.

  In the admin UI, the Authorization header field is now a password field. When editing, leave it blank to keep the current header, or use **Remove the stored Authorization header** to clear it.

- 96d3b79: Separate terms and privacy links on the universal login page (#1735, part of #1508). A client's `client_metadata.tos_uri` and `policy_uri` (the DCR names) are now rendered as individual "Terms" and "Privacy Policy" links in the page chip and the phone footer. New optional `branding.terms_url` and `branding.privacy_url` act as tenant-wide defaults for clients that set neither. The existing `client_metadata.termsAndConditionsUrl` keeps working as the terms fallback, so existing tenants render exactly as before. The kysely adapter gets a migration (two nullable `branding` columns), drizzle ships `0025_branding_legal_links.sql`, DynamoDB stores the two strings. The admin gets "Terms of service URL" / "Privacy policy URL" fields on the client Details tab and a "Legal links" section on the Branding tab.

  Legal links accept only http(s) URLs and paths, so a `data:` or other unusable value falls through to the next source, and they are HTML-escaped once (a query string such as `?a=1&b=2` used to be double-escaped in the old terms link).

### Patch Changes

- 44e953a: Fix text sitting low in buttons, inputs and other fixed-height boxes in the admin UI, the docs site and the website. Familjen Grotesk is now self-hosted with corrected vertical metrics instead of loaded from Google Fonts. In the admin, the checkboxes in the add-permissions and similar pickers now line up with their labels.
- bb8bcac: Branding page polish: tabs share one content width and the tab strip wraps instead of clipping labels; below `lg` a "Show preview" toggle at the top stacks the live preview; the dark colour grid uses one column below `xl` and unset colour swatches render as a checkered "none" state instead of black; the Dark mode select shows "Auto (follow system)" when unset; the preview hints when the dark scheme reuses the light logo; in admin dark mode labels, headings, helper text and borders on the branding page have stronger contrast. App-wide, small: the top bar search collapses to an icon below `sm` (no horizontal page scroll at 375px) and the header breadcrumb no longer wraps.
- 3c1aae0: Trim leading and trailing whitespace from provider-issued credentials (connection, client, resource-server and migration-source secrets, Twilio tokens, email-provider keys and log-stream sink keys) when they are written through the management API, and when connection secrets are used for upstream token calls. User-chosen values such as SMTP passwords and action secrets are stored as sent. The admin secret inputs now warn when a value starts or ends with whitespace.
- Updated dependencies [d70e034]
- Updated dependencies [2f19488]
- Updated dependencies [3c1aae0]
- Updated dependencies [96d3b79]
  - @authhero/adapter-interfaces@4.33.0

## 0.32.0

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

- 07ed74e: The client Connections tab lists database connections in their own section, in order, marks the first as the default for password login, and lets you reorder them. Failed admin API requests now report the response's JSON `message` (or the status text) instead of the raw body, and the Connections tab shows it when a save fails.
- 184a658: API errors without a JSON `message` show `HTTP <status>` when the response has no status text (HTTP/2), instead of an empty message.
- Updated dependencies [07ed74e]
- Updated dependencies [1db1dbe]
  - @authhero/adapter-interfaces@4.32.0

## 0.31.1

### Patch Changes

- Updated dependencies [a580312]
- Updated dependencies [96a2910]
  - @authhero/adapter-interfaces@4.31.0

## 0.31.0

### Minor Changes

- b0cb2c3: Branding file uploads (#1738). New optional `StorageAdapter` (`data.storage`) with an R2 implementation in `@authhero/cloudflare-adapter` (`storage: { bucket, publicBaseUrl? }`). `POST /api/v2/branding/uploads/{kind}` validates type, size and content (SVG is checked and served with a restrictive CSP), stores objects under `tenants/{tenant_id}/branding/{kind}/`, and returns a URL. Files are served publicly with cache headers and CORS at `/assets/...`; `publicBaseUrl` only changes the URL returned by the upload API (the `/assets` route stays mounted, and SVGs always use it for its CSP). The admin branding page gets upload buttons for logo, favicon, powered-by logo, font and background image.

### Patch Changes

- 9c185ad: Outgoing email is sent from the template's own `from` if it has one, then the email provider's `default_from_address`. When neither is set it now uses the tenant's `sender_email` and `sender_name`, then the new optional `DEFAULT_SENDER_EMAIL` binding, and last `login@` followed by the hostname of `ISSUER` instead of the whole URL, which gave an invalid address such as `login@https://localhost:3000/`. A sender name with punctuation is sent as a quoted display name. Settings > General in the admin edits `sender_email` and `sender_name` and shows the tenant's `audience` read-only. `sender_email` can now be cleared with `null` in a tenant update; the Kysely and Drizzle adapters store it as unset.
- Updated dependencies [b0cb2c3]
- Updated dependencies [a6e447d]
- Updated dependencies [9c185ad]
  - @authhero/adapter-interfaces@4.30.0

## 0.30.0

### Minor Changes

- 5d51b37: Show a user their own tenant-creation limit. `GET /tenants/creation-limit` returns `{ key, used, limit, source }` for the caller (`limit: null` is unlimited; `source` is `override`, `default` or `none`). The admin shows "2 of 3 tenants used" next to Create in the tenants list and in the create form, and says so when the limit is reached.

## 0.29.2

### Patch Changes

- 87f2e7a: Users can now tick "Remember this device for N days" on the TOTP and SMS challenge screens, and later logins from that browser skip the MFA challenge for that period (#1670). The option appears only when everything that requires MFA for the login allows it: the tenant policy through the new `tenant.mfa.allow_remember_browser` setting (off by default, so nothing changes until a tenant turns it on), and a post-login action through `api.multifactor.enable(provider, { allowRememberBrowser: true })`. `tenant.mfa.remember_browser_lifetime_in_days` sets the period (1–365, default 30); lowering it also shortens devices remembered earlier.

  The browser holds a random token in an `HttpOnly` `{tenant_id}-mfa-remember-browser` cookie; only its SHA-256 is stored, as a new `mfa_remember_browser` code type (no migration). A remembered browser satisfies MFA but is not MFA: no `amr` claim is issued for those logins and the browser session is not marked as MFA-complete. It never skips enrollment, and silent authentication accepts it when the tenant allows remembering. `POST /api/v2/users/{id}/multifactor/actions/invalidate-remember-browser` (Auth0) makes every browser remembered for a user complete MFA again. The admin MFA page has the two new settings.

- Updated dependencies [87f2e7a]
- Updated dependencies [1bdd870]
  - @authhero/adapter-interfaces@4.29.0

## 0.29.1

### Patch Changes

- 829e519: The tenant operations routes on the control plane now check which tenant the caller may reach. Before, any control-plane token with `read:tenant_operations` could read the operations of every tenant, and one with `create:tenant_operations` could enqueue any kind of operation on any tenant.

  Operators still reach every tenant: machine tokens and callers holding `create:tenant_operations`, `create:rollouts` or `admin:organizations`, as long as the token is not scoped to an organization (an organization-scoped token carries its organization role's permissions, which the stock Tenant Admin role fills with every management scope). Everyone else reaches only the tenants whose organization they belong to, the rule `GET /tenants` already uses. A tenant they cannot reach answers `404` on `GET /tenants/{id}/operations` and `GET /operations/{id}`, and on `POST /tenants/{id}/operations`.

  New scope `retry:tenant_provisioning` (added to the seeded Management API scopes): on its own it only allows `{ "kind": "upgrade" }` on a reachable tenant whose `provisioning_state` is `failed`, and any other kind or state is `403`; a second retry while an `upgrade` for the tenant is `pending` or `running` is `409`. `create:tenant_operations` stays the operator scope. The admin's setup page offers Retry to users with either scope. Resource servers seeded before this scope existed need it added; `selfServiceSignup` adds it for you.

  `selfServiceSignup` now also gives the `Tenant Creator` role `read:tenant_operations` and `retry:tenant_provisioning`, so a new user sees the steps and failure reason of their own tenant's provisioning and can retry it. It also adds those scopes to the Management API resource server if it does not define them. **Upgrade authhero and `@authhero/multi-tenancy` together**: an authhero without the reach check would let any holder of `read:tenant_operations` read every tenant's operations.

  Closes #1720.

## 0.29.0

### Minor Changes

- 087b9ba: Add session transfer tokens (Auth0's Native to Web SSO), so a signed-in user can be carried from one application to another in the same tenant, including between sites on different top-level domains.

  An application whose client has `session_transfer.can_create_session_transfer_token` exchanges its refresh token at `POST /oauth/token` with `audience=urn:{domain}:session_transfer` and gets a single-use, 60-second token back in Auth0's response shape (`issued_token_type: urn:auth0:params:oauth:token-type:session_transfer_token`, `token_type: N_A`). The receiving application sends it to `/authorize` as the `session_transfer_token` query parameter or the `auth0_session_transfer_token` cookie, whichever its `session_transfer.allowed_authentication_methods` allows, and the user is logged in without a prompt. A token that is reused, expired, presented from another IP address (`enforce_device_binding`, default `ip`), meant for another organization, or whose parent refresh token is gone falls through to the normal login page and writes a `w` log; it is never an error page. A browser session that belongs to a different user is revoked, and the user is asked to log in.

  `session_transfer` on clients is now typed and validated, and the Management API fills in Auth0's defaults when it is written. Beyond Auth0: any application type may create tokens, a token works on every domain of the tenant, `allow_onward_transfer` lets a transferred login pass the session on again, and `trust_forwarded_ip` lets an authenticated confidential client bind the token to the end user's address from the `auth0-forwarded-for` header. Sessions and refresh tokens created from a transfer record where they came from: revoking the parent refresh token ends them unless the sender turned `enforce_cascade_revocation` off, the receiver gets a refresh token only with `allow_refresh_token`, and that refresh token ends with its session while `enforce_online_refresh_tokens` is on. Post-login hooks receive `event.session_transfer_token` and `event.session.session_transfer`.

  Admin UI: applications that users log in through get a **Session Transfer** tab with the sending and receiving settings. It warns when tokens are accepted in the URL with no device check.

  Adapters: `sessions` and `refresh_tokens` gain a nullable `session_transfer` column (kysely and drizzle migrations included), and `refreshTokens` gains a required `isFamilyActive(tenant_id, family_id)` method, which custom adapters must implement.

### Patch Changes

- 9b5e1fb: The token exchange profile form warns when the selected connection is used for login: an `email` or `sms` connection, whose users would share a namespace with exchanged users, or the `Username-Password-Authentication` database connection, whose password users share ids and emails with exchanged users (a subject equal to a password user's id resolves to that user). It recommends a dedicated database connection. The connection's helper text shows the resulting user id, `<strategy>|<sub>` with the selected connection's actual strategy. The "Password" strategy choice on the connection create page is now labelled "Database".
- Updated dependencies [488ee5a]
- Updated dependencies [087b9ba]
  - @authhero/adapter-interfaces@4.28.0

## 0.28.0

### Minor Changes

- 57667a9: Guide a user from no tenants to a ready tenant (issue #1712). The tenants view shows an empty state instead of an empty table: with `create:tenants` it welcomes the user and offers to create the first tenant, without it it says who can give access. What the screens offer now follows the `permissions` claim of the user's token, so Create, Rollouts and Retry are only shown to users who may use them, and the tenant settings are no longer requested (and retried) without `read:tenants`. The create form lowercases the id as it is typed and checks it as a DNS label, shows the server's refusal on the id field, shows the tenant's hostname when the server sends one, and hides "Parent tenant" when there is nothing to inherit from. A created tenant opens on a setup page that follows its provisioning, shows the steps and the provisioner's error only to users who may read operations, offers a retry on failure to users who may start one, and opens the tenant once it answers. Until the user has a tenant they can open, the layout leaves out the sidebar, the tenant switcher, search and refresh, and the tenants list takes a user whose only tenants are being set up (or failed) to the setup page. A new tenant's dashboard shows a getting-started checklist (an application of its own, a first login, a user, its own branding), worked out from what the tenant has; the card goes away once every step is done, or when dismissed.

  `initMultiTenant` accepts `tenantHostTemplate` (for example `"{id}.auth.example.com"`), served as `tenant_host_template` by `GET /tenants/deployment-options`.

  `GET /tenants` with a search (`q`) for an organization-scoped user now searches every tenant they can access and pages the matches. It used to page their memberships first, so only one page of them was searched, and it combined the search with the tenant ids in a query not every adapter could parse. A search that matches more than 10,000 tenants is refused with 400 rather than answered in part.

- fb6746b: Add the `pre-account-action` trigger (AuthHero extension, issue #1700). It runs when a user starts a self-service account operation (change email, update profile, password reset, MFA or passkey enrollment and removal, unlinking an identity, deleting the account) and lets an Action send the user elsewhere with `api.redirect.sendUserTo(url)` or stop the operation with `api.access.deny(reason)`. Use it for users whose identity is owned by another system, for example users who sign in through custom token exchange. Configure it with code Actions bound to the trigger or the `onExecutePreAccountAction` config hook.

### Patch Changes

- Updated dependencies [fb6746b]
  - @authhero/adapter-interfaces@4.27.0

## 0.27.0

### Minor Changes

- 8345e52: Let a cluster limit which deployment types new tenants may use. `initMultiTenant({ deploymentTypes: { allowed: ["wfp"] } })` makes `POST /tenants` default to `wfp` (with its own D1), refuses `shared`, and stops `PATCH /tenants/settings` from moving a tenant onto a type the cluster can't host. The new `GET /tenants/deployment-options` endpoint tells the admin UI which types to offer; with a single type the choice is hidden. Without the option both types stay available and `shared` remains the default.

## 0.26.6

### Patch Changes

- a084a7d: A tenant's config sync mode and parent are read and saved with a token that has no organization. They were sent with the token scoped to the tenant's organization, which the control plane refuses for those two settings (`403 Only the control plane can change a tenant's config_sync mode or parent`), so an operator could not change them from a tenant's settings. A tenant's own admin is still refused, as intended. With tenant subdomains the calls are also sent to the control plane's own host and not to the tenant's subdomain. The admin's own HTTP client now keeps the response status on a failed call (as `httpStatus`, not `status`, so react-admin does not sign the user out on a 403), which is how a control plane without `PATCH /tenants/{id}` (404 or 405) is told from a refusal and the old save is used.

## 0.26.5

### Patch Changes

- 233a5cc: Show only the application settings and tabs that apply to the client's application type. Machine-to-Machine clients no longer show the Connections, Organizations and Refresh Tokens tabs, the login-screen options or the Login button. Client Grants shows for Machine-to-Machine clients and for any confidential client with the Client Credentials grant. SSO is hidden for Native and Machine-to-Machine clients unless a SAML addon is already configured.
- db3b7dd: A tenant's config sync mode and parent are now read from and saved on the control plane's record of the tenant. The settings endpoint is the tenant's own, and for a tenant that runs in its own worker it is answered by that worker, which showed the worker's copy and refused a change with `403 Only the control plane can change a tenant's config_sync mode`. A changed mode or parent is sent to `PATCH /tenants/{id}`; if the control plane has no such route (older packages) the save goes to the tenant's settings as before, and a refusal is shown rather than hidden. When the control plane's record cannot be read, the form behaves as it did.
- 433bf2d: Allow setting an optional client ID when creating a new application in the admin UI.
- 08f89af: Post-login actions can require MFA per login with `api.multifactor.enable(provider, { allowRememberBrowser })`, both from code actions and from the `onExecutePostLogin` config hook. The user is challenged after all actions have run and before tokens are issued, with any factor the tenant has enabled. Actions still run only once per login. `"none"` never turns off MFA required by the tenant policy or by another action, and `allowRememberBrowser` is recorded but not acted on yet.

  `tenant.mfa.policy` now also accepts Auth0's `all-applications` (enforced like `always`) and `confidence-score`. Adaptive MFA is not supported, so `confidence-score` is enforced like `always`. `PUT /api/v2/guardian/policies` stores `["confidence-score"]` as-is and still stores `["all-applications"]` as `always`. It now rejects unknown policy values with `400`; before, they silently set the policy to `never`. The admin MFA page lists the new values. `customize_mfa_in_postlogin_action` is documented as stored but without effect.

- Updated dependencies [08f89af]
- Updated dependencies [e38186d]
- Updated dependencies [254f94f]
  - @authhero/adapter-interfaces@4.26.0

## 0.26.4

### Patch Changes

- Updated dependencies [278a5ea]
  - @authhero/adapter-interfaces@4.25.1

## 0.26.3

### Patch Changes

- 3ddc09b: Publish the admin UI with its built `dist/`. The release workflow only built `packages/**`, so every published version of `@authhero/admin` shipped without `dist/` and `create-authhero --admin-ui` scaffolds failed to build (`Could not resolve "./admin-index-html"`). Packing now also fails if `dist/` is missing.

## 0.26.2

### Patch Changes

- cdcde7c: Make primary vs linked users clearer in the user admin: a Primary badge on the identities table and a clearer "Link user" description.

## 0.26.1

### Patch Changes

- 85d4aa6: - Admin: only verify an Action before saving when the server enforces verification (`verification_required`), and treat a server without the generation route (authhero before 9.28) as having no generation options instead of blocking saves or showing an error.
  - Correct stale peer dependency ranges: `@authhero/cloudflare-adapter` now requires `authhero@^9.28.0` and `@authhero/multi-tenancy@^15.4.0`, and `@authhero/multi-tenancy` requires `@authhero/adapter-interfaces@^4.25.0` (it listed a non-existent `^14.0.0`).

## 0.26.0

### Minor Changes

- 27fc769: Add a JSON button that copies or downloads data as JSON. It sits on list pages and table tabs, where it takes the rows shown (or the selected rows), and on every raw JSON view, including the Raw tabs and the Try connection results.
- f4c7e55: Add prompt-based Action generation through an optional generator adapter, a Cloudflare AI Gateway implementation with GLM, DeepSeek and Qwen choices, and draft previews in the Actions editor. Add static verification before saving, with server-side enforcement for writes and deployments when generation is configured.

  Pass generated TypeScript declarations for each trigger's sandbox API to generator adapters, including method arguments, return types, and token-exchange user attributes and options.

### Patch Changes

- Updated dependencies [f4c7e55]
  - @authhero/adapter-interfaces@4.25.0

## 0.25.0

### Minor Changes

- e8bf02b: The Team page handles team changes that the server registers as requests (issue #1550): a write that is answered with `202` says the change was requested, a "Requested changes" card lists what is waiting, failed or just done (a failure with its reason), and the page looks again every few seconds while a request is waiting. Against a server that acts at once nothing changes. Team members are shown with their initials and name, falling back to the address and the id.
- 02d3f45: Support stored Actions for pre/post user update and deletion, including trigger bindings and admin starter code. Pre Actions can deny writes and fail closed on execution errors. Post Actions use the transactional outbox with idempotency keys and sanitized previous-user/update snapshots, or best-effort delivery without an outbox. Preserve accounts and sessions when SCIM or self-service deletion is denied, and support existing control-plane publishing for lifecycle Actions and bindings.

  Protect enforced synced policies from removal through trigger binding replacement, enforce a five-second host deadline for Action execution, and keep deletion cleanup retryable by approving policies before cleanup and committing deletion afterward.

- 5e85ab2: Allow Actions to bind to Validate Registration Username. Run enabled Actions synchronously with the email, connection, client, tenant, request, and secrets; block signup on denial or execution failure and record the execution.

  Combine Hooks and Triggers into one Triggers page for Action, webhook, form, template, and page bindings. Keep the Actions library separate for code, use readable trigger and resource names, and provide one add/edit workflow with compatible binding types. Preserve old hook links and inherited binding protections.

  Search form names in the binding selector and keep priority moves adjacent when bindings share a priority, restoring applied updates if a later save fails. Load blocking Actions with a trigger filter.

### Patch Changes

- 4abef3c: The notice on an inherited row reads as one sentence and has its own tint
- 1be1b1e: Operations page: the buttons sit on their own wrapping row, coloured by risk, with Refresh, Preview detach and Force sync in a More menu and the remove options as toggle buttons. Config sync changes are shown as a table with coloured actions, and the parent and chain in the Config sync card link to those tenants.
- fabd8dd: Rollout form without free text: the root tenant is chosen from the tenants that have children, the canary and the failure threshold are number fields, the waves are a list of percentages to add to and remove from, and dry run and force are switches. The form says what is wrong before a rollout is started.
- c88aa0e: Show what a sync changes. The `sync-defaults` result now also carries `rows` (each change as `{entity, key, action}` with `added`, `changed`, `skipped` or `delete`) and a capped `error_messages`, and the tenant Operations page gets a _Config sync changes_ card with the latest preview and sync grouped by entity, plus the same view in an expanded operation. The operations API now accepts `prune` in a sync's input: it was dropped before, so _Remove unshared_ had no effect.
- c0344ca: Verify a tenant's config on demand. `GET /api/v2/tenants/{id}/config-sync/verify` compares a tenant's config with what its parents publish, read-only, and answers `ok` with the differences (`missing`, `extra`, `changed`, `stale`, by entity and key, never content) and errors. A tenant that inherits on read is compared the way shadow mode does; a synced tenant is checked with a sync dry run against its own rows, so a deleted or edited copy shows up although the stored hash matches, and a tenant with its own database goes through the `syncDefaults` transport. The tenant's sync status card gets a _Verify_ button.
- 1485753: Add a `detach` tenant operation: a synced tenant leaves its parent. The copies a sync delivered become the tenant's own rows (or are removed with `clean`), platform rows stay as copies, and the tenant gets the new `config_sync` mode `detached`, no parent and no sync state, so it neither inherits nor is synced again. The tenant Operations page gets _Preview detach_ and _Detach_. `tenants.update` in the kysely and drizzle adapters now clears `parent_tenant_id`, `config_sync_hash` and `config_synced_at` when given an explicit `null`. The tenant has to be `synced` (a tenant that inherits on read would lose what it inherits), email provider, branding and prompt settings are not touched, and a platform email provider stays hidden after a detach. The operation works on tenants in the control plane's database; a transport for tenants with their own database is a follow-up.
- cf6d9bf: Hide the inheritance controls on tenants that have nothing below them. The tenant settings (`GET`/`PATCH /api/v2/tenants/settings`) carry a computed `has_children` (and, from the multi-tenancy router, `is_control_plane`). The admin hides the _Publishing_ card on a tenant without child tenants, the _Rollouts_ button when the control plane has none, the _Source_ column of connections, hooks and resource servers on a tenant that has no children, no parent and is not synced, and the _Parent_ and _Config sync_ columns of the tenants list while the control plane is the only tenant. It keeps showing them while the answer is loading or when the server does not send it. The count of child tenants quotes the tenant id in its query, and the AWS adapter now filters a `parent_tenant_id:<id>` query by the parent instead of treating it as free text.
- a780679: Name the tenant an inherited row comes from when the origin is not in the tenant's chain, and leave out the Delete button on an enforced inherited row
- 2c2b0f2: Remove synced copies a parent stopped sharing: `sync-defaults` takes `input.prune`, the sync detects stale `sy` rows in the tenant's own database (also over the dispatch transport and `/internal/sync-config`), and a dry run lists them. The tenant Operations page gets a _Remove unshared_ option.
- Updated dependencies [1485753]
- Updated dependencies [820d44f]
- Updated dependencies [cf6d9bf]
- Updated dependencies [02d3f45]
- Updated dependencies [5e85ab2]
- Updated dependencies [3bcd1d4]
- Updated dependencies [1a9d2a9]
  - @authhero/adapter-interfaces@4.24.0

## 0.24.1

### Patch Changes

- 3ca73b1: Match Auth0's prompt partial layout. When a screen has prompt partials, the bottom links (such as the sign-up link) now render between `form-footer-start` and `form-footer-end`, below the submit button, and `secondary-actions-start`/`-end` wrap the social login buttons. Adding a partial no longer moves the sign-up link above the submit button. Screens without partials render as before.

  The admin partials editor shows every insertion point in the preview as a labelled placeholder, and its zone descriptions now match where they render.

## 0.24.0

### Minor Changes

- d6e483f: Admin UI for config inheritance. New `GET /api/v2/tenants/{id}/config-sync` (scope `read:tenants`; the control plane for any tenant, a tenant for its own) returns a tenant's parent, sync mode, applied and expected hash, a `drifted` flag, its parent chain and an `inherited` map from the id of each inherited row to the ancestor that published it; `initMultiTenant` wires it and `getConfigSyncStatus` is exported. In the admin: publishing fields (scope, override, enforce) on actions, hooks, connections and resource servers, an inherited-from notice that locks rows whose parent allows no changes, a source column on the lists, parent tenant on create and in settings, a sync status card (with drift and a force sync) on the settings advanced tab and the tenant operations page, and a rollouts page to start, follow, pause and resume fleet rollouts. Setting or changing a tenant's `parent_tenant_id` (on create and `PATCH /tenants/settings`) now requires a control-plane token, like `config_sync`, since the parent decides whose published config a tenant receives; an unchanged value is still accepted.
- 4ead040: Add a per-tenant `config_sync` mode (`inherit-on-read`, the default, or `synced`). In `synced` mode the runtime fallback adapters, system resource server scopes, client URL merging, inherited actions and control-plane service tokens read only the tenant's own database. The mode is looked up through one shared resolver with a 30 second per-isolate cache, exposed as `multiTenancyConfig.resolveControlPlane` even when the host passes none. Only a control-plane credential can change it (`403` for a tenant's own admin, unchanged values are accepted so the admin UI can round-trip the record); it can be set in the admin UI under Settings → Advanced. Shadow mode skips synced tenants. New nullable `tenants.config_sync` column (kysely migration, drizzle `0014`).
- ef392b3: Redesign the admin UI to match the new website: Familjen Grotesk and JetBrains Mono, ink and saffron colours, a saffron plus logo and favicon, saffron active states in the sidebar and tabs, larger page titles, a dashboard with bar charts and recent activity, and a user header with avatar, verified badge and user ID.
- 938f6eb: Add the `sync-defaults` tenant operation. `POST /tenants/{id}/operations` with `{ "kind": "sync-defaults", "input": { "dry_run": true } }` syncs a tenant's resolved parent-chain config into its database as a tracked operation with step events and history, returns the diff of a dry run in the operation's `result`, and leaves a queryable `failed` row (returned with `201`) when a row or the transport fails. `initMultiTenant` wires an inline executor that syncs tenants sharing the control plane's database in-process; `syncDefaults` takes a transport for tenants with their own database. On Cloudflare, `runSyncDefaultsOperation` runs it as a Workflows instance (the executor now accepts `sync-defaults`), `createDispatchSyncConfig` pushes the resolved block to the new tenant route `/internal/sync-config` (true dry run, key-ring check, no seeds or signing keys), and the reconciler resolves a completed sync correctly. Operation `input` can now be set at creation, the recorder can store a `result`, and an executor binding can list the `kinds` it runs (others answer `501`). The admin UI gets "Preview sync" and "Sync config" actions with the diff shown per operation.

### Patch Changes

- Updated dependencies [4ead040]
- Updated dependencies [df0cb5b]
- Updated dependencies [bc2fc83]
- Updated dependencies [938f6eb]
  - @authhero/adapter-interfaces@4.23.0

## 0.23.0

### Minor Changes

- 19c1394: Render prompt partials on the login screens (`login-id`, `login-password` and `login`), for example to add a terms link, and offer these prompts in the admin Partials tab.

### Patch Changes

- Updated dependencies [f69bc42]
- Updated dependencies [649cf6a]
- Updated dependencies [a9316c6]
  - @authhero/adapter-interfaces@4.22.0

## 0.22.4

### Patch Changes

- 56a0205: Fix list pagination. With `include_totals=true` the management API now follows Auth0: `length` is the number of items on the returned page and `total` is the overall match count (previously `length` carried the overall count and `total` was missing for most lists, e.g. `/users`). The tenants list now reports `total` too, and the drizzle/kysely tenants adapters return their counts under `totals` as the adapter interface specifies. The admin UI reads `total`, so all pages in tables such as users are reachable.
- 8cafab8: Move the Login link from the applications list to a Login button on the application detail page
- be20349: Fix "Manage tenants" in the tenant switcher showing Not Found by doing a full navigation to the tenants page

## 0.22.3

### Patch Changes

- Updated dependencies [87a4bc7]
- Updated dependencies [abb0d13]
- Updated dependencies [ac55cbf]
- Updated dependencies [f7c1e95]
- Updated dependencies [4c889c4]
  - @authhero/adapter-interfaces@4.21.0

## 0.22.2

### Patch Changes

- 8f57c39: Bump the widget used by the branding and prompt partials previews to 0.41.2, which places the `form-content-*` partials with the fields when social buttons are used.

## 0.22.1

### Patch Changes

- d1f55c1: Bump the widget used by the branding and prompt partials previews to 0.41.1.
- f3ec06c: Run the admin test suite without `--passWithNoTests`.
- d6b370c: Fix all ESLint errors in the admin app, including replacing every explicit `any` with a real type, so `pnpm admin lint` passes. `lint` no longer rewrites files; use `lint:fix` for that.

## 0.22.0

### Minor Changes

- e489ab5: Add a Partials tab to the prompts editor with a field builder, an HTML mode for imported Auth0 partials, and a live signup preview.

## 0.21.6

### Patch Changes

- Updated dependencies [29e1618]
- Updated dependencies [6f3c9c7]
- Updated dependencies [dec362c]
  - @authhero/adapter-interfaces@4.20.0

## 0.21.5

### Patch Changes

- Updated dependencies [e988384]
  - @authhero/adapter-interfaces@4.19.0

## 0.21.4

### Patch Changes

- Updated dependencies [654154c]
  - @authhero/adapter-interfaces@4.18.0

## 0.21.3

### Patch Changes

- Updated dependencies [1d80d07]
  - @authhero/adapter-interfaces@4.17.0

## 0.21.2

### Patch Changes

- c9f6f29: Tighten admin types: enable noImplicitAny

## 0.21.1

### Patch Changes

- Updated dependencies [90cb85c]
- Updated dependencies [f94c944]
  - @authhero/adapter-interfaces@4.16.0

## 0.21.0

### Minor Changes

- 83c941a: Add Auth0-compatible Custom Token Exchange. A client can now exchange a token signed by a trusted backend at `/oauth/token` (RFC 8693, with a customer-defined `subject_token_type`) for AuthHero tokens for one of your users.
  - New `/api/v2/token-exchange-profiles` management API and `tokenExchangeProfiles` adapter (kysely and drizzle, with migrations). A profile either runs an action on the new `custom-token-exchange` trigger (`api.authentication.setUserById` / `setUserByConnection`, `api.access.deny` / `rejectInvalidSubjectToken`), or verifies a JWT declaratively against a JWKS with no code (AuthHero extension).
  - New client field `token_exchange.allow_any_profile_of_type` opts a client in.
  - Admin UI: Custom Token Exchange profiles page, application toggle, and the new action trigger.

### Patch Changes

- Updated dependencies [83c941a]
- Updated dependencies [9fefea9]
  - @authhero/adapter-interfaces@4.15.0

## 0.20.6

### Patch Changes

- 02c72b1: Accept the legacy `passwordless_otp` grant id in a client's `grant_types`. The admin console stored that short id while `POST /oauth/token` compares the wire value `http://auth0.com/oauth/grant-type/passwordless/otp`, so a client that ticked "Passwordless OTP" rejected every OTP exchange with `unauthorized_client`. The token endpoint now folds the legacy id into its wire form before the RFC 6749 §5.2 check, and the console saves the full URI while still rendering existing rows as checked — no data migration needed.

## 0.20.5

### Patch Changes

- Updated dependencies [6254b46]
  - @authhero/adapter-interfaces@4.14.0

## 0.20.4

### Patch Changes

- Updated dependencies [b44cd0a]
  - @authhero/adapter-interfaces@4.13.0

## 0.20.3

### Patch Changes

- Updated dependencies [86e991b]
- Updated dependencies [bb9da90]
- Updated dependencies [90b21e4]
- Updated dependencies [b775994]
  - @authhero/adapter-interfaces@4.12.0

## 0.20.2

### Patch Changes

- 58d3772: Bump `recharts` to `^3.10.1` so every app in the monorepo shares one version.
- Updated dependencies [5b5d019]
- Updated dependencies [1376877]
  - @authhero/adapter-interfaces@4.11.0

## 0.20.1

### Patch Changes

- Updated dependencies [fb874ea]
  - @authhero/adapter-interfaces@4.10.0

## 0.20.0

### Minor Changes

- 527ed6a: Manage SAML certificates from the management API and the admin console

  The signing-key endpoints only ever addressed the `jwt_signing` bucket, so a
  SAML certificate could only be replaced by editing the database by hand. They
  now take a `type` query parameter (`jwt_signing` by default, so existing
  callers are unaffected) and can operate on `saml_encryption` keys.
  - `POST /api/v2/keys/signing/rotate` accepts `validity_days`, `activate_in_days`
    and `grace_days`. A key whose `current_since` is in the future is _staged_: it
    is published immediately — in JWKS, and as an extra `KeyDescriptor` in the
    SAML metadata — but does not sign until it activates. That is what makes a
    zero-downtime rotation possible for a SAML service provider, which cannot
    fetch a new certificate on its own and has to be sent one. It returns the new
    key as JSON instead of `OK`.
  - `POST /api/v2/keys/signing/{kid}/renew` re-issues a certificate over the
    existing key pair. The public key, and therefore the `kid`, is unchanged, so
    anything validating against the public key it already holds keeps working.
  - SAML certificates now default to a five-year lifetime; JWT signing keys stay
    at one year. Both can be overridden per request.
  - SAML certificates always resolve with tenant semantics — the tenant's own key
    first, the shared control-plane key as a fallback — regardless of
    `signingKeyMode`, which exists for JWT keys where a shared key is a sane
    default. A SAML certificate is published in one tenant's IdP metadata and
    pinned by that tenant's service providers, so a shared one couldn't be rotated
    without forcing unrelated tenants' providers to re-trust at the same moment.
    Deployments whose `saml_encryption` row has no `tenant_id` are unaffected:
    with no tenant-scoped key to prefer, the fallback is the only candidate.
    Stamping a `tenant_id` on that row hands ownership — and the console's
    rotate/renew buttons — to that tenant.
  - The SAML signing and metadata paths resolve keys through `resolveSigningKeys`
    instead of taking the first row of an unsorted list, so during a rotation's
    grace period the assertion is signed by the current key rather than whichever
    row the database returned first.
  - Control-plane keys are inherited, not owned: a tenant sees them and verifies
    with them, but `rotate`, `renew` and `revoke` return 403. A key counts as
    inherited when it carries no private material (a public-only copy projected
    from the control plane) or when it is a shared control-plane key seen by a
    tenant that isn't the control plane, decided by the same
    `multiTenancyConfig.controlPlaneTenantId` the tenants route uses for access
    control. Deployments that set no control-plane tenant are single-tenant and
    keep managing their unscoped keys as before. Previously any tenant with
    `update:signing_keys` could revoke the shared key every other tenant was
    verifying against, or revoke a projected copy and sever verification of the
    tokens the control plane keeps issuing.
  - `GET /api/v2/keys/signing` reports each certificate's `expires_at`/`expired`,
    flags the key that is actually signing, lists the inherited keys a tenant
    falls back to, and no longer returns `pkcs7`. Private key material was never
    meant to leave the server.
  - New certificates fall back to a sensible subject when `ORGANIZATION_NAME` is
    unset, instead of `CN=undefined`.

  In the admin console, Signing Keys splits into JWT and SAML tabs, shows each
  certificate's expiry (red inside 60 days, and flagged once expired) and its
  scope, and offers Rotate, Renew, and a certificate dialog with the PEM and
  fingerprints to hand to a service provider. Inherited keys are labelled as such
  and offer no mutating actions.

## 0.19.3

### Patch Changes

- 0472ec4: Link-user dialog searches by scoped email instead of free text

  Searching a full email address in the "Link user" dialog now sends
  `q=email:"…"` rather than a bare term, so the API resolves it with an indexed
  lookup instead of a substring scan over the tenant's users. Partial input still
  uses the free-text search.

- Updated dependencies [0472ec4]
- Updated dependencies [c039bb9]
- Updated dependencies [95f091a]
- Updated dependencies [a748f96]
  - @authhero/adapter-interfaces@4.9.0

## 0.19.2

### Patch Changes

- Updated dependencies [285af35]
  - @authhero/adapter-interfaces@4.8.1

## 0.19.1

### Patch Changes

- Updated dependencies [6d82d84]
  - @authhero/adapter-interfaces@4.8.0

## 0.19.0

### Minor Changes

- 38afecc: Forms: support the Auth0-standard `{{fields.<field_id>}}` syntax in flow templates (alongside the existing `{{$form.*}}` alias), and expose an editable Field ID in the form designer's field component editors so flows can reference readable IDs like `phone_number` instead of auto-generated ones.

### Patch Changes

- e158294: Fix the form designer's user-attribute picker to match where data is actually stored, and add an attribute picker to field default values.
  - Birthdate and Gender are root-level OIDC claims on the user profile, but the router-condition field picker listed them under `user_metadata.*`. Rules built from those entries never matched users whose values were written by UPDATE_USER flow actions (which write root-level keys), so completed forms were shown again on every login. They now emit `{{context.user.birthdate}}` / `{{context.user.gender}}`, alongside a new `{{context.user.address.country}}` option. The trap entries `user_metadata.address` and `user_metadata.phone` (shadowing the root `address` and `phone_number` claims) were removed.
  - Field components (text-like and date) now have a picker on the Default value input that inserts `{{context.user.…}}` templates, so prefilling fields from the user profile no longer requires hand-typing template syntax.

## 0.18.0

### Minor Changes

- 060b2d5: Restrict form hooks to the `post-user-login` trigger, the only trigger that dispatches them.

  `handleFormHook` is called from `postUserLoginHook` and nowhere else, but `formHookAllowedTriggers` accepted six triggers. A form hook on `pre-user-registration`, `post-user-registration`, `validate-registration-username`, `pre-user-deletion` or `post-user-deletion` was accepted by the management API, listed as enabled in the admin UI, and then never ran — indistinguishable from a form that is simply broken. The other triggers can't support a form hook: they run as decorators on `users.create` / `users.update` / `users.remove` (so they also fire for the management API, SCIM and tenant imports) and return a `User` rather than a `Response`, leaving no channel for the redirect a form hook depends on.
  - `formHookAllowedTriggers` is narrowed to `post-user-login`, so `POST /api/v2/hooks` now rejects the rest with a 400 instead of storing a hook that can't run.
  - `PATCH /api/v2/hooks/{id}` re-checks the trigger against the stored row, via the new `allowedTriggersForHook` helper. The body schema is a union of _partial_ variant schemas, so a patch carrying only `trigger_id` matches whichever member has no required field left and the stored hook's type is otherwise invisible to it. Only a _change_ is rejected: a row stored on a now-unsupported trigger can still be edited (and disabled), it just can't be moved further.
  - The admin UI narrows the trigger list per hook type in both the create form and the details tab — form and page hooks to `post-user-login`, code hooks to the four triggers they support. A hook already stored on an unsupported trigger keeps it as a flagged choice so the rest of the record stays editable.

  To collect data from new users, put the form hook on `post-user-login`: it runs on the first login immediately after signup, with the user created and the login session live.

### Patch Changes

- cb763af: Open the form designer by default when viewing a form instead of the details tab, and pick flows by name from a dropdown in the flow node and ending editors instead of typing a flow ID
- Updated dependencies [060b2d5]
- Updated dependencies [9c9fefe]
- Updated dependencies [bed0939]
  - @authhero/adapter-interfaces@4.7.0

## 0.17.0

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

## 0.16.3

### Patch Changes

- Updated dependencies [8b3e137]
- Updated dependencies [c0d148a]
  - @authhero/adapter-interfaces@4.5.0

## 0.16.2

### Patch Changes

- 7c3f0f1: Add a "Show last used badge" toggle to the prompts Settings tab so `show_last_used_connection` can be enabled per tenant from the admin UI instead of only via the Management API.

## 0.16.1

### Patch Changes

- Updated dependencies [5b31dcc]
- Updated dependencies [b7f67aa]
- Updated dependencies [52811ff]
- Updated dependencies [8af3eab]
  - @authhero/adapter-interfaces@4.4.0

## 0.16.0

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

### Patch Changes

- Updated dependencies [47851c3]
- Updated dependencies [f1cbb4c]
- Updated dependencies [a5cb3a3]
  - @authhero/adapter-interfaces@4.3.0

## 0.15.3

### Patch Changes

- cda9179: Fix permissions search on the role and user permissions tabs. The `q` search query was written to the URL but ignored by the data provider, so typing in the search box never filtered the list. The role- and user-permissions branches now route through the shared client-side list handler, filtering on permission name, description, and resource server, and gain client-side sorting.

## 0.15.2

### Patch Changes

- Updated dependencies [c3c4546]
  - @authhero/adapter-interfaces@4.2.1

## 0.15.1

### Patch Changes

- Updated dependencies [be34110]
  - @authhero/adapter-interfaces@4.2.0

## 0.15.0

### Minor Changes

- 467b4b0: Add the RFC 8693 token-exchange grant (`urn:ietf:params:oauth:grant-type:token-exchange`) to the client Grant Types picker. The token endpoint enforces the client's `grant_types` allowlist, so an org-scoped token exchange was rejected with `unauthorized_client` unless the grant was added via `PATCH /api/v2/clients/{id}` by hand. Clients that already carry the grant now show it as enabled instead of silently omitting it. Companion to the Organizations tab — enabling org-scoped token exchange is now fully reachable from the dashboard.

## 0.14.0

### Minor Changes

- e2dcd53: Add an Organizations tab to the client (application) edit screen exposing `organization_usage` (Deny/Allow/Require) and `organization_require_behavior` (No prompt/Pre-login/Post-login). These were previously only editable via raw JSON, but are required to enable org-scoped token exchange (a `Deny` client is rejected with `unauthorized_client`).

## 0.13.0

### Minor Changes

- 3e450c5: Let tenant admins manage their own team (#1137). A tenant's administrators are
  control-plane organization members — rows a tenant shard cannot write — so this
  adds a `TenantMembersBackend` seam with two implementations: a local one
  (`createLocalTenantMembersBackend`) that resolves the org and mutates the
  control-plane database directly (single-instance / control-plane deployments),
  and a control-plane-backed one (`createControlPlaneTenantMembersAdapter`) that
  delegates over the shared control-plane client for Workers-for-Platforms shards.

  Server-side:
  - New `/api/v2/tenant-members` management resource (list/add/remove members,
    member roles, and invitations). Every request is pinned to the caller's
    `org_name` claim server-side — a tenant-A admin cannot manage tenant B by
    swapping the `tenant-id` header.
  - New authoritative `/api/v2/proxy/control-plane/tenant-members` resource
    (gated by the `controlplane:tenant_members` scope), which re-pins the org
    from the verified service token's `tenant_id` claim — a second, independent
    check. Enable it via `proxyControlPlane.tenantMembers`; enable the tenant
    resource via the top-level `tenantMembers` config.

  Admin UI: a new **Team** page in the per-tenant admin lets tenant admins invite
  colleagues by email, remove admins, and edit each admin's roles. The invitation
  client is resolved server-side, fixing the control-plane page's "invite UI
  silently disappears when the client id isn't in local storage" foot-gun.

  Also adds an optional `proxyControlPlane.isTrustedIssuer(iss)` predicate (#1139)
  that widens the accepted control-plane token issuers to a deployment's own
  Workers-for-Platforms tenant subdomains — needed so a shard whose tokens are
  signed by its own key (issuer `https://{tenant}.{host}/`) can authenticate the
  write-through to the control plane. It is consulted before any JWKS fetch, so
  the SSRF guarantee holds, and applies to every mounted resource (custom-domains,
  tenant-members, sync).

## 0.12.1

### Patch Changes

- 495772e: Only show relevant fields in the user create form based on the selected connection: password (and username when the connection requires it) for database connections, email for passwordless email, and phone number for passwordless SMS. The connection dropdown now only lists database and passwordless connections, and extra profile fields (name, birthdate, picture, etc.) moved out of the create form — they remain editable on the user detail view.
- Updated dependencies [32ceb43]
  - @authhero/adapter-interfaces@4.1.0

## 0.12.0

### Minor Changes

- cd71b11: Expose more user fields as toggleable columns in the users list. The table previously offered only email, phone number, connection, login count and last login; it now also defines user_id, name, username, given/family name, nickname, email verified, provider, locale, birthdate, address, last IP, created_at and updated_at. The new columns are hidden by default and can be enabled per user via the existing Columns button. birthdate and address are not sortable because the management API's user sort allowlist does not include them.

### Patch Changes

- 456a98e: Fix removing an organization member failing with a 404. The data provider split the delete record id on `_` to recover a composite `<orgId>_<userId>` id, but organization ids themselves start with `org_`, so the request was sent to `/organizations/org/members` with a mangled user id. The organization id and member ids are now always resolved from the record fields in `previousData`.

## 0.11.9

### Patch Changes

- Updated dependencies [da635f1]
- Updated dependencies [5ede4a0]
  - @authhero/adapter-interfaces@4.0.0

## 0.11.8

### Patch Changes

- Updated dependencies [dbb6e70]
  - @authhero/adapter-interfaces@3.12.0

## 0.11.7

### Patch Changes

- Updated dependencies [4a549c2]
- Updated dependencies [7fb85fb]
  - @authhero/adapter-interfaces@3.11.0

## 0.11.6

### Patch Changes

- 161cdc9: Fix global search crashing user lookups. The search box issued every resource query with a hardcoded `sort: { field: "id" }`, but the `users` resource has no `id` column (only `user_id`), so a search emitted `sort=id:1` and the users endpoint failed with "Unknown column 'id' in 'order clause'". Sort field is now per-resource, defaulting to `id` and using `user_id` for users.
- Updated dependencies [0e6acf4]
  - @authhero/adapter-interfaces@3.10.0

## 0.11.5

### Patch Changes

- Updated dependencies [4867c22]
  - @authhero/adapter-interfaces@3.9.0

## 0.11.4

### Patch Changes

- 9dbf39a: Add a consistent "Raw JSON" tab to admin detail screens that were missing it: sessions, email providers, email templates, flows, resource server scopes, resource servers, settings, actions, attack protection, branding, MFA, and prompts.

  Consolidate the redundant read-only session edit view into the session show view (sessions are now viewed via `/sessions/:id/show`).

- 2f62e0b: User permissions can now be scoped to an organization from the management API and admin UI. The `POST`/`DELETE` `/users/{user_id}/permissions` endpoints accept an optional `organization_id` per permission (previously ignored, which made organization-scoped permissions impossible to assign or remove). The admin user permissions tab shows an "Organization" column and lets you pick an organization when assigning permissions.

## 0.11.3

### Patch Changes

- c72ddd2: Fix the connection create form so the "Password" option sets the strategy to the canonical Auth0 database value `auth0` instead of the connection name `Username-Password-Authentication`.

## 0.11.2

### Patch Changes

- 378e918: Recognize every spelling of the database-connection strategy and write the Auth0-canonical value on new connections.
  - `@authhero/adapter-interfaces` exports `DATABASE_CONNECTION_STRATEGY` (`"auth0"`, what Auth0 stores on database connections) and `isDatabaseConnectionStrategy()`, which matches the canonical `"auth0"` plus the two legacy spellings still present in existing data: `"Username-Password-Authentication"` (the connection name reused as strategy) and `"auth2"` (the legacy provider literal).
  - All readers that detect a password connection — universal-login screens, password/ticket/dbconnections flows, callback error routing, and the admin UI — now use the tolerant matcher instead of comparing against the exact `"Username-Password-Authentication"` string. Tenants whose connection rows carry a legacy strategy value get correct password-login behavior everywhere.
  - `seed()` now creates the database connection with `strategy: "auth0"` (name stays `"Username-Password-Authentication"`), matching Auth0's management API shape.

  This is the prerequisite for backfilling existing connection rows to `strategy = "auth0"`: once this version is deployed, the backfill is a plain UPDATE and no reader depends on the old spellings.

- Updated dependencies [378e918]
- Updated dependencies [e358192]
- Updated dependencies [ab4c324]
  - @authhero/adapter-interfaces@3.8.0

## 0.11.1

### Patch Changes

- 6ffefb4: Never create users with the legacy "auth2" provider — new username/password users are always stamped with "auth0".
  - `resolveUsernamePasswordProvider` now defaults to `"auth0"` when no `usernamePasswordProvider` resolver is configured; return `"auth2"` from the resolver to pin a tenant on the legacy value during a staged cutover.
  - The management API `POST /users` no longer derives the provider from a database connection's `strategy` field (which legacy tenants persist as the `"auth2"` literal) and no longer honors a caller-supplied `"auth2"` provider — database users always get the tenant's resolved username-password provider.
  - The exported `USERNAME_PASSWORD_PROVIDER` constant changed from `"auth2"` to `"auth0"`; seeding and the `ensureUsername` pre-defined hook now create `auth0|*` accounts, while their lookups keep matching existing `auth2|*` rows so no duplicates are created.
  - The admin UI user-create form treats connections whose strategy is stored as `"auth2"`/`"auth0"` as password connections and always submits `provider: "auth0"`.

  Reads remain dual-provider: existing `auth2|*` users keep resolving and logging in.

- b83ae9f: Surface the `spm` (Success Password Migration) log type: add a `password-migrations` analytics resource (`GET /api/v2/analytics/password-migrations`) backed by the drizzle, kysely, and Analytics Engine adapters, show it as "Password Migrations" on the admin analytics page, add `spm` to the admin logs type filter, and sort both the logs type filter and the analytics resource dropdown alphabetically.
- Updated dependencies [b83ae9f]
  - @authhero/adapter-interfaces@3.7.0

## 0.11.0

### Minor Changes

- c94ef71: Add a control-plane Operations page per tenant (issue #1026 phase 5): lifecycle operation history with expandable step-event timelines, live polling while an operation is in flight, and a Redeploy button that enqueues an upgrade operation. The data provider gains `listTenantOperations` / `getTenantOperation` / `createTenantOperation`, and the tenants list links to the new page. Full-page loads of `/tenants/:id/members` and `/tenants/:id/operations` now render the control-plane app correctly.

### Patch Changes

- d90f51a: Standardize agent instruction files on CLAUDE.md. Replaces the stale
  `packages/ui-widget/agent.md` (which still described the abandoned Ory Kratos
  schema direction) with a lean CLAUDE.md documenting the actual Auth0 Forms
  schema, and trims `apps/admin/AGENTS.md` bootstrap boilerplate into a
  CLAUDE.md with the repo-relevant conventions. Docs only, no runtime changes.
- Updated dependencies [5b50504]
  - @authhero/adapter-interfaces@3.6.0

## 0.10.6

### Patch Changes

- 54e1a96: Fix the admin UI calling http://localhost:3000/oauth/token when served from an https auth server. buildUrlWithProtocol now follows the page's own protocol for same-origin domains and defaults other schemeless domains to https instead of forcing http for loopback hosts; an explicit http:// URL is still respected for local servers.

## 0.10.5

### Patch Changes

- Updated dependencies [028f2b5]
  - @authhero/adapter-interfaces@3.5.0

## 0.10.4

### Patch Changes

- Updated dependencies [8c75922]
  - @authhero/adapter-interfaces@3.4.1

## 0.10.3

### Patch Changes

- Updated dependencies [9b7879c]
  - @authhero/adapter-interfaces@3.4.0

## 0.10.2

### Patch Changes

- Updated dependencies [780d524]
  - @authhero/adapter-interfaces@3.3.0

## 0.10.1

### Patch Changes

- Updated dependencies [6d19200]
  - @authhero/adapter-interfaces@3.2.0

## 0.10.0

### Minor Changes

- 02449c8: Analytics page: add a custom date-range picker (quick presets + two-month calendar) and a separate bucket-size selector (Auto/Hour/Day/Week/Month), decoupling granularity from the time range so monthly active users are now visible. Chart axis and tooltip labels now adapt to the selected interval (e.g. hourly buckets show the hour instead of just the date).

### Patch Changes

- 02449c8: Resolve the client "Login" link's custom domain on click instead of from the eagerly-listed custom domains. The list endpoint returns the stored (often stale "pending") status, so the link always fell back to the token domain; fetching the domain on click triggers the Cloudflare-backed status sync and uses the custom domain when it is actually "ready".

## 0.9.1

### Patch Changes

- c76247b: Add a JSON/raw view to the branding Themes tab so the full theme can be copied and edited as JSON

## 0.9.0

### Minor Changes

- 44e8c0d: Admin UI can now address tenant-scoped management API calls via per-tenant
  subdomains (`{tenant_id}.{apiHost}`) instead of the `tenant-id` header. Enable
  per domain in the domain selector ("Use tenant subdomains") or globally via the
  `VITE_USE_TENANT_SUBDOMAINS=true` config. Control-plane calls (tenant
  list/create) continue to use the apex host. The `tenant-id` header is still sent
  alongside for backward compatibility, and loopback/IP hosts (local dev)
  automatically fall back to the apex + header path.

## 0.8.0

### Minor Changes

- b783b34: Add a "try" action for webhooks so they can be triggered manually for a specific user.
  - New management API endpoint `POST /api/v2/hooks/{hook_id}/try` (authhero extension; not in Auth0). Takes `{ user_id }`, invokes the webhook through the same code path as a real trigger (service-token Bearer auth, stripped user payload, SUCCESS_HOOK/FAILED_HOOK logging) and returns the upstream response `{ ok, status, body?, error? }`. Disabled hooks can be tried, so a webhook can be verified before enabling it.
  - `invokeWebHook` is exported from `hooks/webhooks.ts` as the single-hook invoker returning the response details; `invokeHooks` now delegates to it per hook with unchanged behavior.
  - Admin UI: the hook edit page shows a "Try" button for web hooks that opens a dialog to search for a user and trigger the webhook, displaying the upstream response status and body.

## 0.7.0

### Minor Changes

- e0d6e50: Remove the unused `provisioner` field from `AuthHeroConfig`, along with the unreferenced `NoopTenantProvisioner` class and `TenantProvisioner` / `TenantProvisionerContext` types. The real WFP provisioning path is the `databaseIsolation.onProvision` hook on `createMultiTenancyPlugin` from `@authhero/multi-tenancy`, wired via `createWfpTenantProvisioningHook` from `@authhero/cloudflare-adapter`. The deleted field was declared but never read by anything in this repo.

  The admin tenant list now shows `deployment_type` and `provisioning_state` columns so wfp tenants stuck in `pending` / `failed` are visible at a glance, with the `provisioning_error` shown on hover.

## 0.6.6

### Patch Changes

- aedf807: Add a revoke button to the user grants tab so tenant operators can review and revoke OAuth consents from the admin UI.
- aedf807: Add a Danger zone to the tenant settings Advanced tab with a confirmation-gated delete button, hide the default delete button at the top of the settings edit page, and fix the access check on `DELETE /tenants/{id}` so tokens carrying an `org_name` claim that matches the target tenant pass without a redundant control-plane membership lookup (which was rejecting valid org-scoped tokens).
- Updated dependencies [aedf807]
  - @authhero/adapter-interfaces@3.1.1

## 0.6.5

### Patch Changes

- Updated dependencies [429f88a]
  - @authhero/adapter-interfaces@3.1.0

## 0.6.4

### Patch Changes

- ac8a7a2: Fix `ReferenceManyField` hiding its `FilterForm` when a filter search returned zero results. The empty state now only renders when no filters are active, so users can keep refining their search instead of the form disappearing on them.

## 0.6.3

### Patch Changes

- Updated dependencies [3482bd3]
- Updated dependencies [8b8b117]
  - @authhero/adapter-interfaces@3.0.0

## 0.6.2

### Patch Changes

- Updated dependencies [d45a6b6]
  - @authhero/adapter-interfaces@2.13.1

## 0.6.1

### Patch Changes

- cea9675: Hide the React Email inbox-preview padding line from the email-template body editor by default. The Monaco `setHiddenAreas` API removes the noisy zero-width-character line from view without touching the underlying template. A "Hide invisible characters" toggle below the editor lets you reveal the line if needed, with a short explainer noting why those characters are there and shouldn't be removed. `CodeInput` now accepts an `editorOptions` prop and an `onEditorMount` callback for accessing the underlying Monaco editor.
- cea9675: Replace the email-template Delete button with a "Reset to default" button that only appears when a tenant override exists. The action calls the same `DELETE /api/v2/email-templates/{templateName}` endpoint, then refreshes the form so it falls back to the bundled default pre-fill. Clarifies the affordance — there is nothing to "delete" when no override exists yet.
- Updated dependencies [7a0606f]
  - @authhero/adapter-interfaces@2.13.0

## 0.6.0

### Minor Changes

- 64e5f01: Add `POST /api/v2/email-templates/{templateName}/try` endpoint and a "Send test" button in the admin UI. Renders the current (saved or in-progress) subject and body with sample data and dispatches via the tenant's email provider so customizations can be verified before saving.

  Pre-fill the admin email-template edit form with the bundled default subject and body when no tenant override exists, so users can see and edit the starting point directly instead of an empty form. The subject input also shows the bundled default as a placeholder when the field is cleared.

  Clearing the subject or body in the admin form now reverts to the bundled default on save instead of returning a 400. The PUT body's `from` field is now optional — at send time it falls back to the email provider's `default_from_address`. (Auth0 requires `from`; this is an authhero extension.)

  The admin preview now uses the current tenant's `friendly_name`/`support_url` and `branding.logo_url`/`colors.primary` so the rendered HTML matches what real recipients will see. The bundled default HTML is also emitted pretty-printed at build time so the editor pre-fill is human-readable instead of a single minified line.

  Add `DELETE /api/v2/email-templates/{templateName}` to remove a tenant's override and revert subsequent sends to the bundled default. (Auth0 has no DELETE; their pattern is `PATCH { enabled: false }` to disable. authhero keeps that toggle and adds DELETE as a clean "reset to default" affordance.) Requires `delete:email_templates`. Wired up to the admin's standard Delete button — clicking Delete on an override now reverts to the default instead of 404'ing.

  Add bundled defaults for the remaining six email template names so every template in the admin UI has a non-empty starting point: `blocked_account`, `stolen_credentials`, `enrollment_email`, `mfa_oob_code`, `change_password` (legacy), `password_reset` (legacy). authhero itself does not send these — they exist for Auth0-import compatibility and so tenants can pre-configure overrides.

  Documentation: new pages at `features/email-templates` and `auth0-comparison/email-templates` describing the lifecycle, available variables, server-side localization, the management API surface, and the deltas vs Auth0.

### Patch Changes

- Updated dependencies [64e5f01]
  - @authhero/adapter-interfaces@2.12.0

## 0.5.1

### Patch Changes

- Updated dependencies [b195d31]
- Updated dependencies [9149210]
  - @authhero/adapter-interfaces@2.11.0

## 0.5.0

### Minor Changes

- 4ff4f76: Add an Email Templates page under Branding, matching Auth0's dashboard structure. Lists all 12 supported templates (`verify_email`, `verify_email_by_code`, `reset_email`, `reset_email_by_code`, `welcome_email`, `user_invitation`, `blocked_account`, `stolen_credentials`, `enrollment_email`, `mfa_oob_code`, `change_password`, `password_reset`) with a Customized / Default / Disabled badge per row.

  The per-template editor exposes `enabled`, `from`, `subject`, and a Monaco-based HTML + Liquid body editor, with a live preview pane on the right that re-renders the Liquid template against sample tenant/branding/user variables as you type. Saving upserts the override via PUT `/api/v2/email-templates/{templateName}`; templates without an override remain on the bundled default until first save.

  Adds `liquidjs` as a runtime dependency for client-side preview rendering.

## 0.4.10

### Patch Changes

- 930f365: Expose `token_endpoint_auth_method` on the client Advanced tab so it can be viewed and changed after creation. Users can pick any of the standard OIDC values: `none`, `client_secret_basic`, `client_secret_post`, `client_secret_jwt`, `private_key_jwt`.

  Align the management API's `app_type`-derived default for confidential clients (`regular_web` and `non_interactive`) with Auth0: new clients of these types now default to `client_secret_post` instead of `client_secret_basic`. Public types (`spa`, `native`) continue to default to `none`. Explicit values from the caller still win — defaults only fill gaps. DCR (`/oidc/register`) is unaffected; it continues to default to `client_secret_basic` per RFC 7591.

## 0.4.9

### Patch Changes

- 3bef633: Admin UI: detect CIMD clients (via `client_metadata.cimd === "true"` marker set by the auth backend) and show a banner on the client edit page explaining that configuration is managed via the metadata document URL.
- 3bef633: Auth0-style typed clients: pick an app type up front, get the right defaults, see the right fields.

  **Backend (`authhero`)**
  - `POST /api/v2/clients` now derives `token_endpoint_auth_method` and `grant_types` from `app_type` when the caller doesn't supply them:
    - `spa`, `native` → `token_endpoint_auth_method: "none"`, `grant_types: ["authorization_code", "refresh_token"]`, no `client_secret` generated (PKCE-only).
    - `regular_web` → `token_endpoint_auth_method: "client_secret_basic"`, `grant_types: ["authorization_code", "refresh_token"]`, secret generated.
    - `non_interactive` → `token_endpoint_auth_method: "client_secret_basic"`, `grant_types: ["client_credentials"]`, secret generated.
    - Explicit caller values always win.
  - `PATCH /api/v2/clients/:id` rejects with 400 when the target is a CIMD-marked client (`client_metadata.cimd === "true"`) — those are managed via the metadata document.
  - `POST /api/v2/clients` rejects with 400 when `client_id` is a URL — CIMD clients are registered automatically on first `/authorize`.

  **Admin UI (`@authhero/admin`)**
  - Client create is now a two-step picker: choose app type (Regular Web / SPA / Native / Machine-to-Machine), then a small form scoped to that type. The selected `app_type` is sent with the create request so the backend defaults kick in.
  - Client edit hides the `client_secret` field for public types (SPA, Native) and CIMD clients; hides Callbacks / Logout URLs / Web Origins for Machine-to-Machine clients.

- Updated dependencies [3bef633]
  - @authhero/adapter-interfaces@2.10.0

## 0.4.8

### Patch Changes

- 8b8fe4d: **DCR default flipped to open registration to match Auth0.** The `dcr_require_initial_access_token` tenant flag previously defaulted to "require IAT" — turning on `enable_dynamic_client_registration` would advertise `/oidc/register` in discovery but reject every anonymous POST with 401. That contradicted Auth0's semantics, where enabling DCR means open registration.

  After this change, the default is open: enabling `enable_dynamic_client_registration` makes `/oidc/register` accept anonymous RFC 7591 calls (same as Auth0). Tenants that need the stricter behavior — typically self-hosted deployments without rate-limiting in front of the endpoint — must explicitly set `flags.dcr_require_initial_access_token = true`.

  The flag is now also exposed as a toggle in the admin UI's Feature Flags tab with helper text explaining the AuthHero-specific semantics.

  **Migration**: tenants that today rely on the implicit IAT requirement (flag unset, with DCR enabled) will start accepting anonymous registrations after upgrading. Set `flags.dcr_require_initial_access_token = true` on those tenants before deploying if you want to preserve the old behavior.

- Updated dependencies [1fb1bd1]
  - @authhero/adapter-interfaces@2.9.1

## 0.4.7

### Patch Changes

- Updated dependencies [8b9ef23]
  - @authhero/adapter-interfaces@2.9.0

## 0.4.6

### Patch Changes

- ed6e2bc: Register the `read:proxy_routes`, `create:proxy_routes`, `update:proxy_routes`, and `delete:proxy_routes` scopes on the management API resource server so they can be granted to roles and appear in access tokens (previously the proxy-routes endpoints were unreachable because the scopes were never defined). The admin role edit view now has Details, Permissions, and Raw JSON tabs, letting role permissions be managed from the UI.

## 0.4.5

### Patch Changes

- Updated dependencies [1b7a39b]
- Updated dependencies [1b7a39b]
  - @authhero/adapter-interfaces@2.8.0

## 0.4.4

### Patch Changes

- 28a6135: Add a Description filter to the logs list. The kysely Lucene filter helper now accepts a `likeFields` option so configured fields (currently `description` on logs) match with `LIKE %value%` instead of exact equality, making free-text searches against log descriptions actually useful.
- 154ba22: Show organization-scoped roles for each member in the organization members list. The `/api/v2/organizations/{id}/members` endpoint now populates each member's `roles`, `name`, and `picture` fields instead of always returning `roles: []`. The admin UI's organization Members tab gains a Roles column and a per-row edit dialog to assign/remove roles within that organization.
- Updated dependencies [28a6135]
  - @authhero/adapter-interfaces@2.7.0

## 0.4.3

### Patch Changes

- Updated dependencies [528e196]
  - @authhero/adapter-interfaces@2.6.1

## 0.4.2

### Patch Changes

- Updated dependencies [dcc6501]
  - @authhero/adapter-interfaces@2.6.0

## 0.4.1

### Patch Changes

- Updated dependencies [1bcf864]
  - @authhero/adapter-interfaces@2.5.0

## 0.4.0

### Minor Changes

- 354750f: Surface action executions on the log entry view. Logs that triggered post-login, credentials-exchange, or post-registration actions now show an Actions card linking to a new action-executions detail page (per-action status, duration, errors, and captured console output).

## 0.3.0

### Minor Changes

- 30233a7: Deliver audit events to tenant-configured HTTP log streams. The new `LogStreamDestination` is wired into the outbox pipeline (both inline and via `createDefaultDestinations`) and POSTs each event to every active HTTP log stream for the tenant. The sink shape mirrors Auth0's (`http_endpoint`, `http_authorization`, `http_content_type`, `http_content_format`, `http_custom_headers`), and `filters` are honored against `log_type`. Admin UI gains a Log Streams resource for managing HTTP sinks.

## 0.2.0

### Minor Changes

- a78ec60: Add "Try Connection" diagnostic flow (Auth0 parity). Adds `POST /api/v2/connections/{id}/try`: for database connections it runs the genuine password pipeline and returns the result inline; for any other strategy it returns an `/authorize` URL pinned to a per-tenant internal test client that drives the real upstream IdP round-trip without touching application config. Successful tests return both the normalized profile and the raw provider payload (added to the `oidc`, `oauth2`, and `google-oauth2` strategies via an opt-in `validateAuthorizationCodeAndGetUserWithRaw`) and never persist a real user. Results render on a new `/u2/try-connection-result` universal-login screen and are surfaced as a "Try" tab on the admin connection page.

### Patch Changes

- 302d93c: Log a `SUCCESS_HOOK` (`sh`) entry for each successful webhook invocation, mirroring the existing `FAILED_HOOK` log. Includes hook_id, trigger_id, URL, response status, and duration. Admin log filter now exposes both Success Hook and Failed Hook in the type dropdown.

## 0.1.2

### Patch Changes

- Updated dependencies [b6e628b]
  - @authhero/adapter-interfaces@2.4.0

## 0.1.1

### Patch Changes

- 9a57e8f: Polish Attack Protection page (tabs + cards per section, contextual helper text, collapse subsettings when disabled) and add a top-level MFA resource alongside it under the new Security sidebar group. The MFA page edits factor policy, individual factors, the SMS/Twilio provider, and the Guardian MFA hosted page in one place — previously these were buried as tabs inside Settings.

## 0.1.0

### Minor Changes

- b8213fb: Make `@authhero/admin` publishable and swap it in for `@authhero/react-admin` in the Docker image and `create-authhero` templates (local + cloudflare). The shadcn-based admin is now the default UI mounted at `/admin`. `@authhero/react-admin` remains in the workspace for now but is no longer wired into Docker or generated projects.
- 5e35511: Update for the new UI

### Patch Changes

- 5e35511: Add optional `options.configuration.realm` to connections. When set on an import-mode DB connection, it overrides the `realm` sent in the upstream password-realm grant (which previously always defaulted to the connection name). Exposed in the admin UI under the Import Mode credentials section.
- Updated dependencies [5e35511]
- Updated dependencies [5e35511]
  - @authhero/adapter-interfaces@2.2.0
