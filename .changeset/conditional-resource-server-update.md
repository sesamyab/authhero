---
"@authhero/adapter-interfaces": minor
"@authhero/kysely-adapter": minor
"@authhero/drizzle": minor
"@authhero/aws-adapter": minor
---

`resourceServers.update` takes an optional `expected_updated_at`. The row is only written when it still has that `updated_at`; otherwise the update returns `false`. `syncManagementApi` uses it so that it never overwrites an edit made at the same moment. A custom adapter that ignores the option keeps working as before.
