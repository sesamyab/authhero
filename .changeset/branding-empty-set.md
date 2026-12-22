---
"@authhero/drizzle": patch
"@authhero/kysely-adapter": patch
---

Fix `branding.set` failing on an empty update. A `PATCH /api/v2/branding` with `{}` (what the admin sends when only the theme changed) answered 500: drizzle threw "No values to set" and kysely built `UPDATE ... SET WHERE` when the row existed. It now creates the row if missing and otherwise leaves it unchanged.
