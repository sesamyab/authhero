---
"@authhero/kysely-adapter": patch
---

Look up users by id, email, username and phone number in the same way on every database, whatever its collation. This also holds for `q` filters with `OR` and `NOT`. Changing a user's email or username to one that is taken now answers 409.
