---
"@authhero/adapter-interfaces": patch
"@authhero/kysely-adapter": patch
"@authhero/drizzle": patch
"@authhero/cloudflare-adapter": patch
"authhero": patch
---

Follow-up fixes for `q` filters:

- In an `OR` query, a part with a field that cannot be filtered on now matches nothing, instead of matching on its remaining clauses.
- `NOT _exists_:linked_to` at the start of a users query means the same as `-_exists_:linked_to`.
- The user logs endpoint accepts quoted text that mentions `user_id`, and keeps whitespace inside quoted values.
- A negated filter on Analytics Engine logs leaves out logs where the field is empty, like the database adapters.
