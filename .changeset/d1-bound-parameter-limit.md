---
"@authhero/drizzle": patch
---

Keep statements within D1's limit of 100 bound parameters. On D1 these failed with "too many SQL variables":

- importing more than 10 users with `POST /api/v2/jobs/users-imports`
- SCIM group changes of more than 100 members
- listing 100 or more users on one page
- reading the connections of a client with 100 or more connections
- deleting a user with 99 or more linked accounts
- outbox batches of 98 or more events

Rows of a tenant operation are now also staged all or nothing, so a failure can no longer leave a partly staged import that is later reported as complete.
