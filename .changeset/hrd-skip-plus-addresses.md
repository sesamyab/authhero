---
"authhero": minor
"@authhero/adapter-interfaces": minor
"@authhero/multi-tenancy": patch
---

Let plus-addresses (`user+tag@example.com`) skip Home Realm Discovery for a connection, so that they continue with the application's normal login steps. Off by default: set `options.hrd_skip_plus_addresses: true` on the connection. Domains with an enforced Google Workspace sign-in ignore the option.
