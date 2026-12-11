---
title: Database Migration Guide
description: Migrate between databases using AuthHero's passthrough adapter. Run dual databases, sync writes, verify data integrity, and switch with zero downtime.
---

# Database Migration Guide

This guide demonstrates how to migrate from one database to another using AuthHero's passthrough adapter system. You'll run both databases in parallel, sync all writes to both systems, verify data integrity, and then switch over with zero downtime.

::: tip Upgrading AuthHero?
To move an existing installation to a new version, run the adapter's migrations (see [Database Integration](/database/integration#migrations)) and then [sync the Management API](#after-an-upgrade-sync-the-management-api).
:::

## Overview

AuthHero's database-agnostic design allows you to:

- **Run multiple databases simultaneously** during migration
- **Sync all writes** to both old and new databases
- **Read from the old database** while building up the new one
- **Verify data integrity** before switching
- **Switch databases** without downtime by changing configuration

## After an Upgrade: Sync the Management API

Migrations bring the schema up to date, not the data. A new version of AuthHero can add Management API scopes (the groups endpoints brought `read:groups` and others), and an installation that already exists has to get them in two places: on the Management API resource server (`urn:authhero:management`), or tokens leave them out, and on the admin role, or nobody holds them. Until then the new endpoints answer `403` and the admin UI shows `Insufficient scope, expected any of: read:groups`.

`syncManagementApi` does both. Call it right after the migrations, on every deploy; when there is nothing new it writes nothing.

**Kysely:**

```typescript
import createAdapters, { migrateToLatest } from "@authhero/kysely-adapter";
import { formatSyncManagementApiResult, syncManagementApi } from "authhero";

await migrateToLatest(db);

const result = await syncManagementApi(createAdapters(db), {
  tenantId: "control_plane",
});
console.log(formatSyncManagementApiResult(result));
```

**Drizzle:**

```typescript
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import createAdapters from "@authhero/drizzle";
import * as schema from "@authhero/drizzle/schema/sqlite";
import { formatSyncManagementApiResult, syncManagementApi } from "authhero";

const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: "node_modules/@authhero/drizzle/drizzle" });

const result = await syncManagementApi(createAdapters(db), {
  tenantId: "control_plane",
});
console.log(formatSyncManagementApiResult(result));
```

Pass the adapters of the database itself, not ones wrapped with the [runtime fallback](/customization/multi-tenancy/runtime-fallback). In a scaffolded project the `local` template's `npm run migrate` includes the sync. The Cloudflare templates apply migrations with Wrangler, which cannot run code, so there it is a command of its own: `npm run sync:local` or `npm run sync:remote` after the migrations.

Upgrading the packages does not change files in a project you scaffolded earlier, so there you add the sync yourself. For `local`, call it in `src/migrate.ts` as above. For Cloudflare, import `syncManagementApi` from `authhero` in `src/seed.ts` and add this before the call to `seed()`, with the same tenant id as that call (`main` in a single-tenant project):

```typescript
if (url.pathname === "/sync") {
  const result = await syncManagementApi(adapters, { tenantId: "main" });
  return Response.json({ success: true, result });
}
```

Then start that worker and call the route:

```bash
npx wrangler dev src/seed.ts   # remote: add --remote --config wrangler.local.toml
curl http://localhost:8787/sync
```

Use `curl`, not a browser. Every other path runs the seed, also the `/favicon.ico` a browser asks for, and the seed creates its admin user if there is none with that name.

Run it when nobody is editing the scopes of the Management API. They are stored as one list, so an edit made at the very moment the sync adds scopes can be lost. The sync only writes when scopes are missing, usually once per upgrade, and running it again is safe.

::: warning Log in again
A token keeps the permissions it was issued with. Log out of the admin UI and in again to get the new ones. A server that runs with a cache can keep issuing tokens without the new scopes for up to 15 minutes after the sync. Machine-to-machine clients are not changed: add the scopes you want to their client grants yourself.
:::

### Options

| Option          | Default          | Description                                                                                              |
| --------------- | ---------------- | -------------------------------------------------------------------------------------------------------- |
| `tenantId`      | required         | The tenant to sync: the control plane, or the only tenant of a single-tenant installation                |
| `adminRoleName` | `"Tenant Admin"` | The role to top up. It is never created here                                                             |
| `grantScopes`   | `[]`             | Scopes to grant although the sync would not: ones it reported as `withheld` or `notGranted`. For one run |
| `dryRun`        | `false`          | Return what would change without writing                                                                 |

### What it does and what it leaves to you

Nothing is ever removed or rewritten: custom scopes, edited descriptions and extra permissions stay as they are. The result says what happened:

| Field                      | Meaning                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| `upToDate`                 | There was nothing to add or to grant                                                                |
| `resourceServer.found`     | `false`: the tenant has no Management API, so nothing was done. [`seed()`](/first-login) creates it |
| `resourceServer.added`     | Scopes added to the resource server                                                                 |
| `adminRole.found`          | `false`: there is no role with that name. `notGranted` and `withheld` list what it did not get      |
| `adminRole.granted`        | Scopes granted to the role                                                                          |
| `adminRole.withheld`       | Sensitive scopes the role lacks. Not granted, see below                                             |
| `adminRole.notGranted`     | Scopes the role lacks although the resource server already had them. Not granted, see below         |
| `adminRole.activated`      | Scopes the role already held, which only take effect now that the resource server defines them      |
| `resourceServer.inherited` | The tenant has a synced copy that reads its scopes from the control plane. Nothing to do            |

**Sensitive scopes are withheld.** Many people may hold the admin role, so scopes that reach other tenants or organizations, export credentials or overwrite a whole tenant are reported instead of granted: `access:all_organizations`, `admin:organizations`, `delete:tenants`, `create:tenant_operations`, `read:rollouts`, `create:rollouts`, `update:rollouts`, `read:tenant_data_credentials` and `create:tenant_data`. The list is exported as `SENSITIVE_MANAGEMENT_SCOPES`. A role that already has one keeps it.

**A permission you removed does not come back.** The role only gets scopes that are new to the resource server. If the resource server already had a scope and the role does not, you may have removed it on purpose, so it is reported as `notGranted`.

That has a side effect when the new scopes reached the resource server without the role getting them: somebody added them by hand before the first sync, or the sync ran without finding the role. They look the same as removed ones. Grant them to the role in the admin UI, or once with `grantScopes`:

```typescript
await syncManagementApi(adapters, {
  tenantId: "control_plane",
  grantScopes: ["read:groups", "create:groups"],
});
```

Don't leave `grantScopes` in a deploy script: it would grant those scopes again after somebody removes them.

### Several tenants

Management tokens for a tenant are normally issued by the control plane, so syncing the control plane is enough for the admin UI. Run the sync for the other tenants only if you also use their own Management API, for example with their _API Explorer Application_:

- **Tenants in the same database** that were created through `initMultiTenant` have their own copy of the Management API, with the scopes of the version that created them. It does not follow the control plane. Call `syncManagementApi` with each tenant's id; a copy that inherits its scopes is recognised and skipped.
- **Tenants with their own database** (Workers for Platforms) that were set up with `seed()` have their own copy too. Call it with that database's adapters after you apply its migrations.

`seed()` runs the same sync when it finds an existing Management API. Don't re-run the seed just for that, though: it also creates its admin user if there is none with the given name.

## Migration Strategy

The migration process follows these phases:

1. **Setup**: Configure both old and new adapters
2. **Dual-Write**: Write to both databases, read from old
3. **Backfill**: Copy existing data to new database
4. **Verification**: Compare data between databases
5. **Switchover**: Make new database primary
6. **Cleanup**: Remove old database once stable

## Example: MySQL (Kysely) to SQLite (Drizzle) Migration

This example shows migrating from MySQL on PlanetScale (with the Kysely adapter) to SQLite (with the Drizzle adapter). The same steps apply to any pair of adapters.

### Phase 1: Setup Both Adapters

First, install both adapters:

```bash
pnpm add @authhero/kysely-adapter kysely kysely-planetscale @authhero/drizzle drizzle-orm better-sqlite3
```

Create connections to both databases:

```typescript
// src/database.ts
import { Kysely } from "kysely";
import { PlanetScaleDialect } from "kysely-planetscale";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import createKyselyAdapters, {
  type Database as KyselyDatabase,
} from "@authhero/kysely-adapter";
import createDrizzleAdapters from "@authhero/drizzle";
import * as schema from "@authhero/drizzle/schema/sqlite";

// Old database: MySQL on PlanetScale with Kysely
const mysqlDb = new Kysely<KyselyDatabase>({
  dialect: new PlanetScaleDialect({ url: process.env.DATABASE_URL }),
});

// New database: SQLite with Drizzle (apply the shipped migrations first —
// see the Drizzle adapter page)
const sqliteDb = drizzle(new Database("db.sqlite"), { schema });

// Create adapters
export const mysqlAdapter = createKyselyAdapters(mysqlDb);
export const sqliteAdapter = createDrizzleAdapters(sqliteDb);
```

On Cloudflare Workers the new side is D1 instead: `drizzle(env.AUTH_DB, { schema })` with `drizzle` from `drizzle-orm/d1`. `kysely-planetscale` talks to PlanetScale over HTTP, so the old side works in a Worker unchanged.

### Phase 2: Configure Dual-Write

Use the passthrough adapter to write to both databases:

```typescript
// src/adapters.ts
import { createPassthroughAdapter } from "@authhero/adapter-interfaces";
import { mysqlAdapter, sqliteAdapter } from "./database";

// Track sync errors for monitoring
const syncErrors = new Map<string, number>();

function handleSyncError(entity: string) {
  return (error: Error, method: string, args: unknown[]) => {
    const key = `${entity}.${method}`;
    syncErrors.set(key, (syncErrors.get(key) || 0) + 1);

    console.error(`SQLite sync failed for ${key}:`, {
      error: error.message,
      args: args.slice(0, 2), // Log first 2 args (usually tenantId, id)
    });

    // Send to your monitoring system
    // reportError(error, { entity, method });
  };
}

// Create dual-write adapters for each entity
export const dataAdapter = {
  // Start from the old adapters, so every entity not listed below keeps
  // reading and writing the old database. This must come first: a spread
  // placed after the entries below would override them.
  ...mysqlAdapter,

  // For entities being migrated, use passthrough
  users: createPassthroughAdapter({
    primary: mysqlAdapter.users,
    secondaries: [
      {
        adapter: sqliteAdapter.users,
        blocking: true, // Wait to ensure SQLite write succeeds
        onError: handleSyncError("users"),
      },
    ],
  }),

  tenants: createPassthroughAdapter({
    primary: mysqlAdapter.tenants,
    secondaries: [
      {
        adapter: sqliteAdapter.tenants,
        blocking: true,
        onError: handleSyncError("tenants"),
      },
    ],
  }),

  clients: createPassthroughAdapter({
    primary: mysqlAdapter.clients,
    secondaries: [
      {
        adapter: sqliteAdapter.clients,
        blocking: true,
        onError: handleSyncError("clients"),
      },
    ],
  }),

  // Add all other entities...
  connections: createPassthroughAdapter({
    primary: mysqlAdapter.connections,
    secondaries: [
      {
        adapter: sqliteAdapter.connections,
        blocking: true,
        onError: handleSyncError("connections"),
      },
    ],
  }),

  logs: createPassthroughAdapter({
    primary: mysqlAdapter.logs,
    secondaries: [
      {
        adapter: sqliteAdapter.logs,
        blocking: false,
        onError: handleSyncError("logs"),
      },
    ], // Logs can be non-blocking
  }),

  sessions: createPassthroughAdapter({
    primary: mysqlAdapter.sessions,
    secondaries: [
      {
        adapter: sqliteAdapter.sessions,
        blocking: true,
        onError: handleSyncError("sessions"),
      },
    ],
  }),

  codes: createPassthroughAdapter({
    primary: mysqlAdapter.codes,
    secondaries: [
      {
        adapter: sqliteAdapter.codes,
        blocking: true,
        onError: handleSyncError("codes"),
      },
    ],
  }),

  passwords: createPassthroughAdapter({
    primary: mysqlAdapter.passwords,
    secondaries: [
      {
        adapter: sqliteAdapter.passwords,
        blocking: true,
        onError: handleSyncError("passwords"),
      },
    ],
  }),
};

// Export sync error stats for monitoring
export function getSyncErrorStats() {
  return Object.fromEntries(syncErrors.entries());
}
```

Update your application to use the new adapter:

```typescript
// src/index.ts
import { init } from "authhero";
import { dataAdapter } from "./adapters";

const { app } = init({
  dataAdapter,
  // ... other config
});

export default app;
```

### Phase 3: Backfill Existing Data

List functions return one page at a time — `users.list` returns at most 50 users without pagination parameters — so the scripts below walk every page. Put the walks in a shared module:

```typescript
// scripts/list-all.ts
import type { DataAdapters, Tenant, User } from "@authhero/adapter-interfaces";
import { fetchAll } from "authhero";

// tenants.list has no checkpoint mode; fetchAll walks it with an id cursor.
export function listAllTenants(adapter: DataAdapters) {
  return fetchAll<Tenant>((params) => adapter.tenants.list(params), "tenants", {
    maxItems: -1,
  });
}

// A checkpoint walk (from/take, then follow `next`) returns every primary
// user. Linked accounts — rows with `linked_to` set — are folded into their
// primary user's identities and are not part of the walk.
export async function listPrimaryUsers(
  adapter: DataAdapters,
  tenantId: string,
) {
  const users: User[] = [];
  let from: string | undefined;
  do {
    const page = await adapter.users.list(tenantId, { from, take: 100 });
    users.push(...page.users);
    from = page.next;
  } while (from);
  return users;
}

// The Kysely adapter's offset mode does return linked accounts. Read them in
// a single query: a single SELECT is a consistent snapshot, whereas offset
// pages would skip an account whenever another one is deleted between pages.
// (The Drizzle adapter never lists linked accounts; read them one by one with
// users.get.)
const LINKED_USERS_LIMIT = 100_000;

export async function listLinkedUsers(adapter: DataAdapters, tenantId: string) {
  const { users } = await adapter.users.list(tenantId, {
    page: 0,
    per_page: LINKED_USERS_LIMIT,
    q: "_exists_:linked_to",
  });
  if (users.length === LINKED_USERS_LIMIT) {
    throw new Error(
      `Tenant ${tenantId} may have more linked accounts; raise LINKED_USERS_LIMIT`,
    );
  }
  return users;
}
```

Then copy the data from MySQL to SQLite:

```typescript
// scripts/backfill-data.ts
import { mysqlAdapter, sqliteAdapter } from "../src/database";
import { listAllTenants, listLinkedUsers, listPrimaryUsers } from "./list-all";

// Copies a user's current password hash. passwords.create first marks the
// user's existing rows as not current and then inserts, so calling it with an
// id SQLite already has (a rerun) would fail on the primary key after that
// and leave the user without a current password. An existing copy is updated
// in place instead: promoted first, other current rows demoted after, so the
// user always has exactly one current password.
async function copyCurrentPassword(tenantId: string, userId: string) {
  const password = await mysqlAdapter.passwords.get(tenantId, userId);
  if (!password) return;

  const copies = await sqliteAdapter.passwords.list(tenantId, userId);
  if (!copies.some((copy) => copy.id === password.id)) {
    await sqliteAdapter.passwords.create(tenantId, password);
    return;
  }

  await sqliteAdapter.passwords.update(tenantId, {
    ...password,
    is_current: true,
  });
  for (const copy of copies) {
    if (copy.id !== password.id && copy.is_current) {
      await sqliteAdapter.passwords.update(tenantId, {
        ...copy,
        is_current: false,
      });
    }
  }
}

async function backfillEntity<T>(
  entityName: string,
  items: T[],
  create: (item: T) => Promise<unknown>,
) {
  console.log(`Backfilling ${items.length} ${entityName}...`);

  let successful = 0;
  let failed = 0;

  for (const item of items) {
    try {
      await create(item);
      successful++;

      if (successful % 100 === 0) {
        console.log(`  Migrated ${successful}/${items.length} ${entityName}`);
      }
    } catch (error) {
      failed++;
      console.error(`  Failed to migrate ${entityName}:`, error);
    }
  }

  console.log(
    `✓ Completed ${entityName}: ${successful} successful, ${failed} failed\n`,
  );
  return { successful, failed };
}

async function main() {
  console.log("Starting database backfill...\n");

  // Backfill in dependency order: tenants, then users
  const tenants = await listAllTenants(mysqlAdapter);
  await backfillEntity("tenants", tenants, (tenant) =>
    sqliteAdapter.tenants.create(tenant),
  );

  for (const tenant of tenants) {
    // Primary users first, so linked accounts find the user they point to
    const primaryUsers = await listPrimaryUsers(mysqlAdapter, tenant.id);
    await backfillEntity(`users (${tenant.id})`, primaryUsers, (user) =>
      sqliteAdapter.users.create(tenant.id, user),
    );

    const linkedUsers = await listLinkedUsers(mysqlAdapter, tenant.id);
    await backfillEntity(`linked users (${tenant.id})`, linkedUsers, (user) =>
      sqliteAdapter.users.create(tenant.id, user),
    );

    // Password hashes live in their own adapter; copy each user's current one
    const users = [...primaryUsers, ...linkedUsers];
    await backfillEntity(`passwords (${tenant.id})`, users, (user) =>
      copyCurrentPassword(tenant.id, user.user_id),
    );
  }
  // Add other entities in correct order

  console.log("Backfill complete!");
}

main().catch(console.error);
```

Run the backfill:

```bash
tsx scripts/backfill-data.ts
```

### Phase 4: Verification

Create a verification script that compares both sides record by record: every id must exist on both sides, and the fields that matter for login must hold the same values. Comparing counts or ids alone would pass a user whose email or password hash differs.

```typescript
// scripts/verify-migration.ts
import type { User } from "@authhero/adapter-interfaces";
import { mysqlAdapter, sqliteAdapter } from "../src/database";
import { listAllTenants, listLinkedUsers, listPrimaryUsers } from "./list-all";

// The user fields that must match. Adapters differ in whether an unset field
// is null or missing, so both count as "unset".
const USER_FIELDS = [
  "email",
  "email_verified",
  "phone_number",
  "phone_verified",
  "username",
  "connection",
  "provider",
  "is_social",
  "linked_to",
  "blocked",
] as const;

function compareRecords<T>(
  entityName: string,
  mysqlRecords: T[],
  sqliteRecords: T[],
  getId: (record: T) => string,
  fields: readonly (keyof T)[],
) {
  console.log(`Verifying ${entityName}...`);
  console.log(`  MySQL: ${mysqlRecords.length} records`);
  console.log(`  SQLite: ${sqliteRecords.length} records`);

  const sqliteById = new Map(
    sqliteRecords.map((record) => [getId(record), record]),
  );
  const mysqlIds = new Set(mysqlRecords.map(getId));
  const missingInSQLite = [...mysqlIds].filter((id) => !sqliteById.has(id));
  const extraInSQLite = [...sqliteById.keys()].filter(
    (id) => !mysqlIds.has(id),
  );
  const differing = mysqlRecords.filter((record) => {
    const other = sqliteById.get(getId(record));
    return (
      other !== undefined &&
      fields.some((field) => (record[field] ?? null) !== (other[field] ?? null))
    );
  });

  if (missingInSQLite.length > 0) {
    console.error(`  ✗ ${missingInSQLite.length} records missing in SQLite`);
    console.error(`  Missing IDs:`, missingInSQLite.slice(0, 5));
  }
  if (differing.length > 0) {
    console.error(`  ✗ ${differing.length} records differ`);
    console.error(`  Differing IDs:`, differing.slice(0, 5).map(getId));
  }
  // A record only SQLite has would survive the switchover; reconcile it first
  if (extraInSQLite.length > 0) {
    console.error(`  ✗ ${extraInSQLite.length} extra records in SQLite`);
    console.error(`  Extra IDs:`, extraInSQLite.slice(0, 5));
  }

  const ok =
    missingInSQLite.length === 0 &&
    differing.length === 0 &&
    extraInSQLite.length === 0;
  if (ok) console.log(`  ✓ ${entityName} verified\n`);
  return ok;
}

async function main() {
  console.log("Starting migration verification...\n");
  const results: boolean[] = [];

  const mysqlTenants = await listAllTenants(mysqlAdapter);
  const sqliteTenants = await listAllTenants(sqliteAdapter);
  results.push(
    compareRecords("tenants", mysqlTenants, sqliteTenants, (t) => t.id, [
      "friendly_name",
      "audience",
    ]),
  );

  for (const tenant of mysqlTenants) {
    const [mysqlUsers, sqliteUsers] = await Promise.all([
      listPrimaryUsers(mysqlAdapter, tenant.id),
      listPrimaryUsers(sqliteAdapter, tenant.id),
    ]);
    results.push(
      compareRecords(
        `users (${tenant.id})`,
        mysqlUsers,
        sqliteUsers,
        (user) => user.user_id,
        USER_FIELDS,
      ),
    );

    // Neither walk lists linked accounts, so one that only SQLite has would
    // never reach a comparison. Both adapters fold linked accounts into their
    // primary user's identities, so compare those: an extra linked account in
    // SQLite shows up as an extra identity.
    const identityKey = (user: User) =>
      (user.identities ?? [])
        .map(
          (identity) =>
            `${identity.connection}/${identity.provider}/${identity.user_id}`,
        )
        .sort()
        .join(",");
    const sqliteUsersById = new Map(
      sqliteUsers.map((user) => [user.user_id, user]),
    );
    const identityMismatches = mysqlUsers.filter((user) => {
      const other = sqliteUsersById.get(user.user_id);
      return other !== undefined && identityKey(user) !== identityKey(other);
    });
    if (identityMismatches.length > 0) {
      console.error(
        `  ✗ ${identityMismatches.length} users have different linked accounts (${tenant.id})`,
      );
    }
    results.push(identityMismatches.length === 0);

    // The Drizzle adapter doesn't list linked accounts; look each one up
    const linkedUsers = await listLinkedUsers(mysqlAdapter, tenant.id);
    const linkedInSQLite = await Promise.all(
      linkedUsers.map((user) =>
        sqliteAdapter.users.get(tenant.id, user.user_id),
      ),
    );
    results.push(
      compareRecords(
        `linked users (${tenant.id})`,
        linkedUsers,
        linkedInSQLite.filter((user): user is User => user !== null),
        (user) => user.user_id,
        USER_FIELDS,
      ),
    );

    // Password hashes must match exactly, or those users can't log in
    let passwordMismatches = 0;
    for (const user of [...mysqlUsers, ...linkedUsers]) {
      const [before, after] = await Promise.all([
        mysqlAdapter.passwords.get(tenant.id, user.user_id),
        sqliteAdapter.passwords.get(tenant.id, user.user_id),
      ]);
      if ((before?.password ?? null) !== (after?.password ?? null)) {
        passwordMismatches++;
      }
    }
    if (passwordMismatches > 0) {
      console.error(
        `  ✗ ${passwordMismatches} password hashes differ (${tenant.id})`,
      );
    }
    results.push(passwordMismatches === 0);
  }

  // Add other entities...

  if (results.every((result) => result)) {
    console.log("✓ All verifications passed! Ready to switch over.");
  } else {
    console.error("✗ Verification failed. Do not switch over yet.");
    process.exit(1);
  }
}

main().catch(console.error);
```

Run verification regularly:

```bash
tsx scripts/verify-migration.ts
```

### Phase 5: Monitor Sync Health

Add a monitoring endpoint to track sync errors:

```typescript
// src/routes/admin.ts
import { Hono } from "hono";
import { getSyncErrorStats } from "./adapters";

const admin = new Hono();

admin.get("/migration-status", (c) => {
  const errors = getSyncErrorStats();
  const totalErrors = Object.values(errors).reduce(
    (sum, count) => sum + count,
    0,
  );

  return c.json({
    status: totalErrors === 0 ? "healthy" : "errors",
    totalErrors,
    errorsByEntity: errors,
  });
});

export default admin;
```

### Phase 6: Switchover

Once verification passes and sync errors are minimal, switch to SQLite as primary:

```typescript
// src/adapters.ts
export const dataAdapter = {
  ...sqliteAdapter,
  users: createPassthroughAdapter({
    primary: sqliteAdapter.users, // ← Changed to SQLite
    secondaries: [
      {
        adapter: mysqlAdapter.users, // ← Keep MySQL as backup
        blocking: false, // Non-blocking now
        onError: handleSyncError("users (mysql-backup)"),
      },
    ],
  }),

  // Update all other entities similarly...
};
```

Deploy this change and monitor for issues. All reads now come from SQLite, while writes still go to both databases.

### Phase 7: Cleanup

After running successfully for a reasonable period (e.g., 1 week):

1. **Remove MySQL secondaries**:

```typescript
// src/adapters.ts
export const dataAdapter = sqliteAdapter; // Use SQLite directly
```

2. **Decommission MySQL database** (after taking a final backup)

3. **Clean up old code and dependencies**:

```bash
pnpm remove @authhero/kysely-adapter kysely kysely-planetscale
```

## Migration Checklist

Use this checklist to track your migration progress:

- [ ] Install and configure new adapter
- [ ] Set up passthrough adapters for all entities
- [ ] Deploy dual-write configuration
- [ ] Monitor sync errors (should be zero)
- [ ] Run backfill script
- [ ] Verify backfill completed successfully
- [ ] Run verification script regularly
- [ ] Monitor application performance with dual-write
- [ ] Plan switchover window
- [ ] Switch primary to new database
- [ ] Monitor new database performance
- [ ] Keep old database as backup for 1-2 weeks
- [ ] Final verification before cleanup
- [ ] Remove old database
- [ ] Clean up old adapter dependencies

## Best Practices

### Use Blocking for Critical Data

```typescript
// Critical data: use blocking to ensure consistency
users: createPassthroughAdapter({
  primary: oldAdapter.users,
  secondaries: [{ adapter: newAdapter.users, blocking: true }],
}),

// Logs: can be non-blocking
logs: createPassthroughAdapter({
  primary: oldAdapter.logs,
  secondaries: [{ adapter: newAdapter.logs, blocking: false }],
}),
```

### Monitor Everything

```typescript
const metrics = {
  syncErrors: new Map(),
  syncLatency: new Map(),
};

function handleSyncError(entity: string) {
  return (error: Error, method: string, args: unknown[]) => {
    // Increment error counter
    const key = `${entity}.${method}`;
    metrics.syncErrors.set(key, (metrics.syncErrors.get(key) || 0) + 1);

    // Alert if error rate is high
    if (metrics.syncErrors.get(key)! > 10) {
      sendAlert(`High sync error rate for ${key}`);
    }
  };
}
```

### Gradual Migration

Don't migrate everything at once. Start with less critical entities:

1. **Week 1**: Logs and sessions (can tolerate issues)
2. **Week 2**: Applications and connections
3. **Week 3**: Users and tenants (most critical)
4. **Week 4**: Switchover

### Have a Rollback Plan

Keep the rollback path simple - just change the configuration back:

```typescript
// Rollback: swap primary back to old database
export const dataAdapter = {
  users: createPassthroughAdapter({
    primary: oldAdapter.users, // ← Change back
    secondaries: [{ adapter: newAdapter.users, blocking: false }],
  }),
};
```

## Troubleshooting

### High Sync Latency

If writes are taking too long:

```typescript
// Use non-blocking for less critical data
secondaries: [
  {
    adapter: newAdapter.users,
    blocking: false, // Don't wait for sync
  },
];
```

### Sync Failures

If you see sync errors:

1. Check the `onError` logs for details
2. Verify database connectivity
3. Check for schema mismatches
4. Ensure data types are compatible
5. Verify foreign key constraints exist

### Data Mismatches

If verification fails:

1. Check the verification script output
2. Run backfill again for affected entities
3. Investigate specific mismatched records
4. Check for ongoing sync errors

## Advanced: Cross-Region Migration

For cross-region migrations with different ORMs:

```typescript
import createKyselyAdapters from "@authhero/kysely-adapter";
import createDrizzleAdapters from "@authhero/drizzle";

// Region 1: MySQL on PlanetScale + Kysely
const region1Adapter = createKyselyAdapters(region1Db);

// Region 2: D1 or SQLite + Drizzle
const region2Adapter = createDrizzleAdapters(region2Db);

// Write to both regions
const dataAdapter = {
  ...region1Adapter,
  users: createPassthroughAdapter({
    primary: region1Adapter.users,
    secondaries: [
      {
        adapter: region2Adapter.users,
        blocking: false, // Non-blocking for cross-region
        onError: (error) => {
          // Queue for retry
          retryQueue.add({ entity: "users", error });
        },
      },
    ],
  }),
};
```

## Special Case: Migrating from External Auth Providers

The same passthrough adapter pattern can be used to migrate from external authentication services like Auth0, Okta, AWS Cognito, or other identity providers to AuthHero. This approach uses an **auth-provider adapter** that proxies to the external service.

### Auth-Provider Adapter Concept

An auth-provider adapter implements the AuthHero adapter interfaces but proxies calls to an external authentication service's API:

```typescript
// Conceptual example - NOT provided by AuthHero
import { createPassthroughAdapter } from "@authhero/adapter-interfaces";

// Custom adapter that proxies to external auth service
const externalAuthAdapter = createExternalAuthAdapter({
  domain: "your-tenant.auth-provider.com",
  managementToken: process.env.AUTH_PROVIDER_TOKEN,
  clientId: process.env.AUTH_PROVIDER_CLIENT_ID,
  clientSecret: process.env.AUTH_PROVIDER_CLIENT_SECRET,
});

// AuthHero database adapter
const authHeroAdapter = createAdapters(db); // from "@authhero/drizzle"

// Phase 1: External auth primary, AuthHero secondary (dual-write)
const dataAdapter = {
  users: createPassthroughAdapter({
    primary: externalAuthAdapter.users, // Read from external service
    secondaries: [
      {
        adapter: authHeroAdapter.users, // Write to AuthHero
        blocking: true,
      },
    ],
  }),

  sessions: createPassthroughAdapter({
    primary: externalAuthAdapter.sessions,
    secondaries: [
      {
        adapter: authHeroAdapter.sessions,
        blocking: false,
      },
    ],
  }),

  // ... other entities
};
```

### What Needs to be Implemented

To create an auth-provider adapter, you need to implement these key components:

#### 1. User Management Adapter

```typescript
export function createExternalUsersAdapter(config: ExternalAuthConfig) {
  return {
    async get(tenantId: string, userId: string) {
      // Call external auth provider's API
      const response = await fetch(
        `https://${config.domain}/api/users/${userId}`,
        {
          headers: { Authorization: `Bearer ${config.managementToken}` },
        },
      );

      // Transform external format to AuthHero format
      const externalUser = await response.json();
      return transformToAuthHeroUser(externalUser);
    },

    async list(tenantId: string, params) {
      // Query users from external service
      // May need to filter by tenant using metadata or tags
      const response = await fetch(
        `https://${config.domain}/api/users?tenant=${tenantId}`,
        {
          headers: { Authorization: `Bearer ${config.managementToken}` },
        },
      );

      const externalUsers = await response.json();
      return {
        users: externalUsers.map(transformToAuthHeroUser),
      };
    },

    // Write operations during migration
    async create(tenantId: string, user) {
      // Option 1: Proxy to external service
      // Option 2: Throw error (read-only during migration)
      throw new Error("User creation not supported during migration");
    },

    async update(tenantId: string, userId: string, updates) {
      // Proxy updates to external service
      const response = await fetch(
        `https://${config.domain}/api/users/${userId}`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${config.managementToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(transformToExternalFormat(updates)),
        },
      );

      return transformToAuthHeroUser(await response.json());
    },
  };
}
```

#### 2. Session/Token Management

```typescript
export function createExternalSessionsAdapter(config: ExternalAuthConfig) {
  return {
    async get(tenantId: string, sessionId: string) {
      // External auth services typically don't expose sessions
      // Store mapping of AuthHero session ID -> external tokens

      const mapping = await getSessionMapping(sessionId);
      if (!mapping) return null;

      // Validate external token is still valid
      const isValid = await validateExternalToken(
        mapping.external_access_token,
      );

      if (!isValid) {
        // Try to refresh using external refresh token
        const refreshed = await refreshExternalToken(
          mapping.external_refresh_token,
        );

        if (refreshed) {
          await updateSessionMapping(sessionId, refreshed);
          return transformToAuthHeroSession(refreshed);
        }

        return null;
      }

      return transformToAuthHeroSession(mapping);
    },

    async create(tenantId: string, session) {
      // When proxying authentication:
      // 1. External service handles actual auth
      // 2. Receive external tokens
      // 3. Store mapping for future use

      const sessionId = generateSessionId();

      await storeSessionMapping(sessionId, {
        tenant_id: tenantId,
        user_id: session.user_id,
        external_access_token: session.external_access_token,
        external_refresh_token: session.external_refresh_token,
        external_id_token: session.external_id_token,
        expires_at: session.expires_at,
      });

      return {
        id: sessionId,
        tenant_id: tenantId,
        user_id: session.user_id,
        created_at: new Date().toISOString(),
        expires_at: session.expires_at,
      };
    },
  };
}
```

#### 3. Authentication Flow Proxying

```typescript
// In your AuthHero initialization
export function createAuthFlowProxy(config: ExternalAuthConfig) {
  return {
    // Proxy OAuth authorization to external service
    async handleAuthorize(params) {
      // Redirect to external auth service
      return {
        redirect: `https://${config.domain}/authorize?${new URLSearchParams({
          client_id: config.clientId,
          redirect_uri: params.redirect_uri,
          response_type: params.response_type,
          scope: params.scope,
          state: params.state,
        })}`,
      };
    },

    // Proxy token exchange to external service
    async handleTokenExchange(params) {
      const response = await fetch(`https://${config.domain}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: params.grant_type,
          code: params.code,
          client_id: config.clientId,
          client_secret: config.clientSecret,
          redirect_uri: params.redirect_uri,
        }),
      });

      const tokens = await response.json();

      // Store in AuthHero session format
      await authHeroAdapter.sessions.create(tenantId, {
        user_id: tokens.sub,
        external_access_token: tokens.access_token,
        external_refresh_token: tokens.refresh_token,
        expires_at: new Date(
          Date.now() + tokens.expires_in * 1000,
        ).toISOString(),
      });

      return tokens;
    },
  };
}
```

### Migration Process

The migration follows the same phases as database migration:

#### Phase 1: Dual-Write Mode

```typescript
// External auth is primary, AuthHero is secondary
const dataAdapter = {
  users: createPassthroughAdapter({
    primary: externalAuthAdapter.users,
    secondaries: [{ adapter: authHeroAdapter.users, blocking: true }],
  }),
};
```

All reads from external service, all writes go to both.

#### Phase 2: Backfill Historical Data

```typescript
// scripts/backfill-from-external-auth.ts
async function backfillUsers() {
  const { users } = await externalAuthAdapter.users.list("tenant-id", {});

  for (const user of users) {
    await authHeroAdapter.users.create("tenant-id", user);
  }
}

// Run backfill
await backfillUsers();
```

#### Phase 3: Session Continuity Strategy

Unlike database migration, session continuity is possible through token proxying:

```typescript
// During migration, sessions from external auth continue to work
// AuthHero proxies token validation/refresh to external service
// New authentications create both external and AuthHero sessions

// Progressive migration: new users -> AuthHero, existing -> external
async function routeAuthentication(userId: string) {
  const user = await authHeroAdapter.users.get("tenant-id", userId);

  if (user && user.migrated_to_authhero) {
    // Use AuthHero authentication
    return authHeroAuth(user);
  }

  // Proxy to external auth
  return externalAuth(userId);
}
```

#### Phase 4: Verification

```typescript
// Verify users match between systems
const externalUsers = await externalAuthAdapter.users.list("tenant-id", {});
const authHeroUsers = await authHeroAdapter.users.list("tenant-id", {});

console.log(`External: ${externalUsers.users.length}`);
console.log(`AuthHero: ${authHeroUsers.users.length}`);

// Check for discrepancies
const missing = externalUsers.users.filter(
  (eu) => !authHeroUsers.users.find((au) => au.user_id === eu.user_id),
);
console.log(`Missing in AuthHero: ${missing.length}`);
```

#### Phase 5: Switchover

```typescript
// Switch to AuthHero as primary
const dataAdapter = {
  users: createPassthroughAdapter({
    primary: authHeroAdapter.users, // Now primary
    secondaries: [
      {
        adapter: externalAuthAdapter.users, // Keep as backup
        blocking: false,
      },
    ],
  }),
};
```

#### Phase 6: Remove External Adapter

```typescript
// Once confident, use AuthHero directly
const dataAdapter = authHeroAdapter;
```

### Key Challenges

1. **Session Format Differences**: External auth tokens must be mapped to AuthHero sessions
2. **Tenant Mapping**: External services may not have native multi-tenancy support
3. **Feature Parity**: Not all features may map 1:1 (custom database scripts, rules, etc.)
4. **Rate Limits**: External API rate limits may slow down backfill
5. **Token Expiry**: Must handle token refresh during migration period

### Benefits of This Approach

- **Zero downtime**: External auth keeps working during migration
- **Session continuity**: Existing sessions remain valid through proxying
- **Gradual rollout**: Migrate users progressively
- **Reversible**: Can switch back to external auth if issues arise
- **Familiar pattern**: Same as database migration with passthrough adapters

### Example: Auth0-to-AuthHero Migration

```typescript
// Custom Auth0 adapter implementation
const auth0Adapter = createAuth0Adapter({
  domain: "your-tenant.auth0.com",
  managementToken: process.env.AUTH0_MGMT_TOKEN,
  clientId: process.env.AUTH0_CLIENT_ID,
  clientSecret: process.env.AUTH0_CLIENT_SECRET,
});

const authHeroAdapter = createAdapters(db); // from "@authhero/drizzle"

// Week 1-2: Dual-write, Auth0 primary
const phase1Adapter = {
  users: createPassthroughAdapter({
    primary: auth0Adapter.users,
    secondaries: [{ adapter: authHeroAdapter.users, blocking: true }],
  }),
};

// Week 3: Backfill and verify
await backfillFromAuth0();
await verifyDataSync();

// Week 4: Switch to AuthHero primary, Auth0 backup
const phase2Adapter = {
  users: createPassthroughAdapter({
    primary: authHeroAdapter.users,
    secondaries: [{ adapter: auth0Adapter.users, blocking: false }],
  }),
};

// Week 5+: Remove Auth0 once stable
const finalAdapter = authHeroAdapter;
```

::: warning
**Note**: AuthHero does not currently provide adapters for external authentication services (Auth0, Okta, AWS Cognito, etc.). These would need to be implemented as custom adapters following the patterns described above.

If you're migrating from an external auth provider and need assistance designing an adapter, please open a discussion on [GitHub](https://github.com/authhero/authhero/discussions).
:::

## Related Documentation

- [Adapter Concepts](/architecture/adapters) - Understanding adapter architecture
- [Adapter Interfaces](/customization/adapter-interfaces/) - Complete adapter API reference
- [Kysely Adapter](/customization/kysely/) - SQLite and MySQL (PlanetScale) adapter
- [Drizzle Adapter](/customization/drizzle/) - Drizzle ORM adapter
- [AWS Adapter](/customization/aws-adapter/) - DynamoDB adapter
