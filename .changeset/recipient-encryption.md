---
"authhero": minor
"@authhero/multi-tenancy": minor
"@authhero/cloudflare-adapter": minor
---

Config sync can encrypt secrets with the recipient tenant's own key. That key also opens the secrets the tenant inherits, so keep it away from the tenant's operators.

- `createDispatchSyncConfig` and `createDispatchSyncDefaults` take `recipientEncryption`, with a function that returns the tenant's key and the key ring that opens the stored secrets. A sync sends nothing when the tenant has no key or a secret cannot be opened, and never falls back to a shared key.
- `initMultiTenant` takes `recipientKeyId`. Pass it together with `recipientEncryption`, so the sync status computes the same hash. If it fails or returns no id for a tenant, a rollout syncs that tenant in its last wave, so it does not hold up the others, and `reconcileConfigDrift` counts it in `failedLookups`. A new key id makes the next sync write the secrets again.
- `createWfpTenantApp` takes `encryptionKeys`: the tenant's own keys by id, and which one to write with. A new key can be read with before it is used for writing. The worker refuses an encrypted push with a secret that is not under one of these keys.
- `applyResolvedConfigBlock` takes `ownKeyIds`, and `assertEncryptedForRecipient` does the same check, for hosts with a receiver of their own.
- A resource server's `signing_secret` is left out of encrypted pushes. A value the worker already has is kept.
- `@authhero/cloudflare-adapter` accepts `authhero` 10 as a peer, which `@authhero/multi-tenancy` requires.
- Hosts on `authhero` 9 with `@authhero/multi-tenancy` 15.6 to 15.18 cannot install this version of `@authhero/cloudflare-adapter`, because its peer range now starts at `@authhero/multi-tenancy` 15.21, which needs `authhero` 10.10 or later. Upgrade `authhero` and `@authhero/multi-tenancy` together with it.
- `authhero` exports `mapSecretFields`, which applies a function to the secret fields of a config row.

Nothing changes without these options. Upgrade the tenant workers before you set `recipientEncryption`: an older worker answers `404` and nothing is written.
