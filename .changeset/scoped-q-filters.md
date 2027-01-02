---
"@authhero/adapter-interfaces": patch
"@authhero/multi-tenancy": patch
"authhero": patch
---

`GET /api/v2/users/{user_id}/logs` validates `q` and answers 400 for unsupported input, such as `OR` or a filter on `user_id`.

Values placed in internal `q` filters are escaped.

With the database adapters, parentheses and a leading minus on a bare term, as in `Anna (Work)` or `-jane`, now answer 400. Put such text in quotes to search for it: `"Anna (Work)"`.
