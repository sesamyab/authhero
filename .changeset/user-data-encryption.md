---
"authhero": minor
"@authhero/adapter-interfaces": major
"@authhero/drizzle": major
"@authhero/multi-tenancy": patch
---

Add `createUserDataEncryption`, which seals and opens personal data with a key per user and purpose (#1979). Keys are stored only wrapped, under key-encryption keys from a provider. `createTenantKeyEncryptionKeys(ENCRYPTION_KEY)` is a ready-made one that derives a key per tenant from the existing `ENCRYPTION_KEY`. Replacing `ENCRYPTION_KEY` then requires that the user keys are wrapped again before the old value is dropped.

**Breaking for code that calls or implements `ErasureStorage`:** every user key now has a random `key_id`. `keys.insertFirst` requires it, and `keys.get` takes it instead of the version. Nothing else in these two packages changes incompatibly. The drizzle migration `0038_user_key_ids` adds the column and a unique index to `user_keys`.

It is not used by AuthHero yet: no login, event or archive is encrypted, and nothing changes unless a host calls it.

`@authhero/multi-tenancy` accepts `@authhero/adapter-interfaces` 5.x as well as 4.x.
