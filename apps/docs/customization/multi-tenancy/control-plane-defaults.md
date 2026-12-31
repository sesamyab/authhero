---
title: Control Plane Defaults (WFP)
description: How Workers-for-Platforms tenants inherit default connections, prompts, branding and shared OAuth secrets from a control plane — pushed into each tenant's own database and kept readable but not decryptable by the tenant.
---

# Control Plane Defaults for WFP Tenants

When every tenant shares one Worker and one database, a child tenant inherits
defaults from the **control plane tenant** at request time via
[Runtime Fallback](./runtime-fallback) — the adapter simply reads the control
plane tenant's rows from the same database.

That breaks under [Workers for Platforms](../../deployment/cloudflare-wfp)
(WFP), where each tenant runs in its **own Worker with its own D1 database**. A
tenant Worker cannot read the control plane's database at request time, so it
has nothing to fall back to.

This page describes how a WFP tenant still gets its default connections,
prompts, branding and **shared social-login secrets** (Google, Apple, …) — and
how it can hold those secrets at rest without being able to decrypt them.

::: tip Durable delivery
Delivery of the projection is made durable by [Tenant Operations](./tenant-operations.md): on control planes using the Cloudflare Workflows executor, the seed runs as a retried workflow step _before_ the tenant is marked `ready`, followed by a verification step — a lost or failed seed can no longer produce a `ready` tenant with an empty database.
:::

## The core idea: push a durable copy, don't pull on the hot path

The naive fix is a request-time call from the tenant Worker to the control
plane (service binding + a short cache). It works, but it re-introduces shared
fate: if the control plane is degraded, a cold tenant isolate fails its first
logins. That defeats the isolation WFP exists to provide.

Instead, **the control plane's defaults are projected into each tenant's own
database**, under the control plane tenant id. The tenant Worker then reads
**only its own D1**, and the existing runtime fallback resolves the inherited
rows with **no read-path change** — the tenant database is, in effect, a
miniature control-plane-colocated database.

|                      | Pull (cache)                      | **Push (projection)**                |
| -------------------- | --------------------------------- | ------------------------------------ |
| Read path            | new remote source, blocks on miss | existing runtime fallback, unchanged |
| Control plane outage | cold isolate fails                | serves last-known-good from D1       |
| Freshness            | bounded by cache TTL              | bounded by rollout cadence           |
| Where new code lives | request path                      | rollout (write) path only            |

::: tip
Defaults, schema migrations and tenant Worker code all change at **release
cadence**, not per request. A push on change — made durable later by Cloudflare
Workflows — is the right tool, and the same rollout mechanism serves all three.
:::

## Topology

```mermaid
flowchart TB
    subgraph Edge["Cloudflare edge"]
        Proxy["@authhero/proxy<br/>(host → tenant → upstream)"]
    end

    subgraph CP["Control plane Worker"]
        CPApp["authhero + multi-tenancy"]
        CPDB[("Shared DB<br/>(PlanetScale / kysely)")]
        CPApp --- CPDB
    end

    subgraph NS["Dispatch namespace: authhero-tenants"]
        T1["tenant-acme-auth<br/>(authhero Worker)"]
        T1DB[("acme D1<br/>(own + projected CP rows)")]
        T1 --- T1DB
        T2["tenant-globex-auth"]
        T2DB[("globex D1")]
        T2 --- T2DB
    end

    Proxy -->|"deployment_type = wfp"| T1
    Proxy -->|"deployment_type = wfp"| T2
    Proxy -->|"colocated tenant"| CPApp
    CPApp -. "rollout: project defaults<br/>(provision + on change)" .-> T1DB
    CPApp -. "rollout" .-> T2DB
```

The proxy is a single front door: it resolves the host to a tenant, then picks
an upstream by the tenant's `deployment_type` — a WFP Worker in the dispatch
namespace, or the control plane Worker for colocated tenants. The control plane
is also the **rollout source**: it projects defaults into each WFP tenant's D1.

## Request routing

A tenant can be addressed three ways. All converge on the same defaults
mechanism — the ingress path never changes how a tenant gets its defaults.

### 1. Custom domain — `login.acme.com`

```mermaid
sequenceDiagram
    participant U as User
    participant P as "@authhero/proxy"
    participant T as tenant-acme-auth (WFP)
    participant D as acme D1

    U->>P: GET login.acme.com/authorize
    P->>P: resolve host via custom_domains → acme
    P->>P: deployment_type = wfp
    P->>T: dispatch (DISPATCHER.get("tenant-acme-auth"))
    T->>D: read client, connections (own + projected CP rows)
    D-->>T: rows
    T-->>U: render login (inherited Google, branding, prompts)
```

### 2. Tenant subdomain — `acme.token.example.com`

Identical to the custom-domain case past resolution; only the resolver differs
(subdomain → tenant instead of the `custom_domains` table).

```mermaid
sequenceDiagram
    participant U as User
    participant P as "@authhero/proxy"
    participant T as tenant-acme-auth (WFP)

    U->>P: GET acme.token.example.com/authorize
    P->>P: subdomain "acme" → tenant acme
    P->>P: deployment_type = wfp
    P->>T: dispatch to tenant Worker
    T-->>U: same as custom-domain flow
```

### 3. Control plane host — `controlplane.token.example.com`

The control plane's own system identity (management API, admin UI, and the
**rollout source**). Colocated tenants are served here directly; this host is
not a tenant auth surface.

```mermaid
sequenceDiagram
    participant A as Admin UI
    participant P as "@authhero/proxy"
    participant CP as Control plane Worker
    participant DB as Shared DB

    A->>P: GET controlplane.token.example.com/api/v2/...
    P->>CP: upstream = control plane
    CP->>DB: read/write (PlanetScale)
    DB-->>CP: rows
    CP-->>A: response
```

::: warning Keep three concepts orthogonal
**Host** = which tenant's auth surface (`acme.token.example.com` / custom
domain). **`deployment_type`** = which Worker serves it (control plane vs WFP).
**`controlplane.token.example.com`** = the control plane _as itself_. A
control-plane-_colocated_ tenant is still addressed at its own host — it is not
reachable as the control plane.
:::

## Storage model: the control plane is a tenant inside the tenant's DB

Projection writes the control plane's inheritable rows into the tenant's
database **under the control plane tenant id**. So a WFP tenant's D1 physically
contains two tenants: itself, and a defaults-only copy of the control plane.

```mermaid
flowchart LR
    subgraph T1DB["acme D1"]
        direction TB
        own["tenant_id = acme<br/>• clients<br/>• users<br/>• own connections"]
        cp["tenant_id = control_plane<br/>• inherited connections (google…)<br/>• is_system resource servers<br/>• shared hooks and their code<br/>• email provider / branding / prompts"]
    end
    own -. "runtime fallback<br/>merges by strategy / is_system / scope" .-> cp
```

Because the rows live under the control plane tenant id,
[`withRuntimeFallback`](./runtime-fallback) resolves them with the **exact same
code** it uses in a shared database. Nothing on the read path is WFP-aware.

What gets projected (the "defaults bundle"):

| Entity           | Filter                                                                                                  | Consumed on read by                      |
| ---------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Connections      | all                                                                                                     | runtime fallback, matched by `strategy`  |
| Resource servers | `is_system === true`                                                                                    | runtime fallback scope inheritance       |
| Hooks            | `scope` `shared` or `platform` ([who runs a hook](./runtime-fallback.md#who-runs-a-control-plane-hook)) | runtime fallback hook inheritance        |
| Actions / code   | run by a projected hook                                                                                 | code hook execution                      |
| Email provider   | singleton                                                                                               | runtime fallback email-provider fallback |
| Branding         | singleton                                                                                               | tenant resolving control-plane branding  |
| Prompt settings  | singleton                                                                                               | tenant resolving control-plane prompts   |

## The rollout

Projection is exposed behind a **rollout adapter** — the seam for execution
strategy. Today it runs **inline** (right for validating with a single pilot
tenant). The same interface will later be backed by Cloudflare Workflows for
durable, retryable, resumable fan-out, with no change to callers.

```mermaid
sequenceDiagram
    participant Ev as "Trigger (provision / defaults change)"
    participant R as ControlPlaneRolloutAdapter
    participant CP as Control plane adapters
    participant T as Tenant adapters (D1)

    Ev->>R: syncDefaults("acme")
    R->>CP: list connections / resource servers / hooks …
    CP-->>R: decrypted rows
    loop each row (idempotent upsert by id)
        R->>T: get(control_plane, id)
        alt exists
            R->>T: update(control_plane, id, insert)
        else missing
            R->>T: create(control_plane, insert)
        end
    end
    R-->>Ev: DefaultsProjectionResult (counts)
```

Every row is **upserted by its stable id**, so re-running converges instead of
duplicating — a re-sync, a later rollout, and a provision-time seed all reach
the same state.

### Hooks that are no longer shared

A sync also **removes** hooks. When a control plane hook is deleted, or its
`scope` is set to `local`, the next sync disables the copy in each tenant's
database, removes the action or hook code it ran with its secrets, and then
removes the hook. The code is also removed when the action was deleted under its
hook, or when the hook moved to other code. The counts are in
`result.withdrawnHooks`.

A row that is missing from a payload is not enough to remove it. The control
plane sends a `hookSet` with the ids of all shared hooks and their code and the
time it read them. Nothing is removed when:

- the payload has no `hookSet` (an older control plane, or a push without hooks);
- the ids do not match the rows in the payload;
- a hook or its code could not be written;
- the control plane's tenant row did not exist, or a hook moved to other code,
  while the payload was built.

A payload that was read before the last one applied is late: its hooks and code
are ignored altogether, so it can't bring back a hook that was withdrawn. The
time is kept in `config_synced_at` of the control plane's row in the tenant's
database. `result.withdrawnHooks.skipped` says why nothing was removed.

The time is checked again before every write and delete, so an older sync that is
still running stops when a newer one starts. There is no lock: a single write
that is already on its way can still land after the newer sync's, until the next
sync repairs it. Code an older sync had just created for a withdrawn hook can
stay stored. It never runs, because no hook leads to it.

The tenant's own rows are never touched. Its own hooks and token exchange
profiles run only the tenant's own actions, so removing these copies does not
affect them. The one exception is an action of the tenant with `inherit`: it
takes its code from the system action of the control plane with the same name,
and falls back to the code stored on itself when that action is gone.

This covers the copies under the control plane's id. A tenant that was also
synced with [a resolved parent chain](#syncing-a-resolved-parent-chain) has a
second copy under its own id, which keeps running until a sync with `prune`
(_Remove unshared_ on the tenant's Operations page).

Only hooks and their code are removed this way. Connections, resource servers,
the email provider, branding, the theme, the login template and prompt settings
stay in the tenant's database when the control plane removes them.

::: warning Never sync into the control plane's own database
`getAdapters` and the target of `applyControlPlaneDefaultsPayload` must be the
tenant's own database. In the control plane's database the rows under its id are
the originals.
:::

```typescript
import { createDirectRolloutAdapter } from "@authhero/multi-tenancy";

const rollout = createDirectRolloutAdapter({
  controlPlaneTenantId: "control_plane",
  // Reads the control plane's rows (secrets decrypted).
  getControlPlaneAdapters: async () => controlPlaneAdapters,
  // The target tenant's own database (its D1).
  getAdapters: async (tenantId) => getTenantAdapters(tenantId),
});

// On tenant provision, and whenever control plane defaults change:
const result = await rollout.syncDefaults("acme");
// result.connections.upserted, result.resourceServers.upserted, …
```

::: tip Why this is the non-breaking option
The projection is new code on the **write path only**. `withRuntimeFallback`,
`getEnrichedClient`, and every request handler are untouched. Colocated tenants
keep resolving defaults from the shared database exactly as before.
:::

## Pushing over the wire: build + apply

`createDirectRolloutAdapter` assumes the rollout process can reach the tenant's
D1 directly (`getAdapters(tenantId)`). For a fully **push-based** topology — the
control plane never touches a tenant's database, the tenant Worker applies
defaults to its own D1 — the projection splits into two transport-agnostic
halves:

- **`buildControlPlaneDefaultsPayload(controlPlaneAdapters, controlPlaneTenantId, entities?)`**
  runs on the control plane and returns a plain `ControlPlaneDefaultsPayload`
  (the same defaults bundle, plus public signing keys — see below). Send it over
  any transport: a Cloudflare dispatch push, an HTTP POST, a queue message.
- **`applyControlPlaneDefaultsPayload(payload, targetAdapters, controlPlaneTenantId, options?)`**
  runs on the tenant and writes the payload into the tenant's own adapter,
  reusing the **exact same idempotent upsert/filter path** as
  `projectControlPlaneDefaults`. The payload is treated as a trust boundary:
  every entity is re-validated and signing keys are re-stripped of private
  material before anything is written.

```typescript
// On the control plane: build the payload from its adapters.
import { buildControlPlaneDefaultsPayload } from "@authhero/multi-tenancy";

const payload = await buildControlPlaneDefaultsPayload(
  controlPlaneAdapters,
  CONTROL_PLANE_TENANT_ID,
);
// → POST payload to the tenant Worker's /internal/sync-defaults

// On the tenant Worker: apply it to the tenant's own D1.
import { applyControlPlaneDefaultsPayload } from "@authhero/multi-tenancy";

const result = await applyControlPlaneDefaultsPayload(
  payload,
  tenantAdapters, // same key-ring adapter as step 2 below
  CONTROL_PLANE_TENANT_ID,
);
// result.signingKeys.upserted, result.connections.upserted, …
```

::: tip Pure push, seeded at provision
In a push topology a freshly provisioned tenant starts with an **empty** D1, so
the control plane sends one initial payload as part of provisioning (the tenant
is not ready until it lands). After that, the tenant Worker makes no
request-time call to the control plane at all — it stays up even if the control
plane is down. A scalable, durable fan-out for re-syncing every tenant (e.g. on
key rotation) is the natural next step, backed by Cloudflare Workflows.
:::

### Signing keys travel as public verify keys

The payload carries the control plane's `jwt_signing` keys so a tenant can
**verify** tokens the control plane signed (e.g. a forwarded admin token)
without a request-time JWKS fetch. This is security-sensitive, so the invariants
are owned centrally:

| Invariant                           | Enforced                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------ |
| Public only — never the private key | `pkcs7` stripped on build **and** re-stripped on apply                   |
| Stored as shared, not tenant-scoped | written with **no `tenant_id`**, so `listControlPlaneKeys` resolves them |
| Verify-only by construction         | with no private material the sign path physically can't use them         |
| Rotation-safe                       | **create-if-missing by `kid`**; old public keys are harmless to leave    |

The selection (`type:jwt_signing AND -_exists_:tenant_id`) is authhero's
`listControlPlaneKeys`, reused so the public-key query has a single source of
truth. Opt out with `buildControlPlaneDefaultsPayload(..., { signingKeys: false })`.

## Secrets: held at rest, not readable by the tenant

A shared Google connection means the tenant Worker needs the Google
`client_secret` to complete the token exchange. But a tenant operator may be
able to **pull a copy of their own D1** — and must not be able to read _our_
shared secret out of it.

The solution is envelope-style **keyed encryption**: control-plane-owned secrets
are encrypted under a **control-plane-only key**, identified by a key id baked
into the ciphertext.

```mermaid
flowchart TB
    subgraph Keys["Keys (Worker secret bindings, never in D1)"]
        TK["tenant key (default)"]
        CK["control-plane key (id: cp)"]
    end

    subgraph D1["acme D1 (at rest)"]
        ownSec["own secrets<br/>enc:v1:&lt;payload&gt;"]
        cpSec["inherited google secret<br/>enc:v1:cp:&lt;payload&gt;"]
    end

    TK --> ownSec
    CK --> cpSec

    Op["Tenant operator<br/>(pulls raw D1)"] -. "has tenant key, NOT cp key" .-> cpSec
    Op -. "reads own secrets" .-> ownSec
    Worker["Tenant Worker<br/>(our code, both bindings)"] --> ownSec
    Worker --> cpSec

    classDef blocked stroke-dasharray: 4 4;
```

- The tenant **Worker** holds both keys as bindings (we set them at WFP upload),
  so it decrypts the inherited secret to call Google.
- The tenant **operator** who exports the raw D1 sees the Google secret as
  opaque `enc:v1:cp:…` ciphertext — they hold the tenant key, never the `cp`
  key.

::: warning The boundary depends on us owning the tenant Worker
This holds because **we** upload the tenant Worker script and its bindings; the
tenant owns only data. If tenants could run arbitrary code in their Worker, the
`cp` key binding would leak and you would instead have to proxy the IdP token
exchange through the control plane. WFP's "platform uploads the script" model is
what makes envelope-in-place safe.
:::

This section describes the `cp` key. With
[a key per tenant](#a-key-per-tenant-instead-of-a-shared-one) inherited secrets
are under the tenant's key, and the operator must not have that key either.

### Wiring the key ring

The ciphertext format is backward compatible. Legacy values stay
`enc:v1:<payload>` (default key); keyed values add a key id:
`enc:v1:<keyId>:<payload>`.

```typescript
import { createEncryptedDataAdapterWithKeyRing } from "authhero";

const CONTROL_PLANE_TENANT_ID = "control_plane";

// On the tenant Worker: hold both keys, but tag control-plane-tenant rows
// with the "cp" key id so the operator can't read them.
const tenantAdapters = createEncryptedDataAdapterWithKeyRing(
  baseAdapters,
  {
    default: tenantKey, // env.ENCRYPTION_KEY
    keys: { cp: controlPlaneKey }, // env.CONTROL_PLANE_ENCRYPTION_KEY
  },
  {
    resolveEncryptKeyId: (tenantId) =>
      tenantId === CONTROL_PLANE_TENANT_ID ? "cp" : undefined,
  },
);
```

On **read**, the key is selected from the id embedded in each value, so a single
database transparently mixes tenant-key and control-plane-key ciphertext. On
**write**, `resolveEncryptKeyId(tenantId)` decides the key id — returning
`undefined` produces the legacy default-key form.

During projection the secret crosses **decrypted in the rollout process's
memory** (trusted — it runs on the control plane, which holds every key) and
lands **re-encrypted under `cp`** in the tenant's D1. A host that projects
in-process writes with the key ring of the adapter it passes for the tenant's
database. `recipientEncryption` below applies only to the dispatch functions.

### A key per tenant instead of a shared one

With `recipientEncryption` the control plane encrypts each push with the
**recipient tenant's own key**. A tenant Worker then only needs its own key, and
what one tenant receives is unreadable to the others.

::: warning Keep the tenant's key away from the tenant's operators
This key opens everything the Worker stores under it, **including the inherited
secrets**. Whoever has it and a copy of the tenant's database can read the shared
Google `client_secret`. Treat it like the `cp` key: the platform creates it and
sets it as a Worker secret, and never hands it to the tenant.

If operators must hold a key to their own rows, do not use this option for them:
`writeKeyId` puts the tenant's own rows and the inherited ones under one key.
:::

```typescript
import {
  createDispatchSyncConfig,
  createDispatchSyncDefaults,
} from "@authhero/cloudflare-adapter/wfp";

const recipientEncryption = {
  // Opens the secrets as the control plane stores them. Never sent.
  sourceKeyRing: { default: defaultKey, keys: { cp: controlPlaneKey } },
  getRecipientKey: async (tenantId: string) => {
    const { id, key } = await tenantKey(env.TENANT_KEYS_ROOT_SECRET, tenantId);
    return { id, key: await loadEncryptionKey(key) };
  },
};

// Set it on both: each of them sends secrets to tenant Workers.
const syncConfig = createDispatchSyncConfig({
  ...options,
  recipientEncryption,
});
const seed = createDispatchSyncDefaults({ ...options, recipientEncryption });

initMultiTenant({
  ...config,
  syncDefaults: syncConfig,
  // The same id as above, so the sync status computes the hash a sync stores.
  recipientKeyId: async (tenantId) =>
    (await tenantKey(env.TENANT_KEYS_ROOT_SECRET, tenantId)).id,
});
```

The tenant Worker gets its key from the provisioner's `secrets` resolver and
names it by the same id:

```typescript
export default createWfpTenantApp<Env>({
  createDataAdapter,
  encryptionKeys: (env) => ({
    keys: { [env.TENANT_KEY_ID]: env.TENANT_KEY },
    writeKeyId: env.TENANT_KEY_ID,
  }),
});
```

**Where the keys come from** is up to the host. We recommend deriving them from a
root secret that is used for nothing else, and that only the control plane holds:

```typescript
import { encodeBase64 } from "@authhero/adapter-interfaces";

const VERSION = "v1"; // a new version gives every tenant a new key and id

async function tenantKey(rootSecret: string, tenantId: string) {
  const root = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(rootSecret), // openssl rand -base64 32
    "HKDF",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: new TextEncoder().encode(
        JSON.stringify(["tenant-encryption-key", VERSION, tenantId]),
      ),
    },
    root,
    256,
  );
  return { id: `t-${VERSION}`, key: encodeBase64(new Uint8Array(bits)) };
}
```

Do not derive them from the control plane's `ENCRYPTION_KEY`. Replacing that key
would then change every tenant's key as well, and lock the tenants out of the
secrets they have stored.

**What to expect:**

- **Nothing is sent when something is missing.** If the tenant has no key, the
  key is one of the control plane's own, or a stored secret cannot be opened, the
  sync fails and sends nothing. There is no fallback to the shared key. Errors
  name the tenant and the row, never a value.
- **Secrets stored in the clear** on the control plane are encrypted before they
  are sent. This covers the fields listed under
  [encryption at rest](/security/encryption-at-rest#what-gets-encrypted). A
  resource server's `signing_secret` is left out of these pushes. AuthHero does
  not use it, and a value the Worker already has is kept.
- **The Worker checks each push.** It refuses one with a secret that is not
  encrypted under one of its `encryptionKeys`, and writes nothing. The push fails
  with `422` and the code `sync_config_key_ring` or `sync_defaults_key_ring`.
- **Unchanged config stays unchanged.** Each push is encrypted with fresh random
  nonces, so its ciphertext always differs. The hash is therefore taken over the
  values as the control plane stores them, and the Worker compares rows decrypted.
- **A new key id is a change.** The id is part of the hash, so a tenant whose key
  was rotated shows as drifted and the next sync writes its secrets under the new
  key. Reusing an id for another key hides the rotation.
- **Versions.** These pushes go to `/internal/sync-config/encrypted` and
  `/internal/sync-defaults/encrypted`. A Worker that is too old to have them
  answers `404` and nothing is written, so upgrade the Workers first. An upgraded
  Worker still accepts pushes from an older control plane: config with secrets it
  has the key for, and defaults.
- **A missing key id** (`recipientKeyId` throws or returns none) does not hold up
  other tenants. The tenant shows as drifted without an expected hash. A rollout
  puts it in the last wave, never in the canary, so its failed sync cannot pause the
  rollout. It does count towards that wave's `failure_threshold`: when too many
  fail, the rollout ends `failed`, after the other tenants had their turn. The
  drift reconcile counts such tenants as `failedLookups` and picks them up once the
  lookup returns an id, at the earliest `retryAfterMs` after a failed sync. Your
  function's error is not passed on, so log it there if you need it.
- **`WFP_INTERNAL_SYNC_SECRET` is a separate matter.** It controls who may push to
  a Worker, whatever key the secrets use. Protect it accordingly.

#### Moving existing Workers to their own key

Never put a new key in the place of one that stored rows still need: those rows
become unreadable at once. Go one step at a time, for all Workers, and keep the
old keys until the end.

1. **Read.** Upgrade the Worker and add the new key to `encryptionKeys.keys`,
   without `writeKeyId`. Keep `ENCRYPTION_KEY` and
   `CONTROL_PLANE_ENCRYPTION_KEY`.
2. **Write.** Set `writeKeyId`. Everything the Worker saves from now on uses the
   new key.
3. **Send.** Set `recipientEncryption` and `recipientKeyId` on the control plane,
   then sync each tenant and push the defaults again. The copies and inherited
   rows that these pushes contain are now under the new key.
4. **Encrypt the rest again.** AuthHero has no tool for this step yet. These are
   still under an old key:
   - what the tenant saved before step 2: clients, connections, actions and action
     versions, hook code, authenticator secrets, the email provider, tenant MFA
     settings and migration sources (`migration_sources`);
   - inherited rows that were since deleted on the control plane, or are no longer
     shared. A push does not remove a connection or an email provider, and does not
     write it again either. Encrypt these again or delete them;
   - synced copies that were not pruned, and an email provider that a sync once
     created but no parent locks.
5. **Scan.** Look for values that still use another key, in every tenant's
   database. Do not go on until there are none: one is enough to break every list
   that includes it, such as the connections on the login page. See
   [the two queries below](#finding-values-under-an-old-key), which must both return
   nothing.
6. **Check for keys derived from `ENCRYPTION_KEY`.** A host that uses
   [user data encryption](/architecture/user-data-encryption#key-encryption-keys-from-encryption-key)
   with `createTenantKeyEncryptionKeys` derives keys from it, and the scan does not
   find those. Pass the old value in `previous`, and keep it: it cannot be retired
   until the user keys are wrapped again, which is not built yet.
7. **Remove.** Remove `CONTROL_PLANE_ENCRYPTION_KEY`, and set `ENCRYPTION_KEY`,
   which is required, to a new key for this tenant. Like the tenant's other key, it
   stays with the platform.

Stopping after any step before the last is safe, because the Worker can read
both. To undo step 2 or 3, go back no further than step 1: a Worker without the
new key cannot read what was written with it. Keep the old key as long as a backup
may be restored.

##### Finding values under an old key

Each value names its key: `enc:v1:<id>:…`, or `enc:v1:…` without an id for
`ENCRYPTION_KEY`. These queries list the tables with values under any key but
`t-v1`. Replace that with the tenant's key id. There are two because D1 limits how
many `SELECT`s one query can combine. **Run both: only when neither returns a row
may the old key be removed.**

```sql
SELECT source, count(*) AS remaining
FROM (
  SELECT 'clients' AS source, client_secret AS value FROM clients
  UNION ALL SELECT 'connections', options FROM connections
  UNION ALL SELECT 'email_providers', credentials FROM email_providers
  UNION ALL SELECT 'authentication_methods', totp_secret FROM authentication_methods
  UNION ALL SELECT 'migration_sources', credentials FROM migration_sources
) AS secret_values
WHERE replace(value, 'enc:v1:t-v1:', '') LIKE '%enc:v1:%'
GROUP BY source;
```

```sql
SELECT source, count(*) AS remaining
FROM (
  SELECT 'actions' AS source, secrets AS value FROM actions
  UNION ALL SELECT 'action_versions', secrets FROM action_versions
  UNION ALL SELECT 'hook_code', secrets FROM hook_code
  UNION ALL SELECT 'tenants', mfa FROM tenants
) AS secret_values
WHERE replace(value, 'enc:v1:t-v1:', '') LIKE '%enc:v1:%'
GROUP BY source;
```

Add any column that your own code encrypts with the same key ring.

## Syncing a resolved parent chain

The defaults above are written under the control plane's id. For tenants with a
parent chain (`parent_tenant_id`, see tenant config inheritance) the payload can
also carry a **resolved block**: the tenant's ancestors merged (nearest layer
wins, hooks and actions add up, secrets are layered, `override` is respected)
and materialised under the **tenant's own id**. It never contains the tenant's
own rows.

```typescript
import {
  buildResolvedConfigBlock,
  applyResolvedConfigBlock,
} from "@authhero/multi-tenancy";

// On the control plane. Read through the layer that returns secrets as stored
// (ciphertext), so they are copied without being decrypted.
const block = await buildResolvedConfigBlock(
  rawControlPlaneAdapters,
  tenantId,
  {
    legacyControlPlane: "main", // implicit parent for tenants without parent_tenant_id
  },
);

// On the tenant. Dry run first, then apply.
const diff = await applyResolvedConfigBlock(block, tenantAdapters, tenantId, {
  dryRun: true,
});
const result = await applyResolvedConfigBlock(block, tenantAdapters, tenantId, {
  keyRing, // refuse before writing if a key id in the block cannot be decrypted
});
```

- **Covers** connections, resource servers, code hooks with their `hook_code`,
  actions, the email provider and branding (created when the tenant has none,
  replaced only when locked) and prompt settings (applied only when locked).
- **Ids:** synced rows get deterministic ids derived from the tenant, entity and
  stable key, so a re-sync updates its own rows and never touches rows the
  tenant owns. Hooks are pointed at the copied code.
- **Hash:** `block.hash` is stored on the tenant (`config_sync_hash`) after a
  fully successful apply. Applying a block with the same hash is a no-op
  (`status: "up-to-date"`); pass `force: true` to apply anyway.
- **Dry run:** `dryRun: true` returns added/changed/unchanged counts and the
  changed `entity:key` list, and writes nothing.
- **Deletes** are explicit entries (`deletes` on the build options) and are only
  executed with `deletes: true`.
- **Stale copies** (a synced row the chain no longer publishes) are found from the
  tenant's own `sy` rows, and removed only with `prune: true`. Removal is
  skipped when any upsert failed, and refused for a block with no ancestors.
  Without `prune` a hook the parent stopped sharing keeps running from its copy.
  A tenant's own hook or token exchange profile that names a removed copy is
  kept, but has nothing to run: the hook counts as failed (`fail_closed` hooks
  refuse) and the exchange is refused.
- **Secrets** are copied as stored, unless the transport
  [encrypts them for the tenant](#a-key-per-tenant-instead-of-a-shared-one). Pass the tenant's `keyRing`: if it cannot
  decrypt a key id the block carries, the apply fails before writing and names
  the key ids (never the values). Action and hook code secrets are encrypted at
  rest like connection secrets (see [encryption at rest](/security/encryption-at-rest)).
- **Platform rows** (`scope: "platform"`) are included, because they have to run,
  and listed in `block.hidden` so the management API can redact them.
- **Actions of shared hooks** come along with the hook, also when the action is
  not shared itself. `block.hookActionIds` names them. They are stored as
  platform rows, under an id made from the original's id.
- **Singletons** have no id to mark a copy by. A row the tenant already has is
  replaced only when the parent's row has `override: none` or `enforce`;
  otherwise it stays.
- **Collisions:** a tenant row with the same key (connection strategy and name,
  resource server identifier, action name) wins. No copy is added next to it and
  the change list shows `skip entity:key (the tenant has its own)`. An action
  that a shared hook runs is still copied, hidden, next to the tenant's own.
- **Clients:** a connection's `enabled_clients` is not copied. A new synced
  connection is added to the tenant's clients that list their connections
  explicitly, once, when it is created.

`applyControlPlaneDefaultsPayload` applies a payload's `resolved` block when you
pass `options.resolved = { tenantId, ... }`; without it the block is ignored.

### Platform-scoped rows

A row published with `scope: "platform"` is copied into the child so it can run, but it is **run only**:

- It is hidden from the child's management API: missing from lists, `404` on get, update and delete, and nothing can be bound to or reference it. Its code and secrets are never returned, to tenant admins or through the MCP endpoint. This covers actions (with their versions and executions), hooks, hook code, connections, resource servers and, for a tenant that receives config, the email provider. It is also left out of tenant exports.
- It still runs: login, pre-registration and other hooks load it directly, and hooks that run inside a management request read an unfiltered view.
- Control-plane credentials (operators) still see it, and the tenant that publishes it still sees its own copy.
- A copy is recognised by its id (the `sy` marker), so the filter needs no extra column.
- Hooks that a tenant inherits on read follow the same rule: a `platform` hook runs, but the tenant's management API does not list it.
- An execution record holds every action of a trigger. The results of hidden actions are left out of it, and a record with nothing else in it is not found. This is decided when the action runs and stored with the result, so it stays hidden after the hook is removed or its action is shared. Control plane credentials see every result.
- Hiding is applied after the query, so page totals and cursors in list responses can include hidden rows.

**Limit:** the code and the (encrypted) secrets are still stored in the tenant's database and are available to the tenant's worker. Hiding them protects against the tenant's management API only, not against someone with access to the worker environment or the database. Action code is not encrypted at rest. If a piece of logic must never reach a tenant, run it on the control plane instead.

### Cutting a tenant over to synced config

The short version: dry run, sync with inheritance still on, check the
[shadow comparison](./runtime-fallback.md#shadow-mode-for-config-inheritance),
set the tenant's `config_sync` to `synced` with a control-plane token, and keep
a rollback window. The full procedure, with the checklist, what is not synced,
verification and the limits of rollback, is in
[Migrating a tenant to synced config](./config-sync-migration.md).

## Complete setup example

Three pieces wire together: the **control plane Worker** (the rollout source and
home of colocated tenants), the **tenant Worker** (reads only its own D1), and
the **rollout** that connects them. The snippets below use environment names for
illustration — adapt them to your bindings.

::: tip Scaffold it with `create-authhero`
You don't have to write this from scratch. `create-authhero` ships matching
templates:

```bash
npm create authhero@latest -- --template cloudflare-control-plane   # rollout source + management
npm create authhero@latest -- --template cloudflare-wfp-tenant      # per-tenant worker (own D1)
npm create authhero@latest -- --template cloudflare-wfp-dispatcher  # front door
```

The control-plane template exposes `POST /internal/tenants/:id/sync-defaults`
(backed by `createDirectRolloutAdapter`); the tenant template ships the
`key ring → withRuntimeFallback` layering below. The snippets here explain what
those templates generate.
:::

### 1. Control plane Worker

The control plane owns every key and serves colocated tenants from the shared
database. Its adapters are the _source_ for projection.

```typescript
import createAdapters from "@authhero/kysely-adapter";
import {
  createEncryptedDataAdapter,
  loadEncryptionKey,
  type DataAdapters,
} from "authhero";
import { initMultiTenant } from "@authhero/multi-tenancy";

const CONTROL_PLANE_TENANT_ID = "control_plane";

// Both keys live as Worker secret bindings — never in any database.
const tenantKey = await loadEncryptionKey(env.ENCRYPTION_KEY);
const controlPlaneKey = await loadEncryptionKey(
  env.CONTROL_PLANE_ENCRYPTION_KEY,
);

// The control plane reads/writes its own rows; a single key is enough here.
const controlPlaneAdapters: DataAdapters = createEncryptedDataAdapter(
  createAdapters(controlPlaneDb), // PlanetScale / kysely
  controlPlaneKey,
);

const { app } = initMultiTenant({
  dataAdapter: controlPlaneAdapters,
  controlPlane: { tenantId: CONTROL_PLANE_TENANT_ID, clientId: "default" },
});

export default app;
```

### 2. Tenant Worker (WFP)

Each tenant Worker builds its adapter over **its own D1**, layering:
**base → keyed encryption → runtime fallback**. It never reaches the control
plane at request time.

```typescript
import createAdapters from "@authhero/kysely-adapter";
import {
  createEncryptedDataAdapterWithKeyRing,
  loadEncryptionKey,
} from "authhero";
import { withRuntimeFallback } from "@authhero/multi-tenancy";

const CONTROL_PLANE_TENANT_ID = "control_plane";

const tenantKey = await loadEncryptionKey(env.ENCRYPTION_KEY);
const controlPlaneKey = await loadEncryptionKey(
  env.CONTROL_PLANE_ENCRYPTION_KEY,
);

// Encrypt this tenant's own rows under the tenant key, but control-plane-tenant
// rows under the "cp" key id (so the operator can hold but not read them).
const encrypted = createEncryptedDataAdapterWithKeyRing(
  createAdapters(env.TENANT_D1),
  { default: tenantKey, keys: { cp: controlPlaneKey } },
  {
    resolveEncryptKeyId: (tenantId) =>
      tenantId === CONTROL_PLANE_TENANT_ID ? "cp" : undefined,
  },
);

// Runtime fallback resolves the projected control-plane rows from the SAME D1 —
// identical to a colocated tenant, no WFP-specific read code.
const dataAdapter = withRuntimeFallback(encrypted, {
  controlPlaneTenantId: CONTROL_PLANE_TENANT_ID,
});

// ...pass dataAdapter to authhero's init() as usual.
```

### 3. The rollout (runs on the control plane)

Build a rollout adapter once, then call `syncDefaults` when a tenant is
provisioned and whenever the control plane's defaults change.

```typescript
import { createDirectRolloutAdapter } from "@authhero/multi-tenancy";

const rollout = createDirectRolloutAdapter({
  controlPlaneTenantId: CONTROL_PLANE_TENANT_ID,
  // Source: the control plane's adapters (secrets decrypted on read).
  getControlPlaneAdapters: async () => controlPlaneAdapters,
  // Target: the tenant's own D1, wrapped with the SAME key ring as the tenant
  // Worker so projected secrets are re-encrypted under "cp" at rest.
  getAdapters: async (tenantId) => buildTenantAdapters(tenantId),
});

// On provision (after the D1 + Worker exist):
await rollout.syncDefaults(newTenantId);

// On a defaults change (e.g. rotating the shared Google secret):
await rollout.syncDefaultsToTenants(await getWfpTenantIds());
```

::: tip Provisioning hook
In practice you call `syncDefaults` from the same control-plane flow that
creates the tenant's D1 and uploads its Worker — i.e. the tenant `afterCreate`
hook, after [database isolation](./database-isolation) has provisioned the
target database. `getAdapters` there is the same per-tenant factory the rollout
uses above.
:::

The `buildTenantAdapters(tenantId)` factory is exactly the keyed-encryption
adapter from step 2 (the rollout writes the projected rows; the tenant Worker
reads them) — define it once and share it.

## End-to-end: provisioning a WFP tenant

```mermaid
sequenceDiagram
    participant CP as Control plane
    participant CF as Cloudflare API
    participant NS as Dispatch namespace
    participant D as Tenant D1
    participant R as Rollout

    CP->>D: create D1 + run schema migrations
    CP->>CF: upload tenant Worker (bindings: keys, CONTROL_PLANE id)
    CF->>NS: tenant-acme-auth ready
    CP->>R: syncDefaults("acme")
    R->>D: upsert CP connections / resource servers / hooks …<br/>(secrets re-encrypted under "cp")
    Note over D: acme D1 now contains acme + control_plane rows
    CP->>CP: flip deployment_type = wfp
    Note over CP: proxy now routes acme.* → tenant Worker
```

## Migration safety

Every piece is additive and reversible — except one. The only one-way door is
**issuer hostnames**: existing tokens, discovery documents and cached JWKS
reference today's issuer, so do not change `ISSUER` for existing tenants; give
new issuer hosts only to new or deliberately migrated tenants.

| Change                          | Breaking?        | Note                                                            |
| ------------------------------- | ---------------- | --------------------------------------------------------------- |
| Project defaults into tenant D1 | No               | New code on the WFP/provision path; colocated tenants untouched |
| Runtime fallback (read path)    | No               | Not modified — the whole point of the push model                |
| Keyed encryption                | No               | `enc:v1:<payload>` still decrypts; key id is additive           |
| `controlplane.*` host           | No, if additive  | Add as an accepted host; keep the existing/apex path working    |
| Issuer / JWT `iss` host         | **Irreversible** | Pin names before any token carries them                         |

Suggested order, each step independently shippable:

1. Project defaults at **provision time** into new WFP tenants' D1 (the empty
   pilot D1 is the natural first test).
2. Add **on-change rollout** from the control plane (inline now).
3. Add the **control-plane host** as an additional accepted host.
4. Per tenant, flip `deployment_type` to WFP and decide its issuer host.
5. Later, swap the inline rollout for a **Cloudflare Workflows** implementation
   of `ControlPlaneRolloutAdapter` — same interface, durable fan-out.

## API reference

### `@authhero/multi-tenancy`

- **`createDirectRolloutAdapter(config)`** → `ControlPlaneRolloutAdapter`
  — inline rollout. `syncDefaults(tenantId)` / `syncDefaultsToTenants(ids)`.
- **`projectControlPlaneDefaults(config, targetTenantId)`** → `DefaultsProjectionResult`
  — the projection itself, if you want to call it directly.
- **`DefaultsProjectionConfig`** — `controlPlaneTenantId`,
  `getControlPlaneAdapters`, `getAdapters`, optional `entities` (per-entity
  toggles) and `continueOnError` (collect errors instead of throwing).
- **`buildControlPlaneDefaultsPayload(controlPlaneAdapters, controlPlaneTenantId, entities?)`**
  → `ControlPlaneDefaultsPayload` — read the defaults bundle + public signing
  keys into a transport-agnostic wire payload. `entities.signingKeys` toggles
  key projection (default `true`).
- **`applyControlPlaneDefaultsPayload(payload, targetAdapters, controlPlaneTenantId, options?)`**
  → `ControlPlaneDefaultsApplyResult` — apply a payload to a tenant adapter
  (reuses the projection's upsert path; re-validates the payload and re-strips
  private key material). `options`: `continueOnError`, `entities`.
- **`ControlPlaneDefaultsPayload`** — the wire shape: `connections`,
  `resourceServers`, `hooks`, `emailProvider`, `branding`, `promptSettings`,
  `signingKeys` (public, no `tenant_id`).

### `@authhero/cloudflare-adapter`

The Cloudflare transport for a **pure-push** topology. `createWfpForwardMiddleware`
is on the main entry; the sync helpers are on the `@authhero/cloudflare-adapter/wfp`
subpath, whose `authhero` + `@authhero/multi-tenancy` peers are **optional** —
install them only if you import `/wfp`.

- **`createWfpForwardMiddleware({ tenants, controlPlaneTenantId, dispatcherBinding?, scriptNameTemplate?, resolveTenantId?, localPaths?, includeDefaultLocalPaths? })`**
  → Hono `MiddlewareHandler` — forwards a resolved tenant's request to its WFP
  worker over the dispatch namespace. Control-plane / shared / unknown tenants,
  and `wfp` tenants not yet `provisioning_state === "ready"`, fall through to the
  local app. Control-plane routes that authhero itself mounts
  (`/tenant-members`, `/operations`, `/tenants/:id/operations`, `/rollouts`) are
  never dispatched when `tenantDispatch` is set, so they need no entry here.
  Only the start of the path counts (`/organizations/name/operations` is still
  dispatched), and a path a `managementApiExtensions` entry takes over is
  dispatched as before.
  Pass it as `init`'s `tenantDispatch`
  config so it is mounted inside
  authhero's management API **after** the CORS middleware — then the central CORS
  middleware applies the `Access-Control-Allow-*` headers to the dispatched
  response and no manual CORS handling is needed in the host app. (Mounting it
  outside the authhero app, ahead of CORS, is the legacy wiring and requires the
  host to re-apply CORS itself.)

  Only in that legacy wiring does the middleware see non-management paths. There,
  requests matching `DEFAULT_LOCAL_PATHS` (`["/u/widget/"]`, exported) or the
  extra `localPaths` you pass are never dispatched: they are shared static
  assets (the universal-login widget bundle) that only the control plane can
  serve, so a per-tenant dispatch worker would 404 them. `localPaths` are added
  to the defaults; pass `includeDefaultLocalPaths: false` to carve out only your
  own. Mounted as `tenantDispatch`, inside the `/api/v2` management app,
  `/u/widget/*` never reaches the middleware, so neither the default nor this
  option has any effect.

- **`createDispatchSyncDefaults({ dispatcher, internalSecret, controlPlaneTenantId, controlPlaneAdapters, scriptNameTemplate?, entities?, timeoutMs? })`**
  → `(tenantId) => Promise<void>` — builds the payload and **pushes** it to the
  tenant worker's `/internal/sync-defaults`. Use as the provision-time seed and
  for on-change / rotation re-syncs.
- **`createWfpTenantApp({ createDataAdapter, configure? })`** → `{ fetch }` — the
  tenant-worker scaffold: key-ring encryption over the tenant's own D1, runtime
  fallback, the `/internal/sync-defaults` receiver, and the control-plane issuer
  gate. `createDataAdapter(env)` injects the ORM adapter (e.g.
  `createAdapters(drizzle(env.AUTH_DB))`) so the package carries no ORM dep. Pure
  push — no request-time call to the control plane.

### `authhero`

- **`createEncryptedDataAdapterWithKeyRing(data, ring, options?)`** — encrypts
  each tenant's secrets under a key selected from a `KeyRing`;
  `options.resolveEncryptKeyId(tenantId)` chooses the key id per row.
- **`KeyRing`** — `{ default: CryptoKey; keys?: Record<string, CryptoKey> }`.
- **`encryptFieldWithRing` / `decryptFieldWithRing` / `parseKeyId`** — the
  lower-level keyed primitives.
- **`listControlPlaneKeys(keys, type?)`** — the control-plane public-key
  selection (`-_exists_:tenant_id`) reused by the payload builder.

## See also

- [Control Plane Architecture](./control-plane) — the general control-plane model (entity sync, organizations, proxy/host publishing) this WFP defaults-push is a variant of
- [Multi-Tenancy architecture](../../architecture/multi-tenancy) — the map tying the control plane, proxy, custom domains, and WFP together
- [Runtime Fallback](./runtime-fallback) — the read-path merge this builds on
- [Database Isolation](./database-isolation) — per-tenant adapters
- [Cloudflare Workers for Platforms](../../deployment/cloudflare-wfp) — the deploy topology
- [Encryption at Rest](../../security/encryption-at-rest) — the single-key baseline
