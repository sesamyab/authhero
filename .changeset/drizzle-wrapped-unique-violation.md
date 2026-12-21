---
"@authhero/drizzle": patch
---

Answer 409 instead of 500 when creating a tenant, client, connection, invite or user organization that already exists, and treat a repeated user role or user permission assignment as the no-op it is meant to be instead of a 500. Drizzle wraps driver errors (D1 among them) in a `DrizzleQueryError` whose message is the failed SQL, so the duplicate checks never matched; they now use the shared `isUniqueViolation`, which reads the wrapped cause.
