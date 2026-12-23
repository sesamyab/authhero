---
"@authhero/adapter-interfaces": minor
"@authhero/drizzle": minor
"@authhero/kysely-adapter": minor
"authhero": patch
---

SCIM `/Groups`: validate members and build list pages with a few queries instead of one or more per item, so large requests fit D1's per-invocation query limit. Adds two optional adapter methods, `users.getConnectionsByIds` and `userGroups.listMembersOfGroups`. Adapters without them keep working.
