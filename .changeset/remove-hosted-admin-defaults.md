---
"authhero": patch
"create-authhero": patch
"@authhero/docker": patch
---

New installs no longer allow `https://manage.authhero.net` and `https://local.authhero.net` as callback URLs, logout URLs or CORS origins. Without the built-in admin UI, `/setup` and the CLI now link to the admin UI documentation.

Existing installs keep the URLs they were created with. Remove them from the `default` application and from `allowedOrigins`: see https://docs.authhero.net/apps/admin/installation#upgrading-from-a-hosted-admin-ui.
