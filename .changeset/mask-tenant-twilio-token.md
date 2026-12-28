---
"authhero": patch
"@authhero/multi-tenancy": patch
"@authhero/admin": patch
---

Stop returning and logging the tenant setting `mfa.twilio.auth_token` in clear text.

- Every tenant the Management API returns has `********` in its place, as the Guardian Twilio endpoint already did. Code that read the token from `GET /tenants/settings` or `GET /tenants` no longer gets it.
- A tenant write that leaves the token out, blank or as `********` keeps the stored one, so saving a whole tenant record back is safe.
- Audit events redact `auth_token`, and `twilio_token` as well.
- The admin UI shows the masked token as an empty field with a "Leave blank to keep the current value" hint.
