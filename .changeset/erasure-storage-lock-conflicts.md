---
"@authhero/kysely-adapter": patch
---

The erasure storage on MySQL repeats a write that lost a deadlock or a short lock wait, a bounded number of times and always as a whole transaction or statement. Installing a tenant generation and completing an erasure step are now a single statement each, so competing calls queue instead of deadlocking.
