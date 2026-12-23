---
"@authhero/multi-tenancy": minor
---

The defaults sync now removes the copies of control plane hooks that were deleted or are no longer shared. Until now it only added and updated rows, so in a tenant with its own database such a hook kept running, with its stored secrets.

This covers the copies the defaults sync wrote. A tenant that also ran "Sync config" (`sync-defaults` with a resolved parent chain) has a second copy of the hook under its own id. That copy keeps running, with its secrets, until you run "Sync config" with "Remove unshared" (`prune`) for the tenant.

After a sync that wrote every hook and its code, the copies the control plane no longer sends are disabled and removed, together with the actions and hook code only they ran. Code is also removed when its action was deleted under the hook, or when the hook moved to other code. The result has a new `withdrawnHooks` field with the counts, or the reason nothing was removed.

Copies are removed only when the payload carries the new `hookSet`, which lists the shared hooks and code and says when they were read. A payload from an older control plane, one without hooks, or one that does not match its `hookSet` removes nothing. The hooks of a payload older than the last one applied are ignored, and an older sync that is still running stops when a newer one starts. The time is stored in `config_synced_at` of the control plane's row in the tenant's database.

The tenant's own rows are not touched, and no other entity is removed.

To get the effect, upgrade both the control plane and the tenant workers, in any order, and run the defaults sync once for each tenant. For tenants that also ran "Sync config", run that with "Remove unshared" as well. The target of a defaults sync must be the tenant's own database, never the control plane's.
