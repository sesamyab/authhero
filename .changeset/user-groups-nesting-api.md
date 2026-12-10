---
"authhero": minor
"@authhero/adapter-interfaces": minor
"@authhero/drizzle": minor
"@authhero/kysely-adapter": minor
---

Nested user groups in the Management API and in tokens (#1883 phase 2, AuthHero extensions):

- `GET /api/v2/groups/{id}/members` lists child groups first, in Auth0's member shape with `member_type: "group"`, then users. One `from`/`take` cursor pages through both.
- `POST` / `DELETE /api/v2/groups/{id}/members` accept group ids (`grp_…`) next to user ids: adding nests the group in this tenant group (409 when it already has another parent, 400 on a cycle or past the depth limit), removing moves it back to the top level.
- `PATCH /api/v2/groups/{id}` accepts `parent_id` (a tenant group, or `null`) to move a group with everything below it. Groups expose `parent_id` when nested.
- `DELETE /api/v2/groups/{id}` answers 409 when the group has child groups, unless `?recursive=true`, which deletes the whole subtree.
- Members of a nested group inherit the roles of every ancestor group in tokens and in `event.authorization.roles`, under the unchanged scope rule. The single-statement resolution (`userGroups.listEffectiveRoles` / `listEffectivePermissions`) now joins through `group_closure` and returns the `depth` of the group a role comes from; the fallback path walks `parent_id`.
- New `init({ groupsMaxDepth })` (default 5).
