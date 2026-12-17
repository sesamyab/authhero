---
"authhero": patch
"@authhero/adapter-interfaces": minor
"@authhero/kysely-adapter": minor
"@authhero/drizzle": patch
---

Directory sync makes far fewer database round trips per user, so a run gets through about three times as many users before its deadline. A page's users and their claims are read in a few queries instead of three or four per user, the hooks, connections and provisioning that the user hooks read for every user are read once per run, and the users of a page are synced four at a time (never more at once than the run has writes left). Creating 20 users went from 259 adapter calls to 84 and updating them from 120 to 62. Hooks, outbox events and logs run for every user as before.

`ScimExternalIdsAdapter` gets an optional `listByUserIds`, implemented by the kysely and drizzle adapters.

The drizzle adapter stores a user's `profileData` as the JSON string it is given instead of encoding it a second time, and returns it with the user as the kysely adapter does (rows written before are unwrapped when read). Directory sync on drizzle wrote every user again on every sync because it never saw the profile it had stored.
