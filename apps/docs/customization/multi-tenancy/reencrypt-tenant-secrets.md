---
title: Re-encrypting a Tenant's Secrets
description: Move the stored secrets of a tenant with its own database to a new key, and check whether the old key can be removed.
---

# Re-encrypting a Tenant's Secrets

A tenant Worker that [moved to a key of its own](./control-plane-defaults.md#moving-existing-workers-to-their-own-key) writes with the new key, but the rows it stored before are still under an old one: `ENCRYPTION_KEY` or `CONTROL_PLANE_ENCRYPTION_KEY`. This tool encrypts those rows again, and checks whether the old keys are still needed.

It works on one tenant's own D1 (or SQLite) database. It refuses a control plane's database, and one with rows of other tenants. A MySQL database that tenants share is not supported. It has no HTTP endpoint: you call it from a script, or from code in the Worker.

## Before you start

1. The Worker can **read** with the old keys and the new one, and that version is fully rolled out.
2. It **writes** with the new key (`writeKeyId`), also fully rolled out.
3. The control plane **sends** with the new key (`recipientEncryption` and `recipientKeyId`), and the tenant was synced since. A tenant without a key id is not synced: its sync status shows drift and no expected hash.
4. You have **seen the Worker write with it**: save a client secret through the Worker, in the tenant's admin or Management API, and check how it is stored. This has to return `1`:

   ```sql
   SELECT instr(client_secret, 'enc:v1:t-v1:') = 1 FROM clients
   WHERE tenant_id = 'acme' AND client_id = '…';
   ```

   A sync doesn't show this. The control plane encrypts what it sends, so a synced row under the new key only proves that the Worker can **read** it.

The tool compares the key you give it with what is stored under its id. It refuses to write when that key opens nothing in the database, or when there is **any** value under its id that it doesn't open. The second means that two keys were used under one id. Find out which one the Worker has, and enter the secrets under the other one again. Always give a new key a new id.

You need all the keys that the Worker has. A secret of a Worker can't be read back, so take them from where you keep them. If nobody has the old key any more, only [the Worker itself](#from-inside-the-worker) can do this.

## Run it from a script

The script reaches the database over the D1 HTTP API. The keys stay in the script: only stored values are sent.

```typescript
import {
  createD1HttpSecretsDatabase,
  runTenantSecretsCommand,
} from "@authhero/cloudflare-adapter/wfp";

// Set by your secrets manager for this one command, not in a file.
const read = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

process.exitCode = await runTenantSecretsCommand({
  tenantId: read("TENANT_ID"),
  database: createD1HttpSecretsDatabase({
    accountId: read("CLOUDFLARE_ACCOUNT_ID"),
    databaseId: read("TENANT_DATABASE_ID"),
    apiToken: read("CLOUDFLARE_API_TOKEN"),
  }),
  // The values the tenant's Worker has.
  env: {
    ENCRYPTION_KEY: read("ENCRYPTION_KEY"),
    CONTROL_PLANE_ENCRYPTION_KEY: process.env.CONTROL_PLANE_ENCRYPTION_KEY,
    CONTROL_PLANE_TENANT_ID: read("CONTROL_PLANE_TENANT_ID"),
  },
  encryptionKeys: {
    keys: { [read("TENANT_KEY_ID")]: read("TENANT_KEY") },
    writeKeyId: read("TENANT_KEY_ID"),
  },
  args: process.argv.slice(2),
});
```

```sh
npx tsx reencrypt.ts            # dry run: reads, encrypts and checks, writes nothing
npx tsx reencrypt.ts --write    # writes
npx tsx reencrypt.ts --scan     # can the old keys be removed?
```

It prints counts per table and key id, and the ids of rows it left out. It never prints a secret, a stored value or a key. `(untagged)` is `ENCRYPTION_KEY`, and `cp` is `CONTROL_PLANE_ENCRYPTION_KEY`.

| Exit code | Dry run and `--write`            | `--scan`                      |
| --------- | -------------------------------- | ----------------------------- |
| `0`       | Everything was handled           | Nothing stored needs them     |
| `2`       | Rows were left out, see below    | No, the reasons are listed    |
| `1`       | It stopped. Fix it and run again | It stopped, so treat it as no |

Secrets in plaintext are counted and left alone. Add `--encrypt-plaintext` to encrypt them too.

### Rows that are left out

| Reported as      | Meaning                                                                          | What to do                                                                                                                                                      |
| ---------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `changed`        | The row was saved or deleted during the run. The other write was kept.           | Run it again.                                                                                                                                                   |
| `unreadable`     | An unknown key id, a key that doesn't open the value, or broken JSON.            | Find the key it needs, or enter the secret again. The Worker can't open such a value either. It reads most columns with broken JSON as empty, without an error. |
| `unexpected`     | An encrypted value where AuthHero doesn't expect one, or one inside another.     | Look at the row by hand.                                                                                                                                        |
| `not_rewritable` | Writing it again would change more than the secret, such as a very large number. | Save the row in the admin.                                                                                                                                      |

## What makes it safe on a live Worker

- **Each row is one update that compares the stored value.** If anybody saved the row in the meantime, the update does nothing.
- **It can be stopped and repeated.** Rows that are done are skipped.
- **Every new value is decrypted again** and compared with the old one before it is written.
- **Only the secret column changes.** `updated_at` stays, and no hook, log or outbox event is created, because the secret itself is the same. The hash of the synced config is not affected.
- **The columns come from the encrypting code.** A test in AuthHero fails when a new encrypted column isn't covered. Use the version of AuthHero that the Worker runs.

An empty column counts as one without secrets, as it does for the Worker.

Undo is not needed: the Worker reads both keys until you remove one.

## Scan

Wait some minutes after the last `--write`, so requests that were still running are done. Then run `--scan`.

::: warning A yes is about what is stored now, not about what the Worker does
The scan can't see which key the Worker writes with. If that is still an old one, the next secret it saves needs that key again. Right before you remove an old key:

1. save a client secret through the Worker once more, and check that it is stored under the new key, as [above](#before-you-start);
2. run `--scan` again.
   :::

It says yes only if all of this is true:

- every encrypted secret is under the new key, and the key opens it;
- no other column in any table holds an encrypted value, also in tables of your own. AuthHero's own `enc:v1:` values are recognized; if your code encrypts in another format, check those columns yourself;
- every table could be read;
- there are no [user keys](/architecture/user-data-encryption). See below.

**Migrations.** Don't run migrations during a scan. It gives a no when it notices that a table changed while it ran. Run it again afterwards.

**Large databases.** The scan reads every row of every table, including logs, sessions and users. It never skips a table: one that can't be read gives a no. It reads 2,000 rows at a time, so D1's limit of 30 seconds per query applies to a page and not to a table. The columns with secrets are the exception. At the end, each of them is read in one query, so that no row can change behind it. The reads are billed and add load, so run the scan at a quiet time, and use the script for a large database: a Worker can run out of calls to D1 in one request.

Text that happens to contain `enc:v1:`, such as in a name, also gives a no. Look at the column it names.

## What can still need the old key

| Where                              | After a complete run                                                                                                                                                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inherited rows                     | Handled like the tenant's own, also those that the control plane no longer sends.                                                                                                                                                                    |
| Old action versions, disabled rows | Handled. The tables are read directly, so nothing is hidden. Deleted rows are really gone from them.                                                                                                                                                 |
| Outbox events and logs             | AuthHero builds them above the encryption and redacts secret fields, so they hold no encrypted values. The scan checks this.                                                                                                                         |
| Caches                             | AuthHero caches opened values, which need no key and expire by themselves. If your `createDataAdapter` caches rows below the encryption, clear that cache or wait until it expires.                                                                  |
| **User keys** (`user_keys`)        | **Need the old `ENCRYPTION_KEY`** if you use `createTenantKeyEncryptionKeys`. The scan says no while there are any. Replacing `ENCRYPTION_KEY` makes them unreadable, unless the old value is passed in `previous`. They can't be wrapped again yet. |
| **Backups and D1 Time Travel**     | **Need the old keys** when they are from before the run. The scan can't see them. Keep the old keys somewhere safe for as long as you may restore one, and run the tool again after a restore.                                                       |

Then [remove the old keys](./control-plane-defaults.md#moving-existing-workers-to-their-own-key) from the Worker.

## From inside the Worker

`reencryptStoredSecrets` and `scanStoredSecrets` from `authhero` are the functions behind the command. In the Worker, `tenantSecretsOptions` builds their options from the values it has:

```typescript
import { reencryptStoredSecrets } from "authhero";
import {
  createD1SecretsDatabase,
  tenantSecretsOptions,
} from "@authhero/cloudflare-adapter/wfp";

const options = await tenantSecretsOptions({
  tenantId: env.TENANT_ID,
  database: createD1SecretsDatabase(env.AUTH_DB),
  env,
  encryptionKeys,
});
const result = await reencryptStoredSecrets({
  ...options,
  write: true,
  maxCalls: 500, // calls to D1 in this request
  resumeFrom, // `result.next` of the request before
});
```

A result with `next` isn't finished: pass it on unchanged in the next call, with the same options and keys. A run refuses a `next` from another run, such as that of a dry run when it writes. Only `batchSize` and `maxCalls` may differ. `ok` is `false` until the last part, and there it covers the whole run: it is only `true` if no part left out a row. `columns` and `problems` are about their own part, so keep those of each part. The first parts can come back without `columns`: they check the new key and write nothing.

How this code is started is up to you. If you add a route for it, keep it off by default, authenticate it strictly, and remove it afterwards.
