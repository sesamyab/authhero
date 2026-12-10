---
"@authhero/admin": minor
---

Nested groups and effective access in the admin UI (#1883 phase 2).

- A **Nesting** tab on the group page shows the parent group, nests the group in another one or moves it back to the top level, and for tenant groups lists, adds and removes child groups. The **Members** tab lists users only.
- An **Effective access** tab on the user page lists every role and permission the user gets, per API and organization, and where each comes from: direct, a role, or a group with how far up the tree it sits.
- An API's **RBAC** tab sets the groups claim (tenant default, on or off) and the maximum number of permissions in a token. **Settings → Feature flags** sets the tenant default for the groups claim.
