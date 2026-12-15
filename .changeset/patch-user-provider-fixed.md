---
"authhero": patch
---

A user's provider cannot be changed through `PATCH /api/v2/users/{user_id}`. A `provider` in the body that differs from the stored one gives a 400. The same value is accepted and ignored, so clients can send the whole record back.
