---
title: Runtime Fallback Adapter
description: Provide runtime fallback configurations from control plane to child tenants. Share social connections, merge settings, and enable centralized OAuth apps.
---

# Runtime Fallback Adapter

The Runtime Fallback Adapter provides runtime fallback functionality from a control plane tenant to child tenants. This allows you to set up default configurations that child tenants can inherit while still allowing tenant-specific customizations.

::: info Complementary Approaches
This adapter provides **runtime value fallback** (sensitive data stays in control plane), while **Entity Sync** (see [Entity Synchronization](./control-plane.md#entity-synchronization)) copies entities to child tenants (needed for foreign key references).
:::

## Overview

In multi-tenant applications, you often want to provide common defaults across all tenants while allowing individual tenants to override specific settings. The Runtime Fallback Adapter solves this by:

- **Providing Fallbacks at Query Time**: Values are merged when data is retrieved
- **Protecting Sensitive Data**: Connection secrets, API keys remain in control plane only
- **Allowing Overrides**: Tenant-specific values always take precedence
- **Transparent Integration**: Works seamlessly with existing data adapters

## Runtime Fallback vs Entity Sync

| Feature            | Runtime Fallback                            | Entity Sync                            |
| ------------------ | ------------------------------------------- | -------------------------------------- |
| **When applied**   | At query time                               | At creation/update time                |
| **Sensitive data** | Stays in control plane                      | Stripped before copying                |
| **Use case**       | Connection secrets, SMTP keys, default URLs | Resource servers, roles (foreign keys) |
| **Storage**        | Single copy in control plane                | Copied to each tenant                  |
| **Updates**        | Immediate (next query)                      | Requires sync operation                |

## Features

### Client Fallbacks

- Merges `web_origins`, `allowed_logout_urls`, and `callbacks` arrays
- Inherits tenant properties from control plane client
- Preserves tenant-specific overrides

### Connection Fallbacks

- Merges connection options from control plane connections
- **Matches connections by strategy** (e.g., "google", "email", "facebook")
- Supports deep merging of connection options objects
- **Enables shared social connections** without exposing client secrets to individual tenants

::: tip Strategy-Based Matching
Connections are matched by **strategy** rather than by name. This means a tenant can create a connection with strategy "google" and leave the OAuth keys blank - the system will automatically inherit credentials from the control plane's Google connection.
:::

### Branding and Theme Fallbacks

- `branding`, the `default` theme and the universal login template resolve in the order **child → control plane → built-in default**
- Branding merges **field by field**: a child that only sets its primary colour keeps the control plane's logo, background and the rest. A field that is missing, `null` or `""` is inherited
- The terms and privacy links (`terms_url`, `privacy_url`) are not inherited, since they point at the control plane's own legal pages
- A dark variant (`favicon_url_dark`) is inherited only while the child has no light value of its own
- A theme is inherited **as a whole row**. A child with its own theme keeps it as stored, including fields it left empty
- Branding and the theme both set the logo, primary colour, page background and font, and the theme wins when the page renders. For a child without a theme of its own, the child's own branding values are written over the inherited theme (dropping the inherited dark variants of them). Whatever the child sets itself wins, in this order: **own theme → own branding → inherited theme → inherited branding → built-in default**
- The universal login template is one body, so it is inherited whole
- Writes always go to the child's own row; the control plane is never changed
- The publishing fields `scope`, `override` and `enforce` are not inherited either; they describe the control plane's own row
- When the auth server runs with a cache, a change to the control plane's branding or theme purges every cached client bundle, since every child may render with it. On the Cloudflare Cache API the purge is best effort (it cannot enumerate keys), so count on up to 15 minutes there

Sharing is on by default, so all children of a control plane get the same look (powered-by logo, dark mode and so on) unless they set their own values. When each child should have its own look instead, set `scope: "local"` on the control plane's branding (in admin: Branding > Style > Child tenants > Not shared). Its branding, theme and universal login template are then not inherited, and children start from the built-in default.

The management API reports what a tenant inherits with `GET /api/v2/branding/inherited` (an AuthHero extension):

```json
{
  "control_plane_tenant_id": "main",
  "inherited": { "branding": { ... }, "theme": { ... }, "universal_login_template": null },
  "own": { "branding": true, "theme": false, "universal_login_template": false }
}
```

::: warning Tenants with their own database
A tenant with its own database (Workers for Platforms) reads the control plane's rows from the copies the defaults sync projects into it. The theme and the universal login template are projected only by versions with theme inheritance, so they are inherited after both the control plane and the tenant worker are upgraded and a new sync has run. Until then the tenant can show the control plane's branding over the built-in default theme. Later control plane changes also reach these tenants at the next sync, not at once.
For a `synced` tenant the sync stores its own copies: branding merges field by field as above (without the legal links and publishing fields), and a theme the tenant already has is replaced only while the parent's branding is locked (`override: "none"` or `enforce: true`); otherwise the tenant's own theme is kept.
:::

`control_plane_tenant_id` is `null` when the tenant inherits nothing (no multi-tenancy, the control plane itself, opted out or `synced`). The admin UI uses it to mark inherited values and to reset an override: a branding field is reset by clearing it, a theme with `DELETE /api/v2/branding/themes/default` and a template with `DELETE /api/v2/branding/templates/universal-login`.

### Who Runs a Control Plane Hook

The `scope` of a control plane hook decides which tenants run it. It means the same for tenants that inherit on read and for [synced](#per-tenant-sync-mode-config-sync) tenants, with a shared database or their own:

| `scope`    | In the admin UI                         | Runs for                                                           |
| ---------- | --------------------------------------- | ------------------------------------------------------------------ |
| `local`    | Only here                               | the control plane only                                             |
| `shared`   | Shared with tenants                     | every tenant below it                                              |
| `platform` | Runs for every tenant, hidden from them | every tenant below it, without showing in their management API     |
| not set    | the value that matches the older flag   | every tenant if `metadata.inheritable` is `true`, otherwise nobody |

`metadata.inheritable` is the older setting. It is only read when `scope` is not set. If the two disagree, `scope` decides.

**The hook brings its code.** A hook runs the control plane's action whatever the scope of the action itself is. An action you have not shared stays hidden from the tenant: it is not in the tenant's list of actions, can't be read, changed or deleted there, and its results are left out of the tenant's execution records. If the tenant has an action with the same name, that action is not touched and the hook still runs the control plane's. Share the action as well if tenants should see it and use it in their own triggers.

What still differs between the two modes:

- **`override` and `enforce`** apply to synced copies. A tenant that inherits on read can never edit, disable or delete an inherited hook.
- **Order.** On read, a tenant's own hooks come before the inherited ones. On a synced tenant all of them are sorted by priority together.
- **Parents.** On read, hooks come from one control plane. A sync resolves the whole parent chain.
- **Taking a hook back.** Changing it to `local` stops it at once for tenants that share the database and inherit on read. Copies already in a tenant's own database, or already synced, stay: disable the hook and sync first, or sync with `prune`.

#### Before you upgrade

Earlier versions read only `metadata.inheritable` for tenants that inherit on read, and used `scope` only when syncing. After the upgrade:

- hooks with `scope` `shared` or `platform` whose `inheritable` is not `true` **start** running for tenants that inherit on read
- hooks with `scope: "local"` and `inheritable: true` **stop** running for them
- shared hooks whose action is not shared **start** running for synced tenants, with the next sync. Before, the hook was copied without its action and did nothing, or denied logins when it was set to `fail_closed`

This script lists all three groups on a control plane. It only reads, and works against the version you run today. The token needs `read:hooks` and `read:actions`.

```bash
AUTHHERO_URL=https://auth.example.com \
AUTHHERO_TOKEN=$CONTROL_PLANE_TOKEN \
CONTROL_PLANE_TENANT_ID=control_plane \
node list-hook-scope-changes.mjs
```

It also lists the code hooks that were shared already but did not run for tenants that inherit on read, because their code was not found. To keep a hook as it is today for tenants that inherit on read, set its `scope` before you upgrade. That also changes who gets it at the next sync, because synced tenants follow `scope` already.

::: details list-hook-scope-changes.mjs
<<< ./list-hook-scope-changes.mjs
:::

A tenant with its own database gets the change when both the control plane and the tenant worker are upgraded and the defaults are synced again. Upgrade the tenant workers first. If a synced tenant received a sync from the new control plane while its worker was still on the old version, sync it once more with `force`.

### Shared Social Authentication

One of the most powerful features is the ability to provide social authentication (Google, Facebook, Apple, etc.) to all tenants without sharing sensitive client secrets:

- **Centralized OAuth Apps**: Configure OAuth applications once in the control plane
- **Secret Protection**: Client secrets remain secure in the control plane only
- **Automatic Availability**: Social connections become available to all tenants automatically
- **Tenant Customization**: Individual tenants can still override settings like scopes or branding

## Usage

### Basic Setup

```typescript
import { withRuntimeFallback } from "@authhero/multi-tenancy";
import createAdapters from "@authhero/kysely-adapter";

// Create your base data adapters
const db = // ... your database connection
const baseAdapters = createAdapters(db);

// Wrap with runtime fallback functionality
const adapters = withRuntimeFallback(baseAdapters, {
  controlPlaneTenantId: "main",           // Control plane tenant for defaults
  controlPlaneClientId: "main-client"     // Control plane client for defaults
});

// Use with AuthHero init
import { init } from "authhero";
const { app } = init({
  dataAdapter: adapters
});
```

### Environment-Based Configuration

You can configure the runtime fallback adapter using environment variables:

```typescript
import { withRuntimeFallback } from "@authhero/multi-tenancy";

const adapters = withRuntimeFallback(baseAdapters, {
  controlPlaneTenantId: process.env.CONTROL_PLANE_TENANT_ID,
  controlPlaneClientId: process.env.CONTROL_PLANE_CLIENT_ID,
});
```

### Combined with Multi-Tenancy Features

`initMultiTenant` applies the runtime fallback itself, so pass it the base adapters. Wrapping them with `withRuntimeFallback` first would wrap them twice, and the management API would then merge control-plane connection settings into a child tenant's connections, which it deliberately does not do:

```typescript
import { initMultiTenant } from "@authhero/multi-tenancy";

const baseAdapters = createAdapters(db);

// initMultiTenant wraps dataAdapter with the runtime fallback, and keeps the
// management API's adapter free of connection, client and email-provider merging
const { app } = initMultiTenant({
  dataAdapter: baseAdapters,
  controlPlane: {
    tenantId: "control_plane",
    clientId: "control_plane_client",
  },
});
```

Use `withRuntimeFallback` directly only with `init()` from `authhero`, as in the examples above.

## How It Works

### Client Retrieval Flow

When a client is retrieved:

1. **Fetches the client** from the database
2. **Fetches control plane client** (if `controlPlaneClientId` is configured)
3. **Merges arrays** (`web_origins`, `allowed_logout_urls`, `callbacks`)
4. **Merges tenant properties** with control plane fallbacks
5. **Fetches and merges connections** for the client

### Connection Fallback Flow

When connections are retrieved:

1. **Fetches tenant's connections** from the database
2. **Fetches control plane connections** (if `controlPlaneTenantId` is configured)
3. **Matches connections by strategy** (e.g., "google", "email")
4. **Merges connection options** - tenant values override control plane values
5. **Returns merged connections**

### Fallback Priority

Settings are merged with tenant-specific values always taking precedence:

```typescript
// Control plane connection
{
  name: "email",
  strategy: "email",  // Connections matched by strategy
  options: {
    from: "noreply@example.com",
    smtp_host: "smtp.example.com",
    smtp_user: "noreply@example.com",
    smtp_password: "secret123"  // Sensitive!
  }
}

// Tenant's connection (override from address only)
{
  name: "my-email",  // Name can be different
  strategy: "email", // Same strategy = will inherit
  options: {
    from: "hello@tenant.com"
    // smtp_password is inherited from control plane
  }
}

// Merged result (returned to tenant)
{
  name: "my-email",                    // Tenant's name preserved
  strategy: "email",
  options: {
    from: "hello@tenant.com",          // Tenant override
    smtp_host: "smtp.example.com",     // Fallback
    smtp_user: "noreply@example.com",  // Fallback
    smtp_password: "secret123"         // Fallback (stays secure)
  }
}
```

## Common Patterns

### Shared Social Connections

Set up social authentication once in the control plane:

```typescript
// In control plane tenant
POST /api/v2/connections
{
  "name": "google-oauth2",
  "strategy": "google-oauth2",
  "options": {
    "client_id": "your-google-client-id",
    "client_secret": "your-google-client-secret",
    "scope": ["openid", "email", "profile"]
  }
}

// Child tenants just need to define the strategy - keys are inherited!
POST /api/v2/connections  // In child tenant
{
  "name": "google",                    // Name can be anything
  "strategy": "google-oauth2",         // Same strategy = inherits credentials
  "display_name": "Sign in with Google for Acme Corp",
  "options": {
    "scope": ["openid", "email", "profile", "calendar"]  // Optional overrides
    // client_id and client_secret automatically inherited from control plane!
  }
}
```

::: info Minimal Configuration
Tenants can simply create a connection with the desired strategy and leave sensitive fields blank. The runtime fallback will automatically provide the OAuth credentials from the control plane.
:::

### Shared Email Provider

Set up email provider once in control plane:

```typescript
// In control plane
POST /api/v2/email-providers
{
  "name": "smtp",
  "credentials": {
    "smtp_host": "smtp.sendgrid.net",
    "smtp_port": 587,
    "smtp_user": "apikey",
    "smtp_password": "SG.xxx..."
  }
}

// Child tenants inherit SMTP settings
// They can override from address per tenant
PATCH /api/v2/tenants/{id}
{
  "sender_email": "noreply@tenant.com",
  "sender_name": "Acme Corp"
}
```

### Default Client URLs

Provide default callback URLs from control plane:

```typescript
// Control plane client
{
  "client_id": "control_plane_client",
  "callbacks": [
    "http://localhost:3000/callback",
    "https://dev.example.com/callback"
  ]
}

// Tenant client inherits and extends
{
  "client_id": "tenant_client",
  "callbacks": [
    "https://tenant.com/callback"
  ]
}

// Merged result includes both
{
  "client_id": "tenant_client",
  "callbacks": [
    "http://localhost:3000/callback",    // From control plane
    "https://dev.example.com/callback",  // From control plane
    "https://tenant.com/callback"        // From tenant
  ]
}
```

## API Reference

### `createRuntimeFallbackAdapter(baseAdapters, config)`

Creates a wrapped adapter with runtime fallback functionality.

**Parameters:**

- `baseAdapters: DataAdapters` - The base data adapters to wrap
- `config: RuntimeFallbackConfig` - Configuration object

**Returns:** `DataAdapters` - Wrapped adapters with fallback functionality

### `withRuntimeFallback(baseAdapters, config)`

Convenience helper for `createRuntimeFallbackAdapter`.

**Parameters:**

- `baseAdapters: DataAdapters` - The base data adapters to wrap
- `config: RuntimeFallbackConfig` - Configuration object

**Returns:** `DataAdapters` - Wrapped adapters with fallback functionality

### `RuntimeFallbackConfig`

Configuration interface for runtime fallback:

```typescript
interface RuntimeFallbackConfig {
  controlPlaneTenantId?: string; // Control plane tenant ID for connection fallbacks
  controlPlaneClientId?: string; // Control plane client ID for client fallbacks
  resolveControlPlane?: ControlPlaneResolver; // Per-tenant override (see below)
}

type ControlPlaneResolver = (params: {
  tenant_id: string;
}) =>
  | { tenantId: string; clientId?: string }
  | undefined
  | Promise<{ tenantId: string; clientId?: string } | undefined>;
```

### Per-Tenant Control of Inheritance

When `resolveControlPlane` is provided, it replaces the static
`controlPlaneTenantId` / `controlPlaneClientId` fields **for inheritance
lookups only**. Every wrapped adapter read (connections, hooks, resource
servers, email providers) calls the resolver with the tenant being read,
and the returned `{tenantId, clientId}` decides which tenant to fall back
to. Returning `undefined` opts a specific tenant out of inheritance
entirely — its reads see only its own rows.

```typescript
import { withRuntimeFallback } from "@authhero/multi-tenancy";

const ISOLATED_TENANTS = new Set(["partner_a", "partner_b"]);

const adapters = withRuntimeFallback(baseAdapters, {
  controlPlaneTenantId: "main",
  controlPlaneClientId: "main-client",
  resolveControlPlane: ({ tenant_id }) =>
    ISOLATED_TENANTS.has(tenant_id)
      ? undefined
      : { tenantId: "main", clientId: "main-client" },
});
```

::: tip Access control is unaffected
The static `controlPlaneTenantId` is still used by the tenants management
API to validate cross-tenant access. Only inheritance lookups (connection
secrets, shared hooks, `is_system` resource server scopes, email
providers) consult the resolver.
:::

### Per-Tenant Sync Mode (`config_sync`)

Each tenant has a `config_sync` setting:

| Value                                        | Behaviour                                                                                                                                                                         |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inherit-on-read` (default, also when unset) | The control plane's connections, hooks, email provider, system API scopes, branding, theme and universal login template are merged in at request time, as described on this page. |
| `synced`                                     | Only the tenant's **own database** is read. Nothing is merged from the control plane at request time.                                                                             |

`synced` is for tenants whose config has been copied into their own database
(see [syncing a resolved parent chain](./control-plane-defaults.md#syncing-a-resolved-parent-chain)),
for example a tenant that moves to Workers for Platforms and can no longer read
the control plane's database per request. The mode applies everywhere read-time
inheritance does: the auth and management adapters, client URL merging,
inherited actions and control-plane service tokens.

```bash
# With a control-plane token: switch a tenant to synced, and back.
curl -X PATCH https://auth.example.com/api/v2/tenants/settings \
  -H "authorization: Bearer $CONTROL_PLANE_TOKEN" \
  -H "tenant-id: tenant-1" -H "content-type: application/json" \
  -d '{"config_sync": "synced"}'
```

The admin UI exposes the same switch under **Settings → Advanced**.

- **Who can change it:** only a control-plane credential. A tenant's own admin
  sees the value, can send it back unchanged, but gets `403` when trying to
  change it, because flipping back to `inherit-on-read` turns read-time
  inheritance on again. In a deployment without a control plane the check is
  skipped. A tenant created with `config_sync` set keeps it only when the
  creator is a control-plane credential.
- **Rollback:** set it back to `inherit-on-read`. Nothing is written to the
  control plane by either mode, so its copy is untouched and inheritance resumes.
  The synced rows (`sy` ids) are left in the tenant and are not updated while
  it inherits on read; see
  [the runbook](./config-sync-migration.md#_5-watch-and-keep-the-rollback-window)
  for what that means.
- **Eventual consistency:** each isolate remembers a tenant's mode for 10
  seconds by default, and the instance that handles the change forgets it at
  once. Set `configSyncCacheTtlMs` on `initMultiTenant` to change it: lower is
  faster, at the cost of one more `tenants.get` per isolate and tenant per
  period. That is how long an isolate keeps the old _mode_, not how soon logins
  change: when the auth server runs with a cache, the client bundle (a tenant's
  client, connections and settings, read through the inheritance layer) is kept
  for 300 seconds and may be served stale for up to 600 more, and purging it on
  a tenant update is best effort (it cannot enumerate keys in the Cloudflare
  Cache API). Count on up to 15 minutes there, or purge the cache. If the lookup
  fails the tenant keeps inheriting; a failed lookup never breaks a request.
- **Before you flip:** make sure the tenant's database already holds what it
  used to inherit, and use [shadow mode](#shadow-mode-for-config-inheritance) to
  compare. The [runbook](./config-sync-migration.md) walks through it. `inherit: true` action stubs only resolve against the control plane
  while the tenant is `inherit-on-read`, and client URLs from the control
  plane's client are no longer merged in `synced` mode.
- Shadow mode skips `synced` tenants, since comparing them with read-time
  inheritance would only report differences.

### Shadow Mode for Config Inheritance

Tenant config inheritance (parent tenants and per-row `scope`, `override` and
`enforce`) is being introduced step by step. Shadow mode lets you see how the new
parent-chain resolver would differ from the runtime fallback described on this
page, before anything depends on it.

```typescript
initMultiTenant({
  dataAdapter,
  controlPlane: { tenantId: "main", clientId: "default" },
  inheritanceShadow: true, // or { sample: 0.1, intervalMs: 60_000 }
});
```

When enabled, wrapped reads also start a background comparison per tenant. The
resolver walks `parent_tenant_id` (a tenant without a parent uses the control
plane as its implicit parent), merges the chain, and compares the result with
what this adapter returns. Differences are written to the tenant's logs with
type `cfgdiff`:

```
GET /api/v2/logs?q=type:cfgdiff
```

- The comparison never changes a response, and failures are swallowed.
- Each log has the entity, key, kind (`missing`, `extra`, `changed`) and the
  names of the differing fields. Secret values are never logged.
- Rows the new model would copy into a tenant but the fallback only overlays are
  `expected` and are skipped unless `includeExpected: true`.
- Comparisons are limited to one per tenant per `intervalMs` (default 60 s) and
  repeated differences are logged once per hour.

#### In a tenant worker

A tenant with its own worker and database reads the control-plane rows that were
projected into its own database, so the comparison can run there too. Pass
`inheritanceShadow` to `createWfpTenantApp`:

```typescript
createWfpTenantApp({
  createDataAdapter: (env) => createAdapters(drizzle(env.AUTH_DB)),
  inheritanceShadow: true, // or { sample: 0.1, intervalMs: 60_000 }
});
```

It runs after the response has been built, under `ctx.waitUntil`, so a Worker
keeps it alive and the request never waits for it. Calls to `/internal/*` (the
control plane's own pushes) are not compared.

The worker only holds the tenant's own row and the control-plane rows projected
into its database, so it compares against those. If the tenant's row names a
parent that this database lacks, the comparison is skipped rather than reporting
rows as missing that the full chain would supply. A tenant under an intermediate
parent is checked in full by _Verify_ on the control plane, which resolves the
whole chain. The `cfgdiff` logs are written to
the tenant's own logs, which the control plane reads through the usual logs API
for that tenant.

## Migration from `withMainTenantFallback`

Older versions of `authhero` exported `withMainTenantFallback`. It has been removed; use `withRuntimeFallback` from `@authhero/multi-tenancy` instead.

### Before (removed)

<!-- docs-imports-ignore -->

```typescript
import { withMainTenantFallback } from "authhero";

const adapters = withMainTenantFallback(baseAdapters, {
  mainTenantId: "main",
  mainClientId: "main-client",
});
```

### After (Current)

```typescript
import { withRuntimeFallback } from "@authhero/multi-tenancy";

const adapters = withRuntimeFallback(baseAdapters, {
  controlPlaneTenantId: "main", // renamed from mainTenantId
  controlPlaneClientId: "main-client", // renamed from mainClientId
});
```

The functionality is identical, only the naming has changed to better reflect the control plane/child tenant model.

## Best Practices

1. **Use for Sensitive Data**: Perfect for connection secrets, SMTP credentials, OAuth keys
2. **Combine with Entity Sync**: Use sync for resource servers/roles, fallback for secrets
3. **Document Overrides**: Clearly document which settings can be overridden by tenants
4. **Test Fallbacks**: Verify fallback behavior works as expected in development
5. **Monitor Usage**: Track which tenants use fallback vs custom configs

## Troubleshooting

### Fallbacks Not Working

Check that:

- `controlPlaneTenantId` and `controlPlaneClientId` are set correctly
- Control plane tenant/client exists in database
- Connection **strategies** match between control plane and child tenant (e.g., both use "google-oauth2")
- Adapter is properly wrapped before use

### Wrong Values Being Used

Remember:

- Tenant values **always override** control plane values
- Arrays are **merged** (both control plane and tenant values included)
- Null/empty tenant values don't trigger fallback - only missing properties do

## See Also

- [Entity Synchronization](./control-plane.md#entity-synchronization) - Sync resource servers and roles to child tenants
- [Control Plane](./control-plane.md) - Understanding the control plane model
