---
"authhero": minor
"@authhero/admin": patch
---

Deprecate the classic universal login at `/u` (#1742). Every application now uses the widget login at `/u2` unless it is explicitly pinned to `/u`: an unset `flags.universal_login_version` on the tenant now means `/u2` (it used to mean `/u`). Only `"1"` on the tenant, or `client_metadata.universal_login_version = "1"` on an application, keeps `/u`. Requests served by `/u` log a deprecation warning once per tenant and carry a `Deprecation: true` header. `login-migration rollback` now sets the tenant flag to `"1"` instead of removing it, and `check` reports a tenant without the flag as on `/u2`. The admin's "Use the widget login (/u2)" switch is on for tenants without the flag. `/u` and the classic login pages are removed in 1.0.

**Migrating:** tenants that rely on the old default (no flag, no application override) move to `/u2` on upgrade. To keep a tenant on `/u` for one more release, set its flag to `"1"` first (`login-migration rollback --tenant <id>` or `PATCH /api/v2/tenants/settings` with `{"flags":{"universal_login_version":"1"}}`). See https://docs.authhero.net/customization/login-version.
