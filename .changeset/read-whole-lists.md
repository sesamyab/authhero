---
"@authhero/adapter-interfaces": minor
"authhero": minor
"@authhero/kysely-adapter": patch
"@authhero/drizzle": patch
"@authhero/aws-adapter": patch
"@authhero/multi-tenancy": patch
"create-authhero": patch
---

`fetchAll` returns the whole list or throws. Several adapter lists ignored the sort or the position it pages by, so with more than 100 rows it could leave rows out, and a config sync with pruning could then remove rows that are still shared.

- The kysely, drizzle and aws lists now honor `sort` by their unique field and `>` / `<` on it in `q`. For kysely this concerns actions, connections, resource servers, roles, flows, forms, codes, clients, organizations and a user's organizations; for drizzle resource servers, forms, organizations and a user's organizations; for aws every list `fetchAll` is used with.
- In the aws adapter, a membership whose organization was deleted no longer makes a page of a user's organizations shorter than asked for.
- In the kysely adapter, `sort` now also takes effect on the Management API lists of those entities that ignored it. An unknown sort field is ignored. Without a sort, the lists that had no defined order are ordered by id.
- Before `fetchAll` reads a second page it checks, with one extra request, that the list sorts and filters by the cursor field, and throws when it does not.
- The parent check of a tenant update reads the tenant list once instead of once for each tenant below it.
- `fetchAll` throws when there are more than `maxItems` items (10,000 by default) instead of returning the first ones with a warning. Set `maxItems: -1` to read everything, or the new `allowTruncated: true` where a part of the list is good enough.
- `fetchAll` also throws when the response has no array under the given key, or when an item on a full page has no value for the cursor field.

Upgrade the adapter together with `authhero`: with an older adapter, `fetchAll` throws for the affected lists once they have 100 rows or more.
