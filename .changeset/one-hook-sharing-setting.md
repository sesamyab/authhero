---
"@authhero/multi-tenancy": minor
"@authhero/cloudflare-adapter": minor
"@authhero/admin": minor
"authhero": patch
"@authhero/adapter-interfaces": patch
---

One setting decides whether a control plane hook runs for tenants: its `scope`. Tenants that inherit at read time now use the same rule as synced tenants. `metadata.inheritable` is only read when `scope` is not set, so hooks without a scope behave as before.

**Behaviour change for tenants that inherit at read time:**

- Hooks with `scope` `shared` or `platform` that don't have `metadata.inheritable: true` **start** running.
- Hooks with `scope: "local"` and `metadata.inheritable: true` **stop** running.

List both groups before you upgrade with the read-only script in the docs, under "Who Runs a Control Plane Hook" on the runtime fallback page.

- Platform hooks inherited at read time are hidden from the tenant's management API, as synced ones are, and so are their execution records.
- The admin has one control for this, "Who runs it", when creating and editing a hook. The separate "Inheritable" checkbox is gone.
