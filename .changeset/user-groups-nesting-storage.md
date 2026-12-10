---
"@authhero/adapter-interfaces": minor
"@authhero/drizzle": minor
"@authhero/kysely-adapter": minor
---

Add storage for nested user groups (#1883 phase 2): a `group_closure` table derived from `groups.parent_id` (drizzle migration `0032_group_closure`, kysely migration `2026-12-12T12:00:00_group_closure`, both backfilling a self-row for existing groups) and an index on `groups (tenant_id, parent_id, id)`.

`GroupsAdapter` gets optional `setParent` and `listChildren`, and `remove` takes `{ recursive }`. Every group has a closure self-row written together with it. Moving a group (with its subtree) is one atomic write that re-checks the rules against the current state: it rejects cycles (including a group under itself) with 400, nesting deeper than `maxDepth` ancestors (default `DEFAULT_GROUP_MAX_DEPTH` = 5) with 400, and supports `requireNoParent` (409) and `ifParentId` (no-op) conditions. Concurrent moves can't create a cycle: drizzle checks the rules with guard statements inside the D1 batch, kysely serialises tree changes per tenant (a tenant-row lock on MySQL). Removing a group with child groups throws 409 unless `recursive` is set, which removes the whole subtree with its memberships and role assignments. Groups now expose `parent_id` when they are nested. On MySQL, `group_closure.ancestor_id` / `descendant_id` use the binary `utf8mb4_0900_bin` collation, like `groups.id` and `groups.parent_id`, so ids that differ only by case stay different groups. `createPassthroughAdapter` mirrors a `setParent` the primary applied, without its conditions.
