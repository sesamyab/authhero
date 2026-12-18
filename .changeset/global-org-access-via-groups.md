---
"authhero": patch
---

Count roles held through a group when checking global access to organizations. `access:all_organizations` and `admin:organizations` (with `inherit_global_permissions_in_organizations`) now let a user into organizations they are not a member of when the role comes from one of their groups, or from a group those are nested in. Before, only permissions and roles assigned directly to the user counted, although tokens and `GET /users/{id}/effective-permissions` already included group roles. A role assigned to a group for one organization still does not give access to the others.
