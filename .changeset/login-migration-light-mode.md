---
"authhero": minor
---

`login-migration flip` now locks a tenant moved to `/u2` to light mode: it sets `branding.dark_mode` to `"light"` and `branding.dark_mode_toggle` to `false`, and reports the previous values. `rollback` leaves the branding unchanged.
