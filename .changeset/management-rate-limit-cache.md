---
"authhero": patch
---

Management API rate limits: keep a tenant's tier in memory for a minute, and log when a tenant reaches its limit.

- Most requests no longer read the tenant to find its tier. A tier change can take up to a minute to apply. This needs an app that is built once per isolate, not once per request.
- A tenant over its limit gets an `api_limit` log entry, about once a minute.
