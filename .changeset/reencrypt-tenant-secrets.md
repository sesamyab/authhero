---
"authhero": minor
"@authhero/cloudflare-adapter": minor
---

Add a tool that encrypts the stored secrets of a tenant with its own database again under a new key, and checks whether a stored value still needs the old keys.

- `authhero` exports `reencryptStoredSecrets` and `scanStoredSecrets`. The first is a dry run unless `write` is set. It is safe to run while the Worker is live, and to stop and repeat.
- `@authhero/cloudflare-adapter/wfp` exports `runTenantSecretsCommand`, a command line around both, with access to D1 through a binding (`createD1SecretsDatabase`) or the HTTP API (`createD1HttpSecretsDatabase`), and `tenantSecretsOptions` for use inside a Worker.
- Upgrade `authhero` together with `@authhero/cloudflare-adapter`: its `/wfp` entry imports these functions.

Nothing runs by itself, and no endpoint is added.
