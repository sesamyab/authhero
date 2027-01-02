---
"authhero": patch
"@authhero/kysely-adapter": patch
"@authhero/adapter-interfaces": minor
---

On MySQL, a user write that loses a deadlock runs again. This covers updating, linking, unlinking, creating and deleting users, for example when two accounts with the same email are verified at the same moment. Hooks, webhooks, events and logs happen once.

`transaction()` has a new option, `retryLockConflicts`, for callbacks that can run more than once. Without it the callback runs once.
