---
"authhero": minor
"@authhero/admin": patch
---

Align the client endpoints with Auth0's `read:client_keys` scope. `client_secret`, `encryption_key`, `signing_keys` and `client_authentication_methods` are now write-only fields for callers without `read:client_keys` (or `read:client_credentials`):

- `GET /api/v2/clients` (including `include_totals` and checkpoint paging), `GET /api/v2/clients/{id}` and the response of `PATCH /api/v2/clients/{id}` leave them out unless the token holds one of those scopes. A token with `read:client_keys` and without `read:clients` can now read clients too, as in Auth0.
- Filtering (`q`) or sorting on one of these fields needs the same scope; without it the request fails with `400 invalid_query_string`.
- `POST /api/v2/clients` still returns the new client with its `client_secret`.
- Writing these fields needs the matching key scope, as in Auth0. `PATCH /api/v2/clients/{id}` that changes `client_secret`, `encryption_key` or `signing_keys` needs `update:client_keys`, and one that changes `client_authentication_methods` needs `update:client_credentials` (or `update:client_keys`). `POST /api/v2/clients` with a chosen `client_secret`, `encryption_key` or `signing_keys` needs `create:client_keys` (or `update:client_keys`), and with `client_authentication_methods` `create:client_credentials` (or `create:client_keys`). Without the scope the request fails with `403 insufficient_scope`. Sending back the stored value, an empty value where none is stored, or a blank `client_secret` is not a change and needs no extra scope; a generated secret on create needs none either.
- `PATCH /api/v2/clients/{id}` writes only the fields in the request body. It no longer fills in the schema defaults for the fields left out, which reset them and generated a new `client_secret`. An empty `client_secret` keeps the stored one.
- Admin UI: when the secret is not returned, the client details show that it is hidden and saving the form keeps it. With client credentials, the admin asks for `read:client_keys` and falls back to its previous scopes when the client's grant does not include it.

**Upgrade note:** integrations that read `client_secret` (or the other fields above) from these endpoints need `read:client_keys`, and integrations that set them need the write scopes above. Grant them to their client grant or role before upgrading. The `Tenant Admin` and `Tenant Owner` roles created by `seed()` and the multi-tenancy package hold every Management API scope (apart from operator-only ones for owners), these included, so they are unaffected. `syncManagementApi` grants a scope to the admin role only when the Management API resource server did not define it yet; where the resource server has it and the role does not, the sync reports it as `notGranted`, and you can grant it with `grantScopes`, for example `grantScopes: ["read:client_keys", "update:client_keys"]`.
