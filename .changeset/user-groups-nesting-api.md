---
"authhero": minor
"@authhero/adapter-interfaces": minor
"@authhero/drizzle": minor
"@authhero/kysely-adapter": minor
---

Nested user groups in the Management API and in tokens (#1883 phase 2, AuthHero extensions):

- `GET /api/v2/groups/{id}/members` lists child groups first, in Auth0's member shape with `member_type: "group"`, then users. One `from`/`take` cursor pages through both; a `next` issued before nesting still resumes the users.
- `POST` / `DELETE /api/v2/groups/{id}/members` accept group ids (`grp_…`) next to user ids: adding nests the group in this tenant group (409 when it already has another parent, 400 on a cycle or past the depth limit), removing moves it back to the top level.
- `PATCH /api/v2/groups/{id}` accepts `parent_id` (a tenant group, or `null`) to move a group with everything below it. The move and the PATCH's other fields are written atomically (`groups.setParent` takes them as `updates`), so a name conflict answers 409 and leaves the group where it was. Groups expose `parent_id` when nested.
- `DELETE /api/v2/groups/{id}` answers 409 when the group has child groups, unless `?recursive=true`, which deletes the whole subtree.
- Members of a nested group inherit the roles of every ancestor group in tokens and in `event.authorization.roles` (tenant-level roles always, an ancestor's organization roles in that organization's logins), through the same resolution as token issuance. `event.authorization.role_assignments` entries for inherited roles name the ancestor group that holds the role in `group_id` and add `depth` (0 for the user's own group, 1 for its parent, …; the nearest when a group is reached through two memberships). The single-statement resolution (`userGroups.listEffectiveRoles` / `listEffectivePermissions`) now also reads the groups the user is nested in from `group_closure` and returns the `depth` of the group a role comes from. The user's own groups are read from `user_groups` directly, so a group missing its closure self-row (written by a worker that predates the closure migration) keeps its roles. The fallback path walks `parent_id`.
- New `init({ groupsMaxDepth })` (default 5).
