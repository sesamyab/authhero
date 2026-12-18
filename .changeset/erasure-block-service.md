---
"@authhero/cloudflare-adapter": minor
---

Block service and external journal for permanent erasure, the second step of #1979. Nothing uses them yet, and login, refresh, user deletion and the Management API work as before.

The new subpath `@authhero/cloudflare-adapter/erasure` exports `ErasureBlockService`, which a host runs in one SQLite-backed Durable Object per tenant. It blocks a user from the moment an erasure is intended, writes the decision to a numbered, digest-chained journal in R2, and keeps the anchor of that journal outside the tenant's database. A tenant starts closed, and stays closed while anything about its journal is uncertain.
