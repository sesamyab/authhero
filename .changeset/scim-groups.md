---
"@authhero/adapter-interfaces": minor
"authhero": minor
---

SCIM `/Groups` on each connection's SCIM endpoint (#1883).

- `GET`, `POST`, `PUT`, `PATCH`, `DELETE /Groups` and `POST /Groups/.search`, mapped to user groups of type `connection`. `displayName` is unique per connection and `externalId` is supported. Members are users of the same connection only.
- Group PATCH accepts the Okta and Entra operation shapes, including `members[value eq "…"]` removes and `remove` with a member list. Membership changes are idempotent.
- More than 100 membership changes in one request are staged as a durable `scim_group_members` tenant operation, applied in chunks and in the order they were accepted. `resumeScimGroupMemberships` resumes them from a scheduled handler, and `runRetention` removes finished ones.
- SCIM tokens can be scoped with `get:groups`, `post:groups`, `put:groups`, `patch:groups` and `delete:groups`.
- `/ResourceTypes` and `/Schemas` advertise the Group resource.
