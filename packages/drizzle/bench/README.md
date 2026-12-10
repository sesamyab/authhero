# Group resolution benchmark (#1883 phase 2)

`group-resolution.bench.ts` measures how long it takes to resolve one user's
effective permissions and roles through nested groups. It runs only on
request. It loads `@authhero/adapter-interfaces` from its build output, so
after a fresh checkout build that first:

```bash
pnpm install
pnpm --filter @authhero/adapter-interfaces build
pnpm --filter @authhero/drizzle bench:groups
# smaller or larger shapes:
BENCH_USERS=10000 BENCH_GROUPS=500 BENCH_SAMPLES=200 pnpm --filter @authhero/drizzle bench:groups
```

## Shape

- 100,000 users, each a direct member of 3 groups (300,000 `user_groups` rows), weighted towards the lowest levels.
- 1,000 groups in 10 trees of 6 levels, so the deepest groups have 5 ancestors (the default `groupsMaxDepth`). That gives 4,720 `group_closure` rows. The tree is built through `groups.setParent`, the same path the Management API uses.
- 200 roles with 10 permissions each on the benchmarked API (plus one on another API). One role per group, and an extra organization-scoped role on 10% of groups.
- 20% of users have a direct role and 10% a direct permission.
- 500 random users are timed after 50 warm-up calls. Before timing, both paths are checked to return the same permissions for 100 users.

Both permission rows call authhero's own resolver, `resolveUserPermissionNames` in `packages/authhero/src/helpers/effective-authorization.ts`: the call `calculateScopesAndPermissions` makes for every RBAC token. Only a token over `max_permissions_in_token` makes one more resolution, for its `roles` claim; that path isn't timed here. The fan-out row runs it on the same adapters with `listEffectivePermissions` and `listEffectiveRoles` removed, so it times the fallback an adapter without them gets: direct permissions and roles, the user's groups and their ancestors through `groups.get`, each group's roles, then each distinct role's permissions through `rolePermissions.listCheckpoint`.

## Engine

SQLite 3.49.2 through better-sqlite3, in memory, in process, using the drizzle adapter and the same migrations D1 runs. **This is not D1.** On D1 every statement is a network round trip from the Worker, so the statement count matters more than the in-process time. The table reports both.

## Results

Apple Silicon laptop, Node 22, 2026-12-10:

| resolution | p50 ms | p95 ms | statements p50 / p95 |
| --- | ---: | ---: | ---: |
| permissions, single query (`listEffectivePermissions`) | 0.774 | 0.961 | 1 / 1 |
| permissions, per-role fan-out (authhero fallback) | 4.303 | 5.482 | 60 / 72 |
| roles, single query (`listEffectiveRoles`) | 0.318 | 0.417 | 1 / 1 |
| groups claim (walk `parent_id` with `groups.get`) | 0.691 | 0.911 | 13 / 15 |

- **Single query vs fan-out:** about 5× faster in process. On D1 the difference is 1 round trip vs 60–72 statements in about 8 dependent stages (direct reads and memberships, up to 5 ancestor hops, group roles, role permissions; reads within a stage run in parallel).
- **Scale:** the single query stays around 1 ms at 100k users and 300k memberships. Every table in its plan is an index search; the one scan is over `member_groups`, the user's own groups (read from `user_groups`, so a group missing its closure self-row keeps its roles) and their ancestors (closure rows with depth > 0). Cost grows with the user's own groups and roles, not with tenant size. The bench prints the plan:

  ```
  SEARCH user_roles USING COVERING INDEX sqlite_autoindex_user_roles_1 (tenant_id=? AND user_id=?)
  SEARCH roles USING COVERING INDEX sqlite_autoindex_roles_1 (tenant_id=? AND id=?)
  SEARCH role_permissions USING COVERING INDEX sqlite_autoindex_role_permissions_1 (tenant_id=? AND role_id=? AND resource_server_identifier=?)
  UNION ALL
  CO-ROUTINE member_groups
    SEARCH user_groups USING COVERING INDEX sqlite_autoindex_user_groups_1 (tenant_id=? AND user_id=?)
    UNION ALL
    SEARCH user_groups USING COVERING INDEX sqlite_autoindex_user_groups_1 (tenant_id=? AND user_id=?)
    SEARCH group_closure USING INDEX group_closure_descendant_idx (tenant_id=? AND descendant_id=?)
  SCAN member_groups
  SEARCH groups USING COVERING INDEX sqlite_autoindex_groups_1 (tenant_id=? AND id=?)
  SEARCH group_roles USING COVERING INDEX sqlite_autoindex_group_roles_1 (tenant_id=? AND group_id=?)
  SEARCH roles USING COVERING INDEX sqlite_autoindex_roles_1 (tenant_id=? AND id=?)
  SEARCH role_permissions USING COVERING INDEX sqlite_autoindex_role_permissions_1 (tenant_id=? AND role_id=? AND resource_server_identifier=?)
  UNION ALL
  SEARCH user_permissions USING COVERING INDEX sqlite_autoindex_user_permissions_1 (tenant_id=? AND user_id=? AND resource_server_identifier=?)
  ```

## Decision: no `authz_version` cache

The cache in #1883 was planned for the case where resolution turned out too slow for token issuance. It isn't: one indexed statement, about 1 ms at p95 in process and one round trip on D1, adds no more than the other reads a token already makes. A cache would add invalidation on every role, permission, group, membership and tree write for no measurable gain, so it is left out.

## Follow-up: the groups claim on D1

The `groups` claim (off by default) walks `parent_id` one level at a time through `groups.get`: 13–15 statements, up to 6 of them sequential. That's about 1 ms in process, but on D1 it's several dependent round trips per token for APIs that turn the claim on. An optional adapter method that reads a user's groups with their ancestors through `group_closure` in one statement would bring it down to one round trip, like the permissions path. It isn't part of phase 2.
