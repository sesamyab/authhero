---
"authhero": minor
---

`event.authorization.roles` in post-login Actions now lists the user's roles in the login's scope: tenant-level roles plus, for an organization login, that organization's roles (#1883). These are the roles token issuance draws permissions from. The list doesn't depend on the audience: token permissions are filtered by audience separately, so a listed role whose permissions are all for another API adds nothing to this login's access token.

- **Behaviour change for organization logins:** `roles` now also lists that organization's roles, assigned to the user as a member or to one of the user's groups within the organization. Before, it only listed tenant-level roles. Actions that read `event.authorization.roles` during organization logins can see more roles than before. Other organizations' roles are never listed, and neither are an organization's roles when the user is not a member.
- Logins without an organization are unchanged, apart from tenant-level roles inherited from groups (added with user groups).
- Names are deduplicated and sorted by name.
- New AuthHero extension (not in Auth0): `event.authorization.role_assignments`, one `{ id, name, organization_id, source: "direct" | "group", group_id? }` per assignment, where `organization_id` is `""` for a tenant-level assignment. A role reached two ways appears twice.
- The roles are resolved by the same code and scope rule as the token's permissions, so an Action never sees a role from a scope the token doesn't use. Silent authentication (`prompt=none`) gets the same values.
- Fix: an organization login completed on the front channel (universal-login password, OTP, TOTP and similar handlers) now resolves the requested organization once and uses it for both the post-login Actions and the tokens of an implicit or hybrid response. Before, those tokens were issued without the organization (no `org_id`, no organization grants). Such a login now also checks organization membership when it completes, so a non-member is refused there instead of at the code exchange.

The scope rule, now documented on the RBAC page: a tenant-level grant applies in every context, including organization tokens. An organization-scoped grant applies only in tokens for that organization, and only for its members. This holds for direct permissions, direct roles and group roles. Auth0's documentation is ambiguous about whether directly assigned tenant-level grants are included in organization tokens; AuthHero includes them. The `inherit_global_permissions_in_organizations` tenant flag no longer changes which permissions a token carries; it still lets `admin:organizations` skip the membership check.
