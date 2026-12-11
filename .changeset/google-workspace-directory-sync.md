---
"authhero": minor
"@authhero/adapter-interfaces": minor
"@authhero/kysely-adapter": minor
"@authhero/drizzle": minor
"@authhero/aws-adapter": minor
"@authhero/multi-tenancy": minor
"@authhero/admin": minor
"create-authhero": minor
---

Google Workspace Directory Sync, compatible with Auth0.

- A `google-apps` enterprise strategy: sign-in with Google Workspace, locked to the connection's domains.
- A setup link (`provisioning_ticket_url`) where the customer's Google administrator allows read access to the directory.
- Auth0's `/connections/{id}/directory-provisioning` and `/connections-directory-provisionings` routes, with the four `*:directory_provisionings` scopes. `syncManagementApi` adds the scopes to existing installations.
- `runDirectorySync` brings users, groups and memberships into AuthHero. **Call it from a cron every five minutes**; nothing is synced automatically without it.

Run the database migrations before deploying: `directory_provisionings`, `directory_synchronized_groups`, `scim_external_ids.status` and a wider `groups.name`.

`connections.update` takes an optional `{ updated_at }` condition: the update is applied only while the connection is unchanged since it was read, and resolves `false` otherwise. Adapters outside this repository should support it.

A SCIM update that moves a user to an email address that is taken now answers 409 `uniqueness` instead of 500.
