---
"authhero": patch
"@authhero/admin": patch
---

Require dedicated tenant-data permissions for backups and restores. Existing tenants must register and grant `read:tenant_data` to backup operators and `create:tenant_data` to restore operators before they obtain new tokens.

Exports redact stored credentials by default. To preserve them in a backup, grant `read:tenant_data_credentials` and set `include_credentials=true`, or select **Include tenant credentials** in the admin app. Password hashes keep their separate opt-in and permissions.
