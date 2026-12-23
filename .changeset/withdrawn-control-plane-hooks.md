---
"@authhero/multi-tenancy": minor
---

A control plane hook that is deleted or no longer shared now stops running in tenants with their own database. Until now the defaults sync only added and updated rows, so the copy kept running, with its stored secrets.

After a sync that wrote every hook and its code, the copies the control plane no longer sends are disabled and removed, together with the actions and hook code only they ran. Code is also removed when its action was deleted under the hook, or when the hook moved to other code. The result has a new `withdrawnHooks` field with the counts, or the reason nothing was removed.

Copies are removed only when the payload carries the new `hookSet`, which lists the shared hooks and code and says when they were read. A payload from an older control plane, one without hooks, or one that does not match its `hookSet` removes nothing. The hooks of a payload older than the last one applied are ignored. The time is stored in `config_synced_at` of the control plane's row in the tenant's database.

The tenant's own rows are not touched, and no other entity is removed.

To get the effect, upgrade both the control plane and the tenant workers, in any order, and run the defaults sync once for each tenant. The target of a defaults sync must be the tenant's own database, never the control plane's.
