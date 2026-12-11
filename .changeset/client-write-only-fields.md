---
"authhero": minor
"@authhero/admin": patch
---

Align the client endpoints with Auth0's `read:client_keys` scope. `client_secret`, `encryption_key`, `signing_keys` and `client_authentication_methods` are now write-only fields for callers without `read:client_keys` (or `read:client_credentials`):

- `GET /api/v2/clients` (including `include_totals` and checkpoint paging), `GET /api/v2/clients/{id}` and the response of `PATCH /api/v2/clients/{id}` leave them out unless the token holds one of those scopes. A token with `read:client_keys` and without `read:clients` can now read clients too, as in Auth0.
- Filtering (`q`) or sorting on one of these fields needs the same scope; without it the request fails with `400 invalid_query_string`.
- `POST /api/v2/clients` still returns the new client with its `client_secret`.
- `PATCH /api/v2/clients/{id}` writes only the fields in the request body. It no longer fills in the schema defaults for the fields left out, which reset them and generated a new `client_secret`. An empty `client_secret` keeps the stored one.
- Admin UI: when the secret is not returned, the client details show that it is hidden and saving the form keeps it. With client credentials, the admin asks for `read:client_keys` and falls back to its previous scopes when the client's grant does not include it.

**Upgrade note:** integrations that read `client_secret` (or the other fields above) from these endpoints need `read:client_keys`. Grant it to their client grant or role before upgrading. The `Tenant Admin` and `Tenant Owner` roles created by `seed()` and the multi-tenancy package already hold it. `syncManagementApi` grants it to the admin role only when the Management API resource server did not define it yet; where the resource server has it and the role does not, the sync reports it as `notGranted`, and you can grant it with `grantScopes: ["read:client_keys"]`.
