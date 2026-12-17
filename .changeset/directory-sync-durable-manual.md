---
"authhero": minor
"@authhero/adapter-interfaces": minor
"@authhero/cloudflare-adapter": minor
---

"Synchronize now" on a directory provisioning can run a large directory to the end. When the tenant operations executor lists the new `directory-sync` kind, the request enqueues a `directory-sync` operation instead of doing one 10-second slice itself. The engine runs that operation with `runDirectorySyncOperation`, one slice per step, until the sync is no longer pending. It shares the sync's lease with the scheduled `runDirectorySync`, so both can run, and it waits with `step.sleep` while another run holds the sync. Deployments whose executor doesn't list the kind, and requests whose enqueue fails, keep today's behaviour: one slice in the request and the rest by the scheduled job.

The Cloudflare Workflows executor and `reconcileTenantOperations` support `directory-sync`. `POST /tenants/{id}/operations` refuses it with `400`, because a sync is requested on its connection.
