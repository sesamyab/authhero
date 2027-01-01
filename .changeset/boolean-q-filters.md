---
"@authhero/adapter-interfaces": patch
"@authhero/kysely-adapter": patch
"@authhero/drizzle": patch
"authhero": patch
---

Fix `q` filters that contain `OR`. With the kysely adapter, `GET /api/v2/users` answered 500 for them. Every clause now means the same inside and outside an `OR`: negation, `_exists_`, ranges and free text are applied, and `AND` binds tighter than `OR`.

`NOT field:value` now works like `-field:value`. With the database adapters, grouping with parentheses, which is not supported, and `NOT` on a bare term now answer 400 instead of changing which rows match. A quoted bare term is searched for without its quotes.

`GET /api/v2/users/{user_id}/logs` applies `q` to every linked identity, not only the last one.
