---
"@authhero/multi-tenancy": patch
---

The synced-entity guard no longer applies to the control plane tenant itself. A control-plane connection or role carrying `is_system: true` could not be edited on the very tenant that owns it (403 "This connection is a system resource and cannot be modified"). `createProtectSyncedMiddleware` takes an optional `controlPlaneTenantId`, which `initMultiTenant` now passes.
