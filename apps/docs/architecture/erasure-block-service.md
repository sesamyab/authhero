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
| 2. Block in effect        | `block_effective_at` | The local batch is verified, and no earlier work can still take effect.         |
| 3. Live data erased       | `live_erased_at`     | The purge of the live database is verified.                                     |
| 4. Recovery window passed | `recovery_passed_at` | No recoverable copy is left. Always `null` until restores are handled (step 5). |

**After a close.** The times stay, but they are about the database as it was then. `block_effective_at` doesn't say that the block holds now: while the tenant is closed, a late write can still get into the database until the new traffic generation is installed, and a restored database can contain the user again. `writes_fenced` in the status is `false` after every close, until the fence is confirmed again. An erasure that isn't finished can't go on before that. One that has all its times isn't reopened: its journal entry has to be applied to the restored database again, which is step 5 of the pilot and isn't built.

Before all of them, `intended_at` marks the moment new work for the user is refused.

## Deciding

1. `intend(subject_id)` stores the intent and refuses new permits for the user at once. `withdraw` takes it back, but only until an entry is reserved.
2. The caller reads the traffic generation from the database with `tenantGenerations.get(tenant_id)`, and then raises the user's generations with `subjects.raiseGenerations(tenant_id, subject_id, fence_generation)`, where the last one comes from the status of the intent. It reports both answers with `confirmWritesFenced`. From then on a write from an earlier permit changes nothing, so the links can no longer change. Only now does the caller verify the user and its linked identities again.
3. `decide(operation_id)` reserves the next number together with the finished entry, and writes it with `If-None-Match: *`. Without step 2 it refuses with `writes_not_fenced`. That is also the answer if the tenant was closed after step 2: go back to step 2.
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

## Permits and claims

Protected work has to hold a permit, and a permit never expires. Its holder can disappear at any point, so what it can still do is limited instead:

- **In the database** its writes are fenced off. A permit is tied to the generations its holder read before asking for it, and every write compares them in its own SQL. The erasure raises them after the intent.
- **Outside the database**, such as handing over a token or sending a message, it can do something only after a claim. A claim is granted once, and never after the intent.

So a permit without a claim holds nothing back. A claim from before the intent does: nobody can tell from the outside whether its result was handed over.

```ts
const subject = await erasure.subjects.get(tenant_id, subject_id); // 1. read
if (!subject) return;
const permit = block.openPermit([subject]); // 2. ask, with what was read
if (permit.outcome !== "granted") return;
// 3. write, comparing subject.auth_generation, subject.link_revision
//    and permit.traffic_generation in the SQL
const claim_id = crypto.randomUUID();
if (block.claimPermit(permit.permit_id, claim_id).outcome === "granted") {
  // 4. hand over the result, in this invocation
}
block.closePermit(permit.permit_id, claim_id); // 5. when that is over
```

**Read once, before asking.** The order of 1 and 2 matters, and step 3 must use the values from step 1. **Nothing enforces this.** A holder that reads the user again after an erasure has begun gets the raised generation, and a write with that one passes until the local batch has marked the user as erased.

Work that links or unlinks identities asks for **one** permit for every user involved. It is granted for all or none, and its write compares the auth generation and the link revision of all of them in one statement. No such write exists in AuthHero yet. The tests have [a statement for it](https://github.com/sesamyab/authhero/blob/main/packages/kysely/test/helpers/link-subjects.ts) that runs on SQLite and MySQL 8.4. On MySQL it needs the default isolation level, `REPEATABLE READ`, and a link or a raise can lose a deadlock. The storage repeats the raise by itself, and the statement in the tests is repeated the same way.

### How the fence is proven

The service remembers the highest auth generation that any permit in the tenant was asked for with, also after the permit is given back. An intent gets the next number, as `fence_generation`. Once the database has that number or a higher one for the user, no write from an earlier permit can match. `confirmWritesFenced` refuses anything lower, so these are all refused: generations that were raised too early, and a plain read of a user who wasn't raised. No clock is involved.

**The answer must come from the primary of the tenant's current database, and be read after the intent.** A number proves something only as long as the database can't go below it, and a restore can take it there. A restore needs a close, and a close changes the traffic generation. So the caller reports that one too, read before the raise, and an answer from before the last close is refused with `answer_outdated`.

What it can't see:

- **Whether the reported numbers are true.** The caller has to pass on what the tenant's own database answered, and both parts from the same attempt. A user that was read before a restore, reported with a traffic generation that was read after it, is accepted. That does harm only if the user was read before the current intent. If it was read after it, earlier writes still fail on the traffic generation.
- **A write that compares something else** than what its permit was asked for with, as described above.
- **Work from before the object was upgraded**, if its permit was already given back. Close and open the tenant once after the upgrade if the object was in use before.

`null` means that the database has no such user. It is accepted only if the tenant was closed since the intent, since earlier writes then fail on the traffic generation. Otherwise it is refused with `subject_missing`: most likely the wrong tenant or database was asked.

### Rules

"Blocks" means that `confirmBlockEffective` is refused with `unsettled_claims`.

| Case                                            | What happens                                                                                                                                                                                                                                                             | Blocks        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| Crash before the claim                          | A late write changes nothing, and a late claim is refused.                                                                                                                                                                                                               | No            |
| Crash after the claim                           | The claim stays, however old it is. The decision can still be journalled.                                                                                                                                                                                                | Until settled |
| The answer to a claim is lost                   | The holder hands nothing over and closes the permit with its claim id. That works whether the claim arrived or not, and one that arrives later is refused. If the holder disappears too, it is a crash after the claim.                                                  | Until closed  |
| A claim is tried again                          | Refused with `already_claimed`, also with the same claim id. Only the id that was granted can close the permit, so a refused duplicate can't release it.                                                                                                                 | As before     |
| Intent between permit and claim                 | The claim is refused with `erasing`. A write counts if it came before the generations were raised, and changes nothing after.                                                                                                                                            | No            |
| Intent between claim and hand-over              | The holder may finish. Its writes change nothing once the generations are raised.                                                                                                                                                                                        | Until closed  |
| One permit for several users                    | An intent for any of them refuses the claim and fences off the write for all. Once claimed, it blocks each of them.                                                                                                                                                      | Each of them  |
| The tenant is closed and opened                 | Permits without a claim are void. `open` waits for claims from before the close, and until the database has the new traffic generation.                                                                                                                                  | Opening, too  |
| The database is restored to lower generations   | The traffic generation is kept outside the database and is higher than any earlier one, so old writes still change nothing. The fence of every unfinished erasure has to be confirmed again, before the decision, the block and the live data. Claims are not forgotten. | As before     |
| A person settles a claim twice                  | The first decision stays and is returned with `already_settled`.                                                                                                                                                                                                         | No longer     |
| A person settles a claim that was still running | Nothing can stop what it hands over, and the block may have been reported too early. Its writes still change nothing. If it closes its permit, `holder_returned_at` shows that the decision was wrong.                                                                   | No longer     |
| A permit from before claims existed             | It may have passed its last check, and nothing tells what its writes compare. So it counts as claimed, and the decision waits for it too.                                                                                                                                | Until settled |

### When has an invocation ended?

Nothing that Cloudflare documents (checked on 1 January 2027) proves it well enough to settle a claim automatically, so this service never does.

| Signal                                                                                                    | Why it isn't proof                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Time passing                                                                                              | An HTTP invocation has [no limit on its duration](https://developers.cloudflare.com/workers/platform/limits/#duration) while the client is connected.                                                                                                                                                                                                                                 |
| A new deployment or a runtime update                                                                      | Running invocations may continue, after a runtime update for [up to 20 minutes](https://developers.cloudflare.com/workers/platform/limits/#runtime-updates).                                                                                                                                                                                                                          |
| The disposer of an RPC stub                                                                               | It runs when the last stub is [disposed](https://developers.cloudflare.com/workers/runtime-apis/rpc/lifecycle/), which the caller can do early. What happens when the connection breaks isn't documented, and the Durable Object can restart without [any hook](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/#working-without-shutdown-hooks). |
| An error or a broken connection                                                                           | It tells about the connection, not about the other side. A Durable Object's method even [runs to completion](https://developers.cloudflare.com/workers/runtime-apis/rpc/lifecycle/#canceling-calls) when its call is canceled.                                                                                                                                                        |
| No event from a Tail Worker                                                                               | Delivery isn't promised, so a missing event means nothing.                                                                                                                                                                                                                                                                                                                            |
| An event from a [Tail Worker](https://developers.cloudflare.com/workers/observability/logs/tail-workers/) | The best there is: it is sent after the invocation has finished. But it has to be tied to the claim, for example by logging the permit id, and it isn't stated that all `waitUntil` work is over by then.                                                                                                                                                                             |

The holder's own `closePermit` is reliable, because it says so itself. For the rest a person decides, and can use an event from a Tail Worker as evidence.

### Settling a claim

`claims()` lists the claims, and `settleClaim(permit_id, { settled_by, reason })` records a person's decision that one of them can have no further effect. It is kept for good with the time:

- `settled_by` is `operator_` and 32 random hexadecimal digits. The host keeps the list of who that is somewhere else. A name or an email address is refused.
- `reason` is `invocation_ended`, `effect_completed` or `effect_prevented`. There is no free text, and no reason for a claim that is merely old.

**Retention.** A settled claim keeps the subject ids, the operator's id and the times for as long as the object exists, and there is no method to remove it. The ids are opaque, but they are personal data for as long as something else can tell who they are. So give the host's list of operators a retention period of its own. How long the object itself is kept follows the journal, which isn't decided yet.

There is no HTTP route for settling, and it must never be called from a timer. The status of an erasure counts such decisions in `claims_settled_by_decision`, so a block that rests on one can be told from a block that doesn't.

### When it is stuck

| Answer                                                        | Way out                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `generation_too_low`                                          | Raise again with `fence_generation`. That also gets past a permit that was asked for with a generation too high, and the user can get permits again if the intent is then withdrawn.                                                                                                                                                                                                                                                             |
| `generation_too_high`                                         | From `openPermit`: a generation is more than 2^20 above every earlier one in the tenant. It counts for nothing. Check what was read. If the database really has that number, something raised the user far too high. Then close the tenant first, correct the number in the database, install the new traffic generation from the status, and open. Without the close, a write that was fenced off can pass again. The user can still be erased. |
| `answer_outdated`                                             | Read the traffic generation again, then raise again, and report both.                                                                                                                                                                                                                                                                                                                                                                            |
| `subject_missing`                                             | Check the tenant and the database. If the user really isn't there, take the intent back with `withdraw`, or close and open the tenant.                                                                                                                                                                                                                                                                                                           |
| `earlier_permit`, `unsettled_claims`                          | The holder closes the permit, or a person settles the claim.                                                                                                                                                                                                                                                                                                                                                                                     |
| `writes_not_fenced`                                           | The fence was never confirmed for this intent, or the tenant was closed since. Once the tenant is open, raise and confirm.                                                                                                                                                                                                                                                                                                                       |
| `generation_not_installed`, and the database has a higher one | First find out why: the service may be running on an old copy of its state. If it isn't, call `close()` until the status has the same generation as the database, and open. A generation never goes down.                                                                                                                                                                                                                                        |

## Closed by default

A tenant is closed until `initialize` and `open` have succeeded. `open` reads the journal from the first entry to the anchor and refuses on a gap, a broken chain, or an entry after the anchor. A long journal takes several calls. Each `close` raises the traffic generation, so nothing that was permitted before it counts again.

`open` also needs to know that the database has that generation, in `installed_generation`. To restore a database:

1. `close()` the tenant. Never restore before that.
2. Restore the database.
3. Install the new traffic generation from the status with `tenantGenerations.install`. Until this is done, a late write can still get in.
4. Apply the journal again and check the result. This is step 5 of the pilot and isn't built.
5. Call `open({ installed_generation })` with what the database's primary has now.

If the Durable Object's state is lost while the journal has entries, `initialize` refuses. Nothing can then show that the journal is complete.

## Running it

The package does not import `cloudflare:workers`, so the host owns a small Durable Object class around `ErasureBlockService` from `@authhero/cloudflare-adapter/erasure`. There is an [example in the repository](https://github.com/sesamyab/authhero/blob/main/packages/cloudflare/src/erasure/durable-object.example.ts); it is not part of the published package. The host is responsible for this:

- Always address each object by tenant id, with `getByName()` or `idFromName()`, and give it SQLite storage. The object then [knows its name](https://developers.cloudflare.com/durable-objects/api/id/#name), also when an alarm wakes it. With `idFromString()` it does not, and the example host refuses to start.
- Call `alarm()` from the object's alarm handler.
- Keep `claims` and `settleClaim` away from ordinary callers. Only an operator may use them.
- The object upgrades its tables when it starts. Code from before claims existed can't grant permits on the new tables: it fails instead of overlooking a claim.
- Use a private bucket that only this Worker can write to, with a [bucket lock](https://developers.cloudflare.com/r2/buckets/bucket-locks/) so no entry can be deleted or replaced. The service handles that R2 answers a retry with an error under a lock. A conditional write protects an entry only as long as it exists.
- Never restore the object with its own point-in-time recovery, and never call `deleteAll()` on it.
- Never log entries or the ids in them.
