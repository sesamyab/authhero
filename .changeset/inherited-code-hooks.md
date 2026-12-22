---
"authhero": patch
"@authhero/multi-tenancy": patch
"@authhero/adapter-interfaces": minor
---

Code hooks that a tenant inherits from the control plane at read time now run. Their code and secrets were looked up in the tenant itself, where they don't exist, so the hook was listed but did nothing.

- The code and secrets of an inherited hook are loaded from the control plane, for every trigger. The event, the API calls, the logs and the execution record stay in the tenant. A tenant's own hook can only run the tenant's own code, whatever `code_id` it is created with.
- User writes made through the management API run inherited code hooks as well.
- The control-plane defaults projection copies the actions and hook code that inheritable hooks run into a Workers for Platforms tenant's database, with their secrets encrypted under the control-plane key. Sync the defaults again to bring them to tenants that already exist.

Before you upgrade, check which code hooks on the control plane have `metadata.inheritable: true`: they start running for every tenant that inherits at read time.
