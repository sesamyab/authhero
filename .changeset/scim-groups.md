---
"@authhero/adapter-interfaces": minor
"authhero": minor
---

SCIM `/Groups` on each connection's SCIM endpoint (#1883).

- `GET`, `POST`, `PUT`, `PATCH`, `DELETE /Groups` and `POST /Groups/.search`, mapped to user groups of type `connection`. `displayName` is unique per connection and `externalId` is supported. Members are users of the same connection only.
- Group PATCH accepts the Okta and Entra operation shapes, including `members[value eq "…"]` removes and `remove` with a member list. Membership changes are idempotent.
- More than 100 membership changes in one request are staged as a durable `scim_group_members` tenant operation, applied in chunks and in the order they were accepted. An operation is not advanced until all of its rows are staged. A full replacement cancels queued changes only once it has been validated, and it waits for any chunk still being written before reading the member set (`503` if that takes longer than 10 seconds; the retry waits for the same chunk, because an operation is only marked cancelled once nothing is writing it). A rejected request changes nothing: members are validated before the group's attributes are written, and inline attribute and member changes are one atomic write (`groups.createWithMembers` / `updateWithMembers`, a single batch on D1). When a large `POST` fails to stage its members, the new group is removed and the operation marked failed, so a retry of the same request succeeds instead of answering `409`. A large `PUT`/`PATCH` stages its job held (`stageMembershipChanges({ hold: true })`, then `releaseMembershipChanges`) and writes the attributes in between, so neither half survives the other failing. The held job records the attributes it waits for: a pass that finds them on the group releases it (the request could write them but not release the job), and one whose attributes never arrive fails after the staging timeout. An inline update of a group deleted concurrently answers `404`. `resumeScimGroupMemberships` resumes them from a scheduled handler, and `runRetention` removes finished ones.
- SCIM tokens can be scoped with `get:groups`, `post:groups`, `put:groups`, `patch:groups` and `delete:groups`.
- `/ResourceTypes` and `/Schemas` advertise the Group resource.
