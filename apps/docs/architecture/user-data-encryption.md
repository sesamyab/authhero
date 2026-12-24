---
title: User Data Encryption (Pilot)
description: How personal data can be sealed with a key per user, so that destroying the key makes every copy of the data unreadable.
---

# User Data Encryption (Pilot)

> **Status: pilot, not in use.** Nothing in AuthHero calls this module. No login, event, log or archive is encrypted by it, and deleting a user works as before. It is the first part of step 3 of [#1979](https://github.com/sesamyab/authhero/issues/1979).

A row can be deleted from a database, but not from a backup or an append-only archive. If the personal data in those copies is sealed with a key of its own per user, destroying that key makes all of them unreadable.

`createUserDataEncryption(storage, keks)` from `authhero` has two operations. `storage` is an `ErasureStorage`, which a host creates explicitly; it is not part of the data adapters.

```ts
const keks = await createTenantKeyEncryptionKeys(env.ENCRYPTION_KEY);
const encryption = createUserDataEncryption(createErasureStorage(db), keks);

const context = { tenant_id, subject_id, purpose: "audit" };
const sealed = await encryption.seal(context, bytes, guard);
if (sealed.outcome === "sealed") {
  const opened = await encryption.open(context, sealed.sealed);
}
```

## Keys

- A **data key** is 256 random bits for one tenant, subject and purpose, with a random id. The first `seal` creates it. It is stored only wrapped.
- A **key-encryption key** (KEK) wraps the data keys of a tenant. It comes from a `KeyEncryptionKeyProvider`.

When two first calls compete, the database picks one key, and both seal with that one. An unwrapped data key exists only during a call and is never cached, since a cached key would outlive its erasure.

A sealed value names its key by the random id. The version of a key only tells which one is active, and it can repeat: if a restore loses a key, the next one gets the same version. The id never repeats, so the lost key is reported as `key_missing` and not as tampering. It can also be copied back later under any free version.

### Key-encryption keys from `ENCRYPTION_KEY`

`createTenantKeyEncryptionKeys(value, previous)` needs no new secret. It takes the base64 value of the `ENCRYPTION_KEY` that already [encrypts secret fields](/security/encryption-at-rest), with the same check of its length, and derives a separate KEK per tenant with HKDF-SHA-256. `ENCRYPTION_KEY` itself never wraps a user key.

| What            | HKDF `info`                               | Length   |
| --------------- | ----------------------------------------- | -------- |
| KEK of a tenant | `["authhero:user-key-kek:v1", tenant_id]` | 256 bits |
| Fingerprint     | `["authhero:user-key-kek-id:v1"]`         | 128 bits |

The salt is empty. The `kek_id` that is stored with each data key is `hkdf-v1.<fingerprint>`. It names the derivation and the root key, without telling anything about the key.

**Replacing `ENCRYPTION_KEY`.** Pass the new value first and the old one in `previous`. New data keys use the new root, and existing ones stay readable under the old one.

```ts
await createTenantKeyEncryptionKeys(env.ENCRYPTION_KEY, [
  env.PREVIOUS_ENCRYPTION_KEY,
]);
```

Before the old value is dropped, every user key that names it has to be wrapped again under the new one. That is **not built yet**, so an old value can't be retired. It also has to stay available for as long as a backup from before the re-wrapping may be restored. Without it, everything sealed under those keys is lost.

**Removing a tenant.** A derived KEK can be calculated again as long as the root key exists, so it can't be destroyed for one tenant. The data of a removed tenant becomes unreadable once its rows in `user_keys` are deleted **and** the last backup that contains them has expired.

**Separation.** Everyone with `ENCRYPTION_KEY` can derive the KEK of every tenant that uses it. Tenants are kept apart by cryptography, not by who holds the secret.

A host that keeps its KEKs elsewhere, such as in a key service, can implement `KeyEncryptionKeyProvider` itself.

## Where keys are stored

Wrapped keys, tombstones and generations are in the database that holds the tenant's users. Both adapters below pass the same test suite. DynamoDB is not supported.

| Adapter                    | Database                                      | Migration                                   |
| -------------------------- | --------------------------------------------- | ------------------------------------------- |
| `@authhero/drizzle`        | The tenant's own D1                           | `0035_erasure_storage`, `0038_user_key_ids` |
| `@authhero/kysely-adapter` | MySQL 8, shared by many tenants (PlanetScale) | `2026-12-29T12:00:00_erasure_storage`       |

The migrations only create empty tables, and `0038` adds a column and an index to one of them. The kysely storage needs interactive transactions. Ids compare by bytes there too, also where `users` ignores case, so a subject has to be registered with the `user_id` as it is stored in `users`.

## Switching to a restored branch

For a database that several tenants share. On PlanetScale a restore creates a new branch, so production is only affected once traffic is switched to it. **This procedure has not been built or rehearsed.** It is what a switch would have to do, and the gaps below show what is missing.

A restored branch differs from production in both directions, for all its tenants at once:

- **It brings back** destroyed keys, erased users, revoked sessions and older generations. Tombstones that were written since the restore point are gone.
- **It lacks** the keys and subjects that were created since. What was sealed with those keys can't be read without them, although nobody was erased.

### Steps

1. **Keep the old branch.** It is the only copy of the newer keys. Keep every `ENCRYPTION_KEY` that a key in the restored branch names.
2. **Close every tenant in the database**, and make sure that nothing writes to the old branch any more.
3. **Install a new traffic generation for every tenant**, higher than any that was handed out before. The restored one can match an approval from before the switch.
4. **Apply every erasure in every tenant's journal again**, from the first entry. Recording a tombstone twice is harmless, so the exact restore point doesn't matter. For each entry: lock the subject's row, write the tombstone, mark the subject as erased and clear its `user_id`, delete its keys and sessions, and purge its other data.
5. **Copy the newer subjects and keys** from the old branch, except for subjects with a tombstone. This comes after step 4, because someone who registered again after an erasure has the same `user_id` as the erased subject. Match keys by `key_id`. If a version is taken, use the next free one: sealed values don't depend on it.
6. **Compare** the number of tombstones per tenant with the anchor of its journal, and check that no erased subject has a key.
7. **Switch the traffic**, then open the tenants one by one.
8. **Delete the old branch** when all of this is verified. Until then it still holds what was erased.

### Known gaps

- There is no list of the tenants in a database, and no way to close all of them at once. The [block service](/architecture/erasure-block-service) works per tenant.
- A tenant without a block service has no journal, so its erasures can't be applied again.
- An ordinary `DELETE /users/{id}` is not in any journal. Those users come back.
- Nothing notices that a branch was restored. Someone who switches to it without this procedure undoes erasures unseen.
- Nothing records how far a journal has been applied to a database, so an interrupted run starts from the beginning.
- If the old branch is gone, step 5 is impossible. `open` then reports `key_missing`.
- If one tenant's journal is damaged, it isn't decided whether only that tenant stays closed or all of them do.
- A destroyed key can be recovered until the last backup or branch that contains it is gone.

## Format

Both layers are AES-256-GCM with a random 96-bit IV, using WebCrypto only.

| What         | Form                                | Authenticated data                                                   |
| ------------ | ----------------------------------- | -------------------------------------------------------------------- |
| Sealed value | `v1.<key_id>.<iv>.<ciphertext+tag>` | `["authhero:user-data:v1", tenant, subject, purpose, key_id]`        |
| Wrapped key  | `v1.<iv>.<ciphertext+tag>`          | `["authhero:user-key:v1", tenant, subject, purpose, key_id, kek_id]` |

The authenticated data and the HKDF `info` are JSON arrays in UTF-8, so different contexts never give the same bytes. A value or a key that is moved to another tenant, user, purpose or key id doesn't open. The length of the plaintext stays visible.

## Outcomes

`seal` and `open` return a result for everything that can be expected. They throw when the database or the provider fails.

| Outcome                | From   | Meaning                                                                                              |
| ---------------------- | ------ | ---------------------------------------------------------------------------------------------------- |
| `sealed`, `opened`     |        | It worked.                                                                                           |
| `refused`              | `seal` | The subject isn't active, a generation moved on, or it is erased. Never store the plaintext instead. |
| `erased`               | `open` | There is a tombstone. The data is gone on purpose.                                                   |
| `key_missing`          | `open` | No key and no tombstone: a lost key, or a wrong key id or context. No key is created.                |
| `kek_unavailable`      | both   | The provider doesn't have the KEK that the stored key names.                                         |
| `rejected` with `part` | both   | The envelope, the wrapped key or the value was changed, or belongs to another context.               |

`open` doesn't decide who may read a value, nor whether the tenant is open. That stays with the caller and the [block service](/architecture/erasure-block-service).

Errors and results contain no key and no plaintext. What a provider throws is replaced by a fixed message, so a provider has to log its own failures.

## What this doesn't do yet

- Nothing seals events before they are written, so the [audit archive](/architecture/audit-archive) has to stay off.
- Nothing destroys keys. Erasure of live data is a later part of step 3.
- A destroyed key can still be recovered from a backup of the database until that backup expires.
