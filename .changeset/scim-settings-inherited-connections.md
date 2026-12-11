---
"@authhero/multi-tenancy": patch
---

Extend the protection of inherited connections to their SCIM settings: when a parent tenant allows no changes to a connection, creating, updating or deleting its SCIM configuration and tokens is refused, matching the admin UI. Reading them is still allowed.
