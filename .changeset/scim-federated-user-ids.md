---
"authhero": minor
"@authhero/adapter-interfaces": minor
"@authhero/kysely-adapter": minor
"@authhero/drizzle": minor
---

Users provisioned through SCIM now get the same `user_id` as a login on the connection, instead of a random one. On a SAML connection, a provisioned user was never matched at login and a duplicate was created, without the provisioned user's groups, roles and blocked state.

The id is built from the SCIM attribute named by the configuration's `user_id_attribute`, with the same helper logins use: `{strategy}|{connection}|{value}` for SAML, OIDC, Okta and OAuth2 connections, and `{strategy}|{value}` for other strategies. Login ids don't change. On OIDC, Okta and OAuth2 connections, `POST /Users` answers `409` when a user of the connection already has the older `{strategy}|{value}` id, which logins still accept.

What to know when upgrading:

- **`POST /Users` requires the `user_id_attribute` value.** Without it the request is answered `400` with `scimType: invalidValue`. On OIDC, Okta and Entra ID connections that means the identity provider must send `externalId`, unless you configure another attribute.
- **The default `user_id_attribute` is now `userName` for SAML connections.** Other strategies keep `externalId`. A migration also changes stored SAML configurations from `externalId` to `userName`, but only in tenants that have no SAML users at all. In other tenants, check the attribute and change it yourself if needed. If you chose `externalId` on purpose and it was changed, set it back with `PATCH /api/v2/connections/{id}/scim-configuration` before the identity provider provisions anyone. Users provisioned before that keep a `userName` based id.
- **Existing SCIM users keep their random ids.** Only users provisioned after the upgrade get the new ids, so run the migrations and deploy while no identity provider is provisioning.

Also fixed:

- `meta.location` and the `Location` header of SCIM users are now URL-encoded.
- A failed `externalId` mapping no longer leaves a half-created user behind.
- A user deleted outside SCIM can be provisioned again with the same `externalId`.
- When account linking attaches a provisioned user to an existing one, the SCIM response now describes the provisioned identity instead of the primary user.
- A deactivated linked identity can no longer sign in.
- Deactivating or deleting a linked identity through SCIM also ends the sign-ins made with it. The sessions and refresh tokens of the linked account that came through the identity's connection are revoked; its other sign-ins stay.
- Creating a user whose `user_id` exists is now a `409` instead of a `500` on SQLite with the kysely adapter, and on D1 with the drizzle adapter.

In `@authhero/adapter-interfaces`, `scimConfigurationInsertSchema` no longer defaults `user_id_attribute`: the caller passes it, since the default depends on the connection's strategy. `ScimExternalIdsAdapter` has a new required method, `removeOrphaned`, which removes the mapping of a user that no longer exists. Custom adapters that support SCIM have to add it.
