---
"@authhero/drizzle": minor
"authhero": patch
---

Linked accounts work the same with the drizzle adapter as with the kysely adapter. An account with a password that is linked to another account can log in with that password, as its primary user, and can reset it. Signing up again with its email gets the usual `Invalid sign up` answer.

- `users.list` with `page`/`per_page` returns linked users as rows of their own, and `users.get` returns `linked_to`. Code that calls `users.list` directly and wants primary users only should start `q` with `-_exists_:linked_to`. Checkpoint pages (`from`/`take`) still hold primary users only.
- Queries on `linked_to` find the linked users, and use the index on that column. Linking an account that has linked accounts itself moves those along, and a change of email reaches linked password accounts.
- A session or refresh token that was issued to a linked account continues as its primary user.
- The Management API answers `404` for the id of a linked account. User lists and totals are unchanged.
- Tenant exports include linked users.
- With both adapters, a password-change ticket requested by email prefers the account that can have a password, a user import with `upsert` updates the primary when several linked accounts share an email and stores an imported password with the linked database account that signs in with it, and `GET /users-by-email` lists the primary user, however many linked accounts share its email.
