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

**Behaviour change for synced tenants:** a shared hook now brings the action it runs, also when the action itself is not shared. Such hooks **start** running with the next sync. Before, the hook was copied without its action and did nothing, or denied logins if it was set to `fail_closed`.

- The copied action only runs. It is hidden from the tenant's management API, its secrets are copied as stored, and a pruning sync removes it when no shared hook uses it any more. An action you shared yourself keeps its own scope.
- If the tenant has an action with the same name, the hook still runs the control plane's code and the tenant's action is not touched.
- With a synced tenant in the middle of a chain of tenants, a hook reaches the tenants below it once instead of twice.
- For tenants with their own database, upgrade the tenant workers before the control plane.

List the hooks in all these groups before you upgrade with the read-only script in the docs, under "Who Runs a Control Plane Hook" on the runtime fallback page.

- Platform hooks inherited at read time are hidden from the tenant's management API, as synced ones are, and so are the results of actions the tenant can't see. Execution records keep the tenant's own results, where before a record with a platform action in it was not found at all. Whether a result is hidden is stored when the action runs, so it stays hidden after the hook is removed.
- If a sync can't write the code of a hook, the hook keeps the code it had, and a new hook is not created until its code is there.
- The admin has one control for this, "Who runs it", when creating and editing a hook. The separate "Inheritable" checkbox is gone.
