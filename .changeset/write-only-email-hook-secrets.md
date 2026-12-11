---
"authhero": minor
---

Align the email provider and hook code endpoints with Auth0's write-only fields.

- `GET`, `POST` and `PATCH /api/v2/emails/provider` return only the settings in `credentials` (such as `smtp_host`, `smtp_port`, `smtp_user`, `region`, `domain`, `accessKeyId`, `tenantId`, `clientId`). API keys, passwords, client secrets, connection strings and every field of a provider without a built-in definition are write-only, and are returned as a masked `<field>_hint` so the admin UI can show that a value is stored.
- A `PATCH` that leaves a write-only field out, or sends it blank, keeps the stored value, also when other credential fields change. Changing the provider `name` starts from the credentials sent with it. Changing a field that decides where a kept value is sent (for example `smtp_host` or `region`) requires the value to be sent again, and returns 400 otherwise.
- The hook code endpoints return `secrets` as a list of names (`[{ "name": "API_KEY" }]`), like Auth0 actions. Writes still accept the `{ "NAME": "value" }` map, which replaces the stored secrets, and now also the actions-style `[{ "name", "value" }]` list, where an entry without a value keeps the stored value and a name left out is removed. A write without `secrets` keeps every stored secret.
- Audit events treat `secrets` like `credentials`: a `{ NAME: value }` map is replaced by `[REDACTED]`, and a `[{ name, value }]` list keeps only the names.
