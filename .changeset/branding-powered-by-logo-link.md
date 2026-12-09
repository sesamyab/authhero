---
"@authhero/adapter-interfaces": minor
"@authhero/kysely-adapter": minor
"@authhero/drizzle": minor
"@authhero/aws-adapter": minor
"authhero": minor
"@authhero/admin": patch
---

Branding gets `powered_by_logo_link_url`, where the powered-by mark in the login page footer links to (opens in a new tab). Only an absolute http(s) URL is used; anything else leaves the mark without a link. On the built-in AuthHero mark it replaces the authhero.net link. The kysely, drizzle and DynamoDB adapters store it, in a new nullable column: run the kysely migration `2026-12-10T12:00:00_branding_powered_by_logo_link` or the drizzle migration `0030_branding_powered_by_logo_link` before saving it.

A child tenant inherits the link together with the powered-by logo: only while it has no powered-by logo of its own, so a child's logo never links to the control plane's site. The admin Branding page edits it as "Powered-by logo link" under the powered-by logos.
