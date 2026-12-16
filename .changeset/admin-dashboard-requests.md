---
"@authhero/admin": patch
---

The dashboard makes fewer and lighter requests: its cards share one request for the tenant settings, clients and custom domains (cached on revisit), recent activity and the getting-started login check no longer ask the server to count every log, and each stat card shows as soon as its own data arrives.
