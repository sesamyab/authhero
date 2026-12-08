---
"authhero": patch
"@authhero/drizzle": patch
---

ID token and `/userinfo` claims now take two facts from linked identities, since claims are built from the primary user only:

- `email_verified` is `true` when a linked passwordless-email or database identity has verified the primary's own email address (for example an unverified imported primary whose owner then signs in with a passwordless email code). Social and enterprise identities don't count, and neither does a verified different address.
- `preferred_username` falls back to the `username` of a linked database (username-password) identity, where `ensure-username` stores it, when the primary has neither `preferred_username` nor `username`.

The drizzle adapter now reports `email`, `email_verified`, `phone_number`, `phone_verified` and `username` on each identity, as the kysely and DynamoDB adapters already do.
