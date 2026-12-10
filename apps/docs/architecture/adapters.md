---
title: Adapters
description: How AuthHero's adapter pattern enables database-agnostic operation, adapter layering, and easy migration between databases.
---

# Adapters

AuthHero uses a pluggable adapter pattern to decouple authentication logic from data storage. The core `authhero` package never touches a database directly — it works through adapter interfaces.

## The Adapter Pattern

The `DataAdapters` interface defines CRUD operations for every entity in the system:

```typescript
interface DataAdapters {
  users: UsersAdapter;
  clients: ClientsAdapter;
  connections: ConnectionsAdapter;
  sessions: SessionsAdapter;
  codes: CodesAdapter;
  tickets: TicketsAdapter;
  keys: KeysAdapter;
  // Optional: user groups (#1883). All three or none.
  groups?: GroupsAdapter;
  userGroups?: UserGroupsAdapter;
  groupRoles?: GroupRolesAdapter;
  // ... ~39 entity modules in total
}
```

Some adapters are optional. When one is missing, the routes that need it answer `501` and the rest of AuthHero carries on without the feature. For example, without the three group adapters tokens simply ignore groups. Some optional **methods** have a slower generic fallback instead, such as `userGroups.listEffectivePermissions`, which resolves a user's permissions in one statement. See [Groups & Effective RBAC](/architecture/groups-and-rbac#adapter-contract).

You inject a concrete adapter when initializing AuthHero:

```typescript
import { init } from "authhero";
import createAdapters from "@authhero/drizzle";

const dataAdapter = createAdapters(db);
const { app } = init({ dataAdapter });
```

### Reading the adapters during a request

Each route group wraps the adapter you pass in with request-scoped layers (caching, deduplication, hooks), so every request gets its own adapter stack. Middleware and hooks running inside a request read that stack from `ctx.var.data`.

`ctx.env.data` points at the same object for now but is deprecated, and will be removed in a future major release. Don't write to `ctx.env` during a request: on Cloudflare Workers every request in an isolate shares the same `env` object.

## Built-in Adapters

| Adapter | Database | Best For |
| --- | --- | --- |
| `@authhero/drizzle` | SQLite, Cloudflare D1 | New deployments (primary adapter) |
| `@authhero/kysely-adapter` | SQLite, MySQL (PlanetScale) | Existing deployments |
| `@authhero/aws-adapter` | DynamoDB | AWS Lambda deployments |
| `@authhero/cloudflare-adapter` | Platform services (custom domains, cache, R2 storage, logs, rate limiting) — used alongside a database adapter | Cloudflare Workers deployments |

## Atomic Writes

Some adapter calls write several rows that must land together, for example a group and its first members, or a move of a nested group that rewrites part of the closure table. Those calls are atomic. Not every multi-row write in every adapter is: the Drizzle `passwords.create`, for example, runs its update and insert as separate statements. Check the adapter method before relying on it. How atomicity is achieved depends on the database:

- **Drizzle on Cloudflare D1.** Interactive `BEGIN`/`COMMIT` is not atomic on D1, so writes that must be atomic go through `runAtomic` (`packages/drizzle/src/adapters/atomic.ts`), which sends them as one `db.batch()`. Rules that depend on current state (no cycles, depth limits) are written as guard statements inside the batch, so they're checked against the same state the writes apply to.
- **Drizzle on better-sqlite3.** The same `runAtomic` falls back to `BEGIN … COMMIT` on the single shared connection, queued behind any open transaction. Inside a `transaction()` callback it joins that transaction behind a `SAVEPOINT`. `runAtomicWrites` is the variant for writes that must not let another request's statement slip into the open transaction: it runs from `BEGIN` to `COMMIT` without yielding.
- **Kysely.** Atomic writes, including every group write, use real transactions. Some multi-table cleanups, such as user and tenant removal, use `inTransactionWhereSupported` instead, which runs without a transaction when transactions are turned off (`useTransactions: false`) or the database doesn't support them. There, a failure part-way can leave earlier deletes committed. Inside a caller's `data.transaction` they run behind a savepoint, and savepoints of one transaction are queued so concurrent writes can't roll back each other. Where concurrent writers could break an invariant (group nesting), a `SELECT … FOR UPDATE` on MySQL serializes them in a fixed lock order.

Hooks never run inside these transactions. See [Hooks & Outbox Pipeline](/architecture/hooks-pipeline#the-core-principle) for why, and [Groups & Effective RBAC](/architecture/groups-and-rbac#atomic-writes) for a worked example of both adapters.

## Layering Adapters

One of the most powerful features is the ability to layer adapters. The `createPassthroughAdapter()` utility lets you compose adapters that sync writes to multiple backends simultaneously.

This enables:

### Database Migration

Write to both the old and new database during migration, then switch reads:

```typescript
const adapters = createPassthroughAdapter(
  primaryAdapter,   // reads come from here
  secondaryAdapter  // writes are synced here too
);
```

### Fallback

Read from the primary adapter, fall back to a secondary if data isn't found:

```typescript
const adapters = createFallbackAdapter(
  primaryAdapter,
  legacyAdapter
);
```

### Caching

Layer a cache adapter in front of a database adapter for frequently accessed data like tenant settings and signing keys.

## Writing Custom Adapters

Implement the `DataAdapters` interface (from `@authhero/adapter-interfaces`) to support any database or storage backend. Each adapter module handles one entity type with standard CRUD operations.

See [Customization — Adapter Interfaces](/customization/adapter-interfaces/) for implementation details.
