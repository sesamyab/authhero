---
"@authhero/multi-tenancy": patch
---

Extend the protection of inherited connections to their SCIM settings: for a system connection, and for a connection whose parent tenant allows no changes, creating, updating or deleting its SCIM configuration and tokens is refused. Reading them is still allowed.
