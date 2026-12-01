---
"@authhero/adapter-interfaces": minor
"authhero": minor
"@authhero/widget": minor
"@authhero/kysely-adapter": minor
"@authhero/drizzle": minor
"@authhero/aws-adapter": minor
"@authhero/admin": minor
---

Let tenants turn off the light/dark toggle on /u2 with the new `branding.dark_mode_toggle` setting (#1841). When it is `false`, the toggle is hidden in the settings chip, the phone footer and the `authhero:dark-mode-toggle` slot, and the `ah-dark-mode` cookie is ignored so `branding.dark_mode` always applies. Liquid templates get `page.dark_mode_toggle`, and full-document templates apply a fixed light/dark scheme too. Adds kysely and drizzle migrations, DynamoDB fields (which now also store `dark_mode`; partial branding updates now keep fields they omit, like the SQL adapters) and an admin switch. Unset keeps the current behaviour.
