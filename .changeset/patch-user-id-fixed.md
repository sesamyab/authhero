---
"authhero": patch
---

A user's id cannot be changed through `PATCH /api/v2/users/{user_id}`. A `user_id` in the body that differs from the id in the path gives a 400. The same value is accepted and ignored, so clients can send the whole record back.
