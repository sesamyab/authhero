---
"@authhero/drizzle": patch
"@authhero/kysely-adapter": patch
---

Persist `branding.powered_by_logo_url`. It was part of the branding schema but the SQL adapters had no column for it, so it was dropped on save. Adds a drizzle migration (`0028_branding_powered_by_logo`) and a kysely migration (`2026-12-07T12:00:00_branding_powered_by_logo`).
