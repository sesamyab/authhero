---
"@authhero/kysely-adapter": patch
"authhero": patch
---

Store long log entries on MySQL. The kysely adapter now keeps every value within its `logs` column, counts characters the way MySQL does, and keeps shortened `details` valid JSON. A migration widens `logs.type`, `logs.user_id` and `logs.details`; the adapter works before and after it. A failed log write for a webhook that failed no longer reaches the request.
