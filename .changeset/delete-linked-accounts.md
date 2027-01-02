---
"authhero": minor
"@authhero/kysely-adapter": minor
"@authhero/drizzle": minor
"@authhero/aws-adapter": patch
"@authhero/adapter-interfaces": patch
---

Behavior change: deleting a user also deletes the accounts linked to it, as Auth0 does. To keep a linked account, unlink it before you delete the primary user.

- This applies to `DELETE /api/v2/users/{id}`, the account deletion screen and SCIM. Deleting a linked account itself, for example through SCIM, still deletes only that account.
- It counts as one deletion: hooks, Actions, webhooks and the log entry run once, for the primary user, whose `identities` list the linked accounts. `linked_user_ids` in the hook and Action events, in the webhook payload and in the log entry's `details` holds the ids of the linked accounts: before the deletion the ones linked at that moment, after it the ones read for the deletion.
- With the kysely and drizzle adapters, `users.remove` now deletes everything stored for the user and its linked accounts: credentials, sessions, login sessions, refresh tokens, codes, grants, group and organization memberships, roles, permissions and external ids from SCIM or directory sync. Logs stay. The DynamoDB adapter deletes the user, its linked accounts and their passwords.
- With the DynamoDB adapter, `users.unlink` keeps the account as a user of its own, as the other adapters do, and returns `false` when the account is not linked to that user.
- A linked account that comes from SCIM or directory sync is created again, as a user of its own, when the identity provider sends it again or at the next sync.
- On MySQL, linking an account to a user that is being deleted waits for the deletion and is then refused with `Primary user does not exist`.
