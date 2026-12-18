---
title: Erasure Block Service (Pilot)
description: How a permanent erasure decision is kept outside a tenant's database, in a Durable Object and an append-only R2 journal.
---

# Erasure Block Service (Pilot)

> **Status: pilot, not in use.** No AuthHero route calls this service, and nothing runs unless a host deploys it. It is step 2 of [#1979](https://github.com/sesamyab/authhero/issues/1979). It does not erase or encrypt anything by itself.

A point-in-time restore of a tenant's D1 database brings back everything that was deleted after that point. A decision to erase a user for good therefore can't live only in that database. This service keeps it in two places outside it:

- **A Durable Object per tenant**, the block service. It knows whether the tenant is open, which erasures are intended, which work is still running, and how far the journal goes.
- **A journal in R2**, one immutable object per decision. It is the authoritative record. The tombstones in D1 are a copy of it.

```text
erasures/v1/{tenant_id}/000000000001   previous_digest: null
erasures/v1/{tenant_id}/000000000002   previous_digest: sha256(entry 1)
erasures/v1/{tenant_id}/000000000003   previous_digest: sha256(entry 2)
                                         ▲
block service: anchor = 3, sha256(entry 3)
```

The anchor matters because a listing can't show that the last entry is missing.

An entry holds the tenant id, an opaque `sub_…` id, an operation id, its number, a timestamp and the previous digest. It never holds a `user_id`, since that can contain an email address. These fields can still be personal data together, so the journal needs access control and a retention decision of its own.

## The four states

Each state promises something different. They are separate fields, and none is derived from another.

| State                     | Field                | Meaning                                                                         |
| ------------------------- | -------------------- | ------------------------------------------------------------------------------- |
| 1. Decision journalled    | `decision`           | The entry was read back from R2 and is anchored. It can't be taken back.        |
| 2. Block in effect        | `block_effective_at` | The local batch is verified, and no work that started earlier is still running. |
| 3. Live data erased       | `live_erased_at`     | The purge of the live database is verified.                                     |
| 4. Recovery window passed | `recovery_passed_at` | No recoverable copy is left. Always `null` until restores are handled (step 5). |

Before all of them, `intended_at` marks the moment new work for the user is refused.

## Deciding

1. `intend(subject_id)` stores the intent and refuses new permits for the user at once. `withdraw` takes it back, but only until an entry is reserved.
2. The caller waits until `links_changing` in the status is `false`, and only then verifies the user and its linked identities again. Since no new permit is granted after the intent, the links can no longer change.
3. `decide(operation_id)` reserves the next number together with the finished entry, and writes it with `If-None-Match: *`. While a permit that may change the links is out, it refuses with `links_changing` instead. It does not continue by itself, and links that were verified before that are out of date: go back to step 2.
4. The service reads the entry back. If it is exactly the reserved one, the anchor moves and the decision is final.

A tenant has at most one entry on its way, so numbers have no gaps. Other decisions wait for it. If its outcome is still unknown after a new attempt, they are refused with `another_decision_pending`. Nothing is reserved for them then, and no alarm completes them: the user stays blocked by the intent, and the caller has to call `decide` again.

A write that fails or times out may still have landed. The service keeps the number and the bytes, reports `pending`, and tries the same write again from an alarm, with pauses from 30 seconds up to an hour. The alarm is set before the number is reserved, so an operation that got `pending` is completed even if nobody asks again. A `404` proves only that the entry was missing at that moment, so it never releases the number.

| Interrupted                      | What is left                       | What happens next                                   |
| -------------------------------- | ---------------------------------- | --------------------------------------------------- |
| Before the reservation           | The intent                         | The user stays blocked. `decide` is called again.   |
| After the reservation, before R2 | The reserved entry                 | The same entry is written.                          |
| After R2, before the anchor      | The reserved entry, and the object | The object is recognized and anchored.              |
| Another entry is at the number   | The reservation, marked            | The tenant closes for good. Nothing is tried again. |

The last case means that something else wrote to the journal, or that the service runs on an old copy of its own state. It needs a person.

## Permits

Protected work asks for a permit first, checks it with `permitHolds` right before it hands over a result, and gives it back with `closePermit`. A permit does not expire: a caller that went silent may still be working. `confirmBlockEffective` and `open` are refused while a relevant permit is out.

Work that links or unlinks identities needs a permit with `changes_links: true` for **every** user involved. Other permits do not hold back `decide`, since `changes_links` is `false` unless it is asked for.

How to settle a permit whose holder is gone for good is open. Until step 3 decides that, the block simply isn't confirmed.

## Closed by default

A tenant is closed until `initialize` and `open` have succeeded. `open` reads the journal from the first entry to the anchor and refuses on a gap, a broken chain, or an entry after the anchor. A long journal takes several calls. Each `close` raises the traffic generation, so a permit from before it never holds again.

If the Durable Object's state is lost while the journal has entries, `initialize` refuses. Nothing can then show that the journal is complete.

## Running it

The package does not import `cloudflare:workers`, so the host owns a small Durable Object class around `ErasureBlockService` from `@authhero/cloudflare-adapter/erasure`. There is an [example in the repository](https://github.com/sesamyab/authhero/blob/main/packages/cloudflare/src/erasure/durable-object.example.ts); it is not part of the published package. The host is responsible for this:

- Always address each object by tenant id, with `getByName()` or `idFromName()`, and give it SQLite storage. The object then [knows its name](https://developers.cloudflare.com/durable-objects/api/id/#name), also when an alarm wakes it. With `idFromString()` it does not, and the example host refuses to start.
- Call `alarm()` from the object's alarm handler.
- Use a private bucket that only this Worker can write to, with a [bucket lock](https://developers.cloudflare.com/r2/buckets/bucket-locks/) so no entry can be deleted or replaced. The service handles that R2 answers a retry with an error under a lock. A conditional write protects an entry only as long as it exists.
- Never restore the object with its own point-in-time recovery, and never call `deleteAll()` on it.
- Never log entries or the ids in them.
