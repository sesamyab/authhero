---
"authhero": patch
---

Logs about a user now name that user in `user_id` when the outbox is enabled, instead of the administrator who made the call. This covers user deletion, failed user deletions and updates, email changes, hook and webhook invocations, and session, token and grant revocations. A failed pre-deletion hook or webhook also names the user with the outbox disabled. The caller is still recorded as before.
