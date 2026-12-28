---
"authhero": minor
"@authhero/adapter-interfaces": minor
"@authhero/drizzle": minor
---

Add `createUserDataEncryption`, which seals and opens personal data with a key per user and purpose (#1979). Keys are stored only wrapped, under key-encryption keys from a provider. `createTenantKeyEncryptionKeys(ENCRYPTION_KEY)` is a ready-made one that derives a key per tenant from the existing `ENCRYPTION_KEY`. Replacing `ENCRYPTION_KEY` then requires that the user keys are wrapped again before the old value is dropped.

Every user key now has a random `key_id`, which `ErasureStorage` requires in `keys.insertFirst` and takes in `keys.get` instead of the version. The drizzle migration `0038_user_key_ids` adds the column and a unique index to `user_keys`.

It is not used by AuthHero yet: no login, event or archive is encrypted, and nothing changes unless a host calls it.
