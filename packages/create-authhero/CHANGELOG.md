# create-authhero

## 0.55.2

### Patch Changes

- 558220c: Add descriptions and keywords to the npm packages, and point links at `www.authhero.net` and `docs.authhero.net`. The READMEs of the AGPL-3.0 packages no longer say MIT.
- bbf57bc: New installs no longer allow `https://manage.authhero.net` and `https://local.authhero.net` as callback URLs, logout URLs or CORS origins. Without the built-in admin UI, `/setup` and the CLI now link to the admin UI documentation.

  Existing installs keep the URLs they were created with. Remove them from the `default` application and from `allowedOrigins`: see https://docs.authhero.net/apps/admin/installation#upgrading-from-a-hosted-admin-ui.

## 0.55.1

### Patch Changes

- 20074df: `fetchAll` returns the whole list or throws. Several adapter lists ignored the sort or the position it pages by, so with more than 100 rows it could leave rows out, and a config sync with pruning could then remove rows that are still shared.
  - The kysely, drizzle and aws lists now honor `sort` by their unique field and `>` / `<` on it in `q`. For kysely this concerns actions, connections, resource servers, roles, flows, forms, codes, clients, organizations and a user's organizations; for drizzle resource servers, forms, organizations and a user's organizations; for aws every list `fetchAll` is used with.
  - In the aws adapter, a membership whose organization was deleted no longer makes a page of a user's organizations shorter than asked for.
  - In the kysely adapter, `sort` now also takes effect on the Management API lists of those entities that ignored it. An unknown sort field is ignored. Without a sort, the lists that had no defined order are ordered by id.
  - Before `fetchAll` reads a second page it checks, with one extra request, that the list sorts and filters by the cursor field, and throws when it does not.
  - The parent check of a tenant update reads the tenant list once instead of once for each tenant below it.
  - `fetchAll` throws when there are more than `maxItems` items (10,000 by default) instead of returning the first ones with a warning. Set `maxItems: -1` to read everything, or the new `allowTruncated: true` where a part of the list is good enough.
  - `fetchAll` also throws when the response has no array under the given key, or when an item on a full page has no value for the cursor field.

  Upgrade the adapter together with `authhero`: with an older adapter, `fetchAll` throws for the affected lists once they have 100 rows or more.

- ce6c8cc: Management API rate limits for tenants with their own Worker (`deployment_type: "wfp"`).
  - `createCloudflareWfpD1Provisioner` takes `managementApiRateLimits`, with limits per tier and group. They become rate limit bindings on every tenant Worker, and `createWfpTenantApp` uses them without more setup. Without the option nothing changes.
  - A Worker gets its bindings when its script is uploaded, so upgrade existing tenants after adding or changing a limit.
  - The tier is written to the tenant's own database when it is provisioned, and by every `sync-defaults` operation. The control plane's value replaces the tenant's, and an unset tier clears it.
  - Changing the tier does not start a sync, and does not show as drift. Run a `sync-defaults` operation after changing it.
  - Upgrade both packages together, and redeploy the tenant Workers. An older tenant Worker ignores the tier.

## 0.55.0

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

## 0.54.0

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

## 0.53.1

### Patch Changes

- 9c03b50: Universal login v2 no longer depends on `/u` for its routes, continuation flows and widget assets. `getUniversalLoginUrl` now defaults to `u2`, flow redirects (`/continue`, account pages) target `/u2`, `/u2/continue` was added, `/u2/*` is allowed as a self-callback, and the u2 link-rewriting was removed. The widget bundle and `client.js` are served from `/widget/*` and `/widget/client.js`; `/u/widget` stays as an alias for one release. On `/widget/*` the `widgetHandler` sees the same context variables and gets the same CORS headers as on `/u/widget/*`. Without a `widgetHandler`, `/widget/*` redirects to `/u/widget/*`, so deployments that serve the widget as static files under `/u/widget/` need no change; copy the files to `/widget/` as well before `/u` is removed. Templates now strip either prefix in `widgetHandler`.

  Some flows still use `/u` because `/u2` has no screens for them yet, so do not remove `/u` based on this release: the signup verification email link (`/u/signup`), the validate-email fallback link (`/u/validate-email`), the invalid-session redirects (`/u/invalid-session`), and the change-email form hook (`/u/account/change-email`). Self-callbacks and client origins also keep allowing `/u/*` while `/u` exists. These move to `/u2` with the parity work in #1733.

## 0.53.0

### Minor Changes

- b58ac10: The `cloudflare-control-plane` template now serves the admin's Team page (`tenantMembers` with `createLocalTenantMembersBackend`). A tenant's team is an organization on the control plane named like the tenant, so the control plane answers `/tenant-members` from its own database. Without it the call was forwarded to the tenant's Worker, which cannot answer it, and the page showed "Unable to load the team for this tenant".

### Patch Changes

- ede64b9: The `cloudflare-control-plane` template allows the CORS origins listed in `ALLOWED_ORIGINS` instead of the origin of each request, which allowed every site. The management API also checks clients' `web_origins`, but of different tenants on the preflight and on the call, so list the admin UI's origin in `ALLOWED_ORIGINS`.
- 64a0bdf: Scaffolded projects depend on `drizzle-orm` `^0.45.2` instead of `^0.44.0`, the range `@authhero/drizzle` requires.

## 0.52.0

### Minor Changes

- 6897384: The `cloudflare-control-plane` template now forwards tenant-scoped management calls for a ready `wfp` tenant to that tenant's own Worker (`tenantDispatch` with `createWfpForwardMiddleware`). An admin UI that signs in on the control plane and names a tenant with the `tenant-id` header now reaches the tenant's database; before, the control plane answered from its own database, where a WFP tenant has no data.

## 0.51.1

### Patch Changes

- 5283b2c: The `cloudflare-control-plane` template passes the layer that returns secrets as stored (`rawAdapter`) to `initMultiTenant` as `storedDataAdapter`, and the in-process sync reads through it as well. A sync copies ciphertext, so the sync status, `verify` and rollouts have to hash the same layer: with the decrypting layer every tenant of a control plane that encrypts showed as `drifted`. Needs a `@authhero/multi-tenancy` release that has the option.

## 0.51.0

### Minor Changes

- 6fd8e35: Wire config sync into the Workers for Platforms templates, so a control plane can push its inherited config to tenants that have their own Worker and D1.
  - **`cloudflare-control-plane`**: the `sync-defaults` tenant operation now reaches WFP tenants through the new `DISPATCHER` dispatch namespace binding and `createDispatchSyncConfig` (tenants that share the database are still synced in-process). The adapters are created with `controlPlane: true`, so `POST /api/v2/tenants/{id}/operations` is mounted, and the control plane tenant's rows are encrypted under the `cp` key id so tenants can decrypt what a sync copies. The tenant-operation and rollout tables are applied with `db:migrate:control-plane:local|remote`, a second migration set tracked in its own table, and `migrate` runs both. This replaces the `buildTenantAdapters` stub and the `POST /internal/tenants/:id/sync-defaults` route, which answered 501 until implemented. `database_name` is now `authhero-platform-db`, as in the Workers for Platforms guide.
  - **`cloudflare-wfp-tenant`**: the Worker is built with `createWfpTenantApp`, which adds `/internal/sync-config`, `/internal/detach`, the key ring and the runtime fallback, and runs the inheritance shadow check. It reads `ISSUER`, `TENANT_ID`, `CONTROL_PLANE_TENANT_ID` and `CONTROL_PLANE_ISSUER` from `[vars]` instead of the request, and `ALLOWED_ORIGINS` replaces echoing the request origin. `@authhero/cloudflare-adapter` is now a dependency and `src/app.ts` is gone.
  - **Secrets**: `.dev.vars` now also gets a generated `WFP_INTERNAL_SYNC_SECRET`. It and `CONTROL_PLANE_ENCRYPTION_KEY` must be the same on the control plane and every tenant Worker.
  - **`npm run setup`** no longer overwrites an existing `wrangler.local.toml` or `.dev.vars`. It used to replace the keys `create-authhero` had just generated, and any ids already entered.

## 0.50.2

### Patch Changes

- 9cdcfbf: Scaffold Cloudflare templates with `@cloudflare/workers-types@^5`. `wrangler@4.157` declares a peer dependency on `^5.20261103.1`, so the previous `^4.0.0` range made `npm install` fail with ERESOLVE right after scaffolding.

## 0.50.1

### Patch Changes

- 4a8aeb8: Scaffold the `aws-sst` template against SST v4 instead of v3. The generated `package.json` now pins `sst: "^4.0.0"`. The template's `sst.config.ts` needed no rewrite — it only uses SST's own components, and SST v4's breaking changes are confined to the underlying Pulumi AWS provider, which is reachable only through `transform` or a direct `@pulumi/aws` import. The custom-domain example in that config was also corrected: `domain` is a constructor option on `sst.aws.ApiGatewayV2`, not a property you assign after construction.

## 0.50.0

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

- 151a911: Scaffold a working retention sweep into the Cloudflare templates so fresh
  projects don't accumulate rows forever. The `cloudflare` and
  `cloudflare-control-plane` templates now export a `scheduled` handler that calls
  `runRetention` and declare a daily `[triggers] crons` block in `wrangler.toml`,
  pruning expired `codes`, processed `outbox_events` and expired sessions without
  the operator having to discover the data-retention guide first.

  `cloudflare-wfp-tenant` deliberately gets no cron — dispatch-namespace Workers
  never receive `scheduled` events — and instead documents that tenant shards are
  swept centrally from the control plane. `aws-sst` records that DynamoDB's native
  TTL already expires these rows, so it needs no sweep.

## 0.49.0

### Minor Changes

- 1477310: Make the control plane authoritative for custom domains.

  A custom domain created on a WFP tenant persisted a row to the tenant's own D1 but was never registered in Cloudflare: the tenant shard has no account-level credentials (`zoneId`/`authKey`/`authEmail`), and the control-plane sync path only replicated the row DB→DB. The result was an unroutable, half-provisioned domain.

  A CF-for-SaaS custom hostname is an account-global resource in one shared zone, so only something above the shards can register it — or see that another tenant already claimed `login.acme.com`. The control plane now owns the row and the tenant's database holds a read-cache mirror.
  - `createControlPlaneCustomDomainsAdapter` — a `CustomDomainsAdapter` for tenant shards that writes through the control plane synchronously and mirrors the result locally. On a conflict it writes nothing, so no orphan row is left behind. `get`/`list` read through to the control plane (which owns the row) and fall back to the mirror when it is unreachable; `getByDomain` always reads the mirror, since it is on the tenant-resolution path. A failed mirror write surfaces as a 503 rather than reporting success for a domain this shard cannot route.
  - `createControlPlaneClient` — shared authed transport with a per-(tenant, scope) token cache, single-flight minting, and a single re-mint on 401. Pass `createServiceBindingFetch(env.CONTROL_PLANE)` to keep the call inside Cloudflare instead of looping out over the public edge.
  - `proxyControlPlane.customDomains` — mounts the authoritative `/api/v2/proxy/control-plane/custom-domains` resource: cross-tenant uniqueness check (409, nothing written), Cloudflare registration where the credentials live, and get/list/update/remove. Requires the new `controlplane:custom_domains` scope, and every operation is authorized against the token's `tenant_id` claim — every shard holds the scope, so a request-supplied tenant id is refused with 403. `PATCH` accepts only the mutable Auth0 fields, so a caller cannot move the hostname or forge lifecycle state.
  - The `cloudflare-wfp-tenant` template wires the control-plane adapter when `CONTROL_PLANE_URL` is set, routing the call over an optional `CONTROL_PLANE` service binding. Without the URL it **refuses custom-domain writes (501)** rather than silently storing an unregistered row. The `cloudflare-control-plane` template mounts the resource with the Cloudflare adapter when the CF credentials are set, and uses that same adapter for its own colocated tenants.

  **Breaking:** `custom_domain` is no longer a control-plane sync entity — only `proxy_route` replicates upward. `createApplySyncEvents` now takes `{ proxyRoutes }` (previously `{ customDomains, proxyRoutes }`), and `custom_domain` `SyncEvent`s are rejected as an unknown entity. Deploy the control-plane resource before pointing tenant shards at it.

  Also hardens `POST /sync`, which could not previously have authenticated anyone: it required the `proxy:resolve_host` scope while `ControlPlaneSyncDestination` mints its token with `controlplane:sync`, so every sync POST would have 401'd. It now requires `controlplane:sync` — `proxy:resolve_host` is the proxy's read credential and must not be able to rewrite proxy routes — and a shard may only replicate events for its own tenant.

## 0.48.1

### Patch Changes

- da635f1: Implement OIDC Back-Channel Logout 1.0. When a session ends — via /v2/logout, /oidc/logout, or Management API session revoke/delete — the OP now POSTs a signed logout token (typ `logout+jwt`, with `sid`, `sub`, and the backchannel-logout `events` claim, never a `nonce`) to each participating client's registered `oidc_logout.backchannel_logout_urls`. Delivery is best-effort in the background and goes through the SSRF-safe URL check. Discovery now advertises `backchannel_logout_supported` and `backchannel_logout_session_supported`. The client `oidc_logout` field is now typed (`backchannel_logout_urls`, `backchannel_logout_initiators`), and the create-authhero conformance seed passes `oidc_logout` through for extra clients.

## 0.48.0

### Minor Changes

- 0f1129d: Switch the local (SQLite) template from the kysely adapter to @authhero/drizzle, aligning it with the Cloudflare/D1 templates. The scaffolded project now uses drizzle-orm/better-sqlite3 with the pre-generated migrations shipped in @authhero/drizzle. Existing scaffolded projects keep working; to adopt drizzle in an existing local project, delete db.sqlite and re-run migrate + seed (the kysely and drizzle migration histories are not compatible).

## 0.47.3

### Patch Changes

- c078f14: Fix the aws-sst template to depend on `@authhero/aws-adapter` (the published package) instead of the non-existent `@authhero/aws`, and add a test suite that scaffolds every template and verifies the generated files, dependency names, and that generated/template code only imports things the authhero packages actually export.

## 0.47.2

### Patch Changes

- 54e1a96: Point the local template's startup banner at the bundled admin UI (https://localhost:3000/admin) instead of the hosted portal at local.authhero.net when @authhero/admin is installed, and fix the CLI success messages to use https URLs matching the local dev server. Documentation links now point to https://docs.authhero.net instead of the outdated https://authhero.net/docs.
- 54e1a96: The /setup screen now shows an error message when the password is too short (or the identifier is empty) instead of failing with a bare 400 the widget can't display. The local template's generated app.ts defaults the admin UI config to the https issuer so the admin UI no longer links to http://localhost:3000, and the seed script includes the https://localhost:3000 callback and logout URLs.

## 0.47.1

### Patch Changes

- 74f69fe: Bump stale third-party version pins in generated project templates: `@hono/zod-openapi` `^0.19.0` → `^1.4.0` (aligns with `authhero` core, which requires v1 — previously a major-version mismatch), `@hono/swagger-ui` `^0.5.0` → `^0.6.0`, `hono` `^4.6.0` → `^4.12.0`, `wrangler` `^3.0.0` → `^4.0.0`, `typescript` `^5.5.0` → `^5.9.0`, and `@types/node` `^20.0.0` → `^22.0.0`.

## 0.47.0

### Minor Changes

- 57a5442: Add two Workers-for-Platforms templates that complete the WFP control-plane-defaults setup:
  - **`cloudflare-wfp-tenant`** — a per-tenant authhero Worker (its own D1) that inherits the control plane's defaults via `withRuntimeFallback`, with keyed encryption (`createEncryptedDataAdapterWithKeyRing`) so the shared `cp`-keyed secrets are held but not readable from a raw database export. Deploys into the `authhero-tenants` dispatch namespace.
  - **`cloudflare-control-plane`** — the management surface and rollout source. Runs `initMultiTenant` and exposes `POST /internal/tenants/:id/sync-defaults`, which uses `createDirectRolloutAdapter` to project the control plane's defaults into a tenant's database. Ships with a `buildTenantAdapters` stub to fill in per-tenant D1 resolution.

  Together with the existing `cloudflare-wfp-dispatcher` (front door), these scaffold the full three-Worker WFP topology. Both new templates generate a `.dev.vars` with `ENCRYPTION_KEY` and the shared `CONTROL_PLANE_ENCRYPTION_KEY`.

## 0.46.0

### Minor Changes

- 0ed5f14: Switch the Cloudflare Workers template to `@authhero/drizzle` (with `drizzle-orm/d1`) as the runtime adapter. Drops the `kysely-d1`, `kysely`, and `@authhero/kysely-adapter` runtime dependencies in favor of drizzle's native D1 driver, which avoids the community shim and aligns the runtime adapter with the migration source-of-truth (drizzle migrations were already used). Local and AWS-SST templates are unchanged and continue to use Kysely.

  Also bumps the template's `compatibility_date` to `2026-05-01`.

- 930f365: Add a `cloudflare-wfp-dispatcher` template that scaffolds a thin Cloudflare Worker for routing per-publisher custom domains to per-tenant authhero workers deployed in a Cloudflare Workers for Platforms dispatch namespace.

  The dispatcher uses `@authhero/proxy`'s new `dispatch_namespace` handler to resolve incoming `Host` headers against the shared platform D1 (`custom_domains` table) and forward to `tenant-<id>-auth` scripts in the `authhero-tenants` namespace. Tenant workers are deployed separately via the existing `cloudflare` template using `wrangler deploy --dispatch-namespace=authhero-tenants --name=tenant-<id>-auth`.

  Scaffold via `create-authhero --template=cloudflare-wfp-dispatcher`. See the generated `README.md` for the full onboarding workflow.

## 0.45.0

### Minor Changes

- ed6e2bc: Add optional at-rest encryption for sensitive credential fields. Set the `ENCRYPTION_KEY` binding (base64-encoded 32 bytes) and wrap the data adapter with the new `createEncryptedDataAdapter` to transparently AES-256-GCM-encrypt `clients.client_secret`, upstream secrets in `connections.options`, `email_providers.credentials`, `authentication_methods.totp_secret`, and `migration_sources.credentials`. Existing plaintext rows keep working via an `enc:v1:` version prefix and migrate lazily on write. When `ENCRYPTION_KEY` is unset, behavior is unchanged.

  `create-authhero` now enables this by default: scaffolded projects (local, cloudflare, aws-sst) generate a random `ENCRYPTION_KEY` into their dev env file (`.env` / `.dev.vars`) and wire `createEncryptedDataAdapter` into both the server entry and the seed script. Production deployments should set their own key (`wrangler secret put ENCRYPTION_KEY` for Cloudflare, a stage env/secret for AWS).

## 0.44.0

### Minor Changes

- 1b7a39b: The local template's `migrate` step now creates the `proxy_routes` table as part of the standard `@authhero/kysely-adapter` migrations, and the generated server exposes `/api/v2/proxy-routes` for managing proxy routes per tenant. The proxy template README gains documented database-backed (via `@authhero/kysely-adapter`) and HTTP-backed adapter configurations alongside the static default.
- 1b7a39b: Proxy v2: replace the legacy `path_pattern` + `upstream_type` + fixed two-phase middleware model with a JSON-configured route schema (`match` + ordered `handlers`) and a Hono-native execution model. Routes now match on path **plus** method, host pattern (`*.example.com`), request headers, and query params. Handlers are composable `(c, next) => Response` middleware compiled into a per-host Hono sub-app — they can short-circuit, reorder (e.g. `cache` before `basic_auth`), and post-process responses. Built-in handlers cover the legacy custom-domains proxy: `http`, `service_binding` (Cloudflare bindings via the new `bindings` option on `createProxyApp`), `redirect`, `static`, `cors`, `basic_auth`, `headers`, `cache`, `forwarded_headers` (X-Real-IP / X-Original-URL / X-Forwarded-\*), `rewrite_cookies` (upstream `Domain=`), and `rewrite_location` (3xx Location origin). New `createHttpProxyAdapter` reads route config from a remote AuthHero control plane over `client_credentials`, with an optional `createCacheApiHostCache` layer that uses `caches.default` for per-colo warmth (no KV needed). AuthHero exposes the privileged `GET /api/v2/proxy/control-plane/hosts/:host` endpoint via the new `proxyControlPlane` config option. Kysely and Drizzle adapters ship forward migrations that backfill existing rows; the legacy `path_pattern`/`upstream_type`/`upstream_url`/`preserve_host`/`middleware` columns are replaced with JSON `match` and `handlers`.

## 0.43.0

### Minor Changes

- ac2d7b9: Add `--template proxy` to scaffold a Cloudflare Workers reverse proxy built on `@authhero/proxy`. The generated project ships a `src/proxy.config.ts` (edited statically by the user), a Worker entry that wires `createStaticProxyAdapter` + `createProxyApp` with a 5-minute fresh / 1-hour stale SWR cache, and AsyncLocalStorage glue so background refreshes use `ctx.waitUntil`. No database, no migrations.

## 0.42.0

### Minor Changes

- 5e35511: Update for the new UI

### Patch Changes

- b8213fb: Make `@authhero/admin` publishable and swap it in for `@authhero/react-admin` in the Docker image and `create-authhero` templates (local + cloudflare). The shadcn-based admin is now the default UI mounted at `/admin`. `@authhero/react-admin` remains in the workspace for now but is no longer wired into Docker or generated projects.

## 0.41.2

### Patch Changes

- 0c662c0: Enable `enable_dynamic_client_registration` on the conformance tenant when `--conformance` is set. The flag is required by the new `oidcc-dynamic-certification-test-plan` runner — without it, the conformance suite's `POST /oidc/register` calls fail because the tenant doesn't advertise a `registration_endpoint`. Existing tenant flags (e.g. `inherit_global_permissions_in_organizations` set by seed for the control-plane tenant) are preserved by reading the tenant first and merging.

## 0.41.1

### Patch Changes

- 85d1d06: Fix the scaffolder-generated `seed.ts` to pass `auth0_conformant` through from each client entry in the `--clients` JSON arg. The previous code copied a fixed set of fields (`client_id`, `client_secret`, `name`, `callbacks`, etc.) and silently dropped `auth0_conformant`, so clients defined as `{ ..., "auth0_conformant": false }` were created with Auth0-compatible defaults instead. This caused the OIDC conformance refresh-token test to fail with HTTP 403 (legacy Auth0 behavior) where the spec mandates HTTP 400 — the gate in `refresh-token.ts` reads `client.auth0_conformant`, but the value was never persisted.
- 85d1d06: Restore HTTPS support to the `local` template's `src/index.ts`. The `ensureCertificates()` block (mkcert/openssl self-signed cert generation) and the `createServer: https.createServer` wiring were inadvertently removed in an earlier change, leaving generated auth-servers HTTP-only. The conformance-runner pipeline depends on HTTPS so its discovery checks (e.g. `CheckDiscEndpointAllEndpointsAreHttps`) can pass.

## 0.41.0

### Minor Changes

- ea5ec43: Add endpoints for organization connections

## 0.40.0

### Minor Changes

- 4b7c1f6: Generated local seed.ts now accepts `--clients` and `--user-profile` JSON flags for setting up additional clients and a populated user profile (used by the OIDC conformance suite). When generated with `--conformance`, the seed also sets the tenant `default_audience` so the OIDCC `/token` endpoint can issue access tokens without a per-request audience.

## 0.39.0

### Minor Changes

- 20d5140: Add support for dynamic code

  BREAKING CHANGE: `DataAdapters` now requires a `hookCode: HookCodeAdapter` property. Adapters implementing `DataAdapters` must provide a `hookCode` adapter with `create`, `get`, `update`, and `remove` methods for managing hook code storage. See `packages/kysely/src/hook-code/` for a reference implementation.

## 0.38.0

### Minor Changes

- 884e950: Remove https

## 0.37.0

### Minor Changes

- 2f65572: Fix nested transactions

## 0.36.0

### Minor Changes

- 164fe2c: Added passkeys

## 0.35.0

### Minor Changes

- 76812fe: Set GET as default for screen method
- 7c52f88: Fix setup guide bugs

## 0.34.0

### Minor Changes

- b3ad21f: Update setup with new ui

## 0.33.0

### Minor Changes

- 8286a6a: Add a setup UI

## 0.32.0

### Minor Changes

- 1a72b93: Added error pages and fixed provider user id

## 0.31.0

### Minor Changes

- 818846d: Change to use auth0 instead of auth2

## 0.30.0

### Minor Changes

- 897ca72: Use username as default for create-authhero

## 0.29.0

### Minor Changes

- 65321b7: Update for forms, flows and u2 login

## 0.28.0

### Minor Changes

- c5935bd: Update the new widget endpoints

## 0.27.0

### Minor Changes

- ac8af37: Add custom text support

## 0.26.0

### Minor Changes

- 8b9cb85: First passing openid test

## 0.25.0

### Minor Changes

- 9d6cfb8: Wrap adapters as part of the multi-tenant package

## 0.24.0

### Minor Changes

- 881d33b: Add aws deployment target

## 0.23.0

### Minor Changes

- d7e8c95: Update dependencies

## 0.22.0

### Minor Changes

- 8611a98: Improve the multi-tenancy setup

## 0.21.0

### Minor Changes

- 47fe928: Refactor create authhero
- f4b74e7: Add widget to react-admin
- b6d3411: Add a hono demo for the widget

## 0.20.0

### Minor Changes

- 6dcb42e: Refactor assets

## 0.19.0

### Minor Changes

- 71b01a6: Move authhero to peer dependency

## 0.18.0

### Minor Changes

- 63e4ecb: Use assets folder
- 8858622: Move fallbacks to multi-tenancy package

## 0.17.0

### Minor Changes

- bf9d776: Add semantic release to create authhero

## 0.16.0

### Minor Changes

- 928d358: Add userinfo hook

## 0.15.0

### Minor Changes

- aaf0aa0: Fix paging issue for scopes
- aaf0aa0: Update permissions casing

## 0.14.0

### Minor Changes

- 3dcc620: Use migrations from drizzle

## 0.13.0

### Minor Changes

- b778aed: Seed mananagement roles and create organizations

## 0.12.0

### Minor Changes

- 283daf2: Refactor multi-tenancy package
- ae8553a: Add is_system to all adapters

## 0.11.0

### Minor Changes

- e87ab70: Move tenants crud to multi-tenancy package

## 0.10.0

### Minor Changes

- 100b1bd: Patch the redirect action for flows

## 0.9.0

### Minor Changes

- 9e34783: Sync resource servers for multi tenancy setup

## 0.8.0

### Minor Changes

- 02567cd: Make create authhero work with d1 locally

## 0.7.0

### Minor Changes

- 56541fe: Fix create authhero

## 0.6.0

### Minor Changes

- 49d5eb8: Fix npm package for create-authhero

## 0.5.0

### Minor Changes

- ee4584d: Small update for getting local mode working smoothly

## 0.4.0

### Minor Changes

- 6929f98: Improve the create authhero for local

## 0.3.0

### Minor Changes

- 85b58c4: Update the scripts and the logic in the identifier page

## 0.2.0

### Minor Changes

- Updated packages and added danish

## 0.1.2

### Patch Changes

- Expose the migration script for kysely and add authhero test

## 0.1.1

### Patch Changes

- Updated the version of authhero

## 0.1.0

### Minor Changes

- Added template files to created project
