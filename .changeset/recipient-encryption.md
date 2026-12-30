---
"authhero": minor
"@authhero/multi-tenancy": minor
"@authhero/cloudflare-adapter": minor
---

Config sync can encrypt secrets with the recipient tenant's own key, so a tenant worker needs no key of the control plane.

- `createDispatchSyncConfig` and `createDispatchSyncDefaults` take `recipientEncryption`, with a function that returns the tenant's key and the key ring that opens the stored secrets. A sync sends nothing when the tenant has no key or a secret cannot be opened, and never falls back to a shared key.
- `initMultiTenant` takes `recipientKeyId`. Pass it together with `recipientEncryption`, so the sync status computes the same hash. A new key id makes the next sync write the secrets again.
- `createWfpTenantApp` takes `encryptionKeys`: the tenant's own keys by id, and which one to write with. A new key can be read with before it is used for writing.
- `authhero` exports `mapSecretFields`, which applies a function to the secret fields of a config row.

Nothing changes without these options. Upgrade the tenant workers before you set `recipientEncryption`: an older worker answers `404` and nothing is written.
