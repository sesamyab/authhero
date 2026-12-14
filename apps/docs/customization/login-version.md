# Login version (/u and /u2)

AuthHero serves two universal logins: the widget login at `/u2` and the classic login at `/u`. **Every application uses `/u2` by default.** The classic login is deprecated and is removed in 1.0, together with the setting on this page.

## How the version is chosen

1. **Application override.** `client_metadata.universal_login_version` on the application: `"1"` → `/u`, `"2"` → `/u2`. Set it on the application's details tab in the admin ("Login version"), or leave it on "Inherit from tenant".
2. **Tenant flag.** Otherwise the tenant flag `flags.universal_login_version` decides: `"1"` → `/u`, `"2"` or unset → `/u2`. Toggle it in the admin under Settings → Feature Flags ("Use the widget login (/u2)"), or with `PATCH /api/v2/tenants/settings`.

Device-flow and `/connect` logins always use `/u2`.

## Deprecation

Since the deprecation release the classic login only runs for a tenant or application explicitly pinned to `"1"`. When it does:

- AuthHero logs a warning once per tenant per worker: `[authhero] Tenant <id> is using the deprecated classic login at /u, which is removed in 1.0.`
- `/u` page and form responses (not the CSS and JavaScript assets) carry an [RFC 9745](https://www.rfc-editor.org/rfc/rfc9745.html) `Deprecation` header with the deprecation date (`@1796860800`, 10 December 2026).

Search your logs for that warning to find the tenants that still need to move.

### Upgrading to the deprecation release

Before this release an unset tenant flag meant `/u`. It now means `/u2`, so a tenant with no flag and no application overrides moves to `/u2` when you upgrade. Tenants created by `seed` or the multi-tenancy `POST /tenants`, and tenants moved with `login-migration flip`, already have `"2"` and are unaffected.

**Serve the widget bundle first.** `/u2` loads the widget from `/widget/authhero-widget.esm.js`; the classic pages don't. Before upgrading, make sure the bundle is served, either through `widgetHandler` or as static files under `/widget/` or `/u/widget/`. Without it the `/u2` pages render but the login never starts. Check that the bundle is served (this works for any database, D1 included):

```bash
curl -fsSIL https://login.example.com/widget/authhero-widget.esm.js
```

`-L` follows the redirect `/widget/*` returns without a `widgetHandler`, and `-f` fails when the final response is an error.

Then complete one login on `/u2`, for example with an application pinned to `"2"`, before upgrading. On a kysely database, `login-migration check --all --base-url https://login.example.com` also probes the URL, but it only confirms that some JavaScript is served there, not that it is the widget.

**Pin tenants that should stay on `/u`** before upgrading, with the management API:

```http
PATCH /api/v2/tenants/settings
{ "flags": { "universal_login_version": "1" } }
```

Don't use `login-migration rollback` for this before upgrading: in earlier versions it removes the flag, which now means `/u2`. After the upgrade, `rollback` sets `"1"`. Run `login-migration count` to list the tenants that still resolve to `/u`.

### Removal in 1.0

1.0 removes the `/u` routes, the classic login pages, and the `universal_login_version` flag and override. The `/u/widget/*` asset alias is kept or dropped in the same release; serve the widget from `/widget/*` (see `widgetHandler`).

## Migrating a tenant

The `login-migration` CLI in the `authhero` package works against a kysely database. Set `DATABASE_URL` to a PlanetScale URL or a SQLite file path:

```bash
DATABASE_URL=... pnpm authhero login-migration count
```

- `count` lists the tenants that still have applications on `/u`, with totals. A tenant without the flag counts as `/u2`.
- `check --tenant <id>` (or `--all`) prints the checklist for a tenant. Add `--base-url https://login.example.com` to also check that the widget bundle is served.
- `flip --tenant <id>` sets the tenant flag to `"2"`. Applications pinned to `"1"` stay on `/u` and are listed. It also sets `branding.dark_mode` to `"light"` and `branding.dark_mode_toggle` to `false`, so the login stays light until you've checked a dark variant and turned the toggle back on. The output shows the previous values under `branding.from`. Use `--dry-run` first.
- `rollback --tenant <id>` sets the tenant flag to `"1"`, which pins the tenant to `/u` (an unset flag means `/u2`). Application overrides are never changed. The branding is left as `flip` set it; `/u` ignores both settings.

### Checklist

`check` reports these items:

- **Tenant setting and overrides.** Applications pinned to `/u`, or with an unrecognised value.
- **Theme.** Without a stored theme `/u2` renders the built-in default theme.
- **Custom pages.** Applications with `custom_login_page` or `form_template`, which `/u2` does not render. Also the tenant's universal login template, which only `/u2` renders, so it takes effect when you flip.
- **Prompt settings and customizations.** `identifier_first`, `password_first`, and the number of custom text entries and prompt partials to review on `/u2`.
- **Terms URL.** Applications without a terms link (`tos_uri`, `termsAndConditionsUrl`, or the branding `terms_url`).
- **Widget.** With `--base-url`, whether `/widget/authhero-widget.esm.js` is served (through `widgetHandler` or static assets).
