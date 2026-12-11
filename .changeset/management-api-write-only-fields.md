---
"authhero": minor
"@authhero/multi-tenancy": patch
"@authhero/admin": patch
---

Management API alignment with Auth0 for write-only fields and partial updates:

- Proxy routes return `password_hint` for a `basic_auth` handler's password and `request_hint` for a `headers` handler's request header values instead of the values, also in the failed-events listing. A write keeps a stored value it leaves out or sends blank, a write that changes the upstream must send kept request header values again (400 `invalid_body`), and so must a write whose handlers of a type no longer match the stored ones one-to-one.
- A connection PATCH that keeps a stored `client_secret`, `app_secret`, `twilio_token` or `configuration.client_secret` while changing a field that decides where it is sent (endpoints, issuer, domain, Microsoft tenant, Twilio account, strategy) must send the secret again (400 `invalid_body`). The admin connection form marks the secret field when this happens.
- PATCH routes for connections, the email provider, email templates, flows, hooks, migration sources, organizations and their enabled connections, prompts, proxy routes and resource servers only write the fields in the request, so schema defaults no longer reset stored values.
- `PATCH /connections/{id}/clients` skips platform-managed clients, as `PATCH /clients/{id}/connections` does.
- Multi-tenancy: a role's permissions and an action's deploys follow the lock of a system or synced entity. A tenant keeps enabling its own clients on inherited connections.
