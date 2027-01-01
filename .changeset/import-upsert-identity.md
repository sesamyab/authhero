---
"authhero": patch
"@authhero/kysely-adapter": patch
"@authhero/aws-adapter": patch
"@authhero/adapter-interfaces": patch
---

A users-import job with `upsert` keeps the id of the user it updates.

- The job writes only what the file contains. `user_id`, the provider and the connection of an existing user stay as they are, and `name`, `email_verified` and `phone_verified` keep their value when the file leaves them out. A new email address or phone number still starts as unverified unless the file says otherwise.
- `users.update` ignores `user_id`, `tenant_id` and `created_at` in the kysely and aws adapters, as the drizzle adapter already did.
