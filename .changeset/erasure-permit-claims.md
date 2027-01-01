---
"@authhero/cloudflare-adapter": major
"@authhero/adapter-interfaces": major
"@authhero/drizzle": minor
"@authhero/kysely-adapter": minor
---

Erasure block service (pilot, #1979): a permit whose holder is gone no longer holds up an erasure or the opening of a tenant.

- `claimPermit` replaces `permitHolds`. A permit is claimed once, right before its result is handed over. Permits that were never claimed hold nothing back.
- A claim that isn't given back still blocks. `settleClaim` records a person's decision about it, and `claims` lists them. Nothing is settled by time.
- `ErasureStorage.subjects.raiseGenerations` raises a subject's generations, so writes that were approved earlier change nothing. An intent names the generation to reach, `confirmWritesFenced` checks it against what the tenant's current database answers, and `decide` and both confirmations require it. After a close it has to be confirmed again.
- A Durable Object with existing state is upgraded when it starts. Permits it already holds count as claimed.

**Breaking for code that uses `@authhero/cloudflare-adapter/erasure`:** `openPermit` takes a list of subjects with their generations, `closePermit` takes the claim id, `open` takes `installed_generation`, and `links_changing` is replaced by `writes_fenced`. **Breaking for code that implements `ErasureStorage`:** `subjects.raiseGenerations` is new.

There is no database migration. Nothing in AuthHero uses the service yet, so nothing changes unless a host calls it.
