---
"@authhero/adapter-interfaces": minor
"@authhero/kysely-adapter": minor
"@authhero/drizzle": minor
"@authhero/aws-adapter": minor
"authhero": minor
"@authhero/admin": patch
---

Branding gets `powered_by_logo_url_dark`, the powered-by mark of the login footer in dark mode, stored by the kysely, drizzle and DynamoDB adapters. Adds a nullable column through a drizzle migration (`0029_branding_powered_by_logo_dark`) and a kysely migration (`2026-12-09T12:00:00_branding_powered_by_logo_dark`). A child tenant inherits it like the dark favicon: only while it has no powered-by logo of its own. The admin Branding page edits it under the powered-by logo; when empty it shows what dark mode uses (the light logo, or the AuthHero dark mark).
