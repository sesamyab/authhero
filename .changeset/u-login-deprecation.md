---
"authhero": minor
"@authhero/admin": patch
---

Deprecate the classic universal login at `/u` (#1742). Every application now uses the widget login at `/u2` unless it is explicitly pinned to `/u`: an unset `flags.universal_login_version` on the tenant now means `/u2` (it used to mean `/u`). Only `"1"` on the tenant, or `client_metadata.universal_login_version = "1"` on an application, keeps `/u`. Requests served by `/u` log a deprecation warning once per tenant and carry an RFC 9745 `Deprecation` header. `login-migration rollback` now sets the tenant flag to `"1"` instead of removing it, and `check` reports a tenant without the flag as on `/u2`. The admin's "Use the widget login (/u2)" switch is on for tenants without the flag. `/u` and the classic login pages are removed in 1.0.

**Migrating:** tenants that rely on the old default (no flag, no application override) move to `/u2` on upgrade. Before upgrading, make sure the widget bundle is served at `/widget/*` (through `widgetHandler`, or as static files under `/widget/` or `/u/widget/`); without it the `/u2` pages can't start. Running `DATABASE_URL=... pnpm authhero login-migration check --all --base-url <url>` from a checkout of the authhero repository verifies it. To keep a tenant on `/u` for one more release, set its flag to `"1"` before upgrading with `PATCH /api/v2/tenants/settings` and `{"flags":{"universal_login_version":"1"}}`. Don't use `login-migration rollback` from an earlier version for this: it removes the flag, which now means `/u2`. See https://docs.authhero.net/customization/login-version.
