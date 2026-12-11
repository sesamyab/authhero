---
"authhero": minor
"@authhero/multi-tenancy": minor
"create-authhero": minor
---

Add `syncManagementApi`, which brings the Management API of an existing installation up to date after an upgrade.

New Management API scopes never reached installations that already existed: `seed()` skipped the resource server and the admin role when they were there, so new endpoints answered `Insufficient scope`. Call the sync right after the database migrations:

```ts
await migrateToLatest(db);
await syncManagementApi(createAdapters(db), { tenantId: "control_plane" });
```

It adds missing scopes to the `urn:authhero:management` resource server and grants the new ones to the `Tenant Admin` role. Nothing is removed, sensitive scopes are reported instead of granted, and a permission that was removed from the role is not granted again. Running it again changes nothing. Users have to log in again to get the new permissions.

- `seed()` runs the sync when the Management API already exists.
- Creating a tenant no longer gives an existing `Tenant Admin` role every management scope. It runs the same sync, so sensitive scopes and scopes you removed stay off the role. Granting the self-service `Tenant Creator` role runs the sync too, instead of adding only its own three scopes to the Management API.
- `create-authhero`: the `local` template's `migrate` script includes the sync, and the Cloudflare templates have `sync:local` and `sync:remote`. The seed helper waits for wrangler to report its URL before it seeds, and `seed:remote` uses `wrangler.local.toml`.
