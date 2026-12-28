---
"authhero": patch
"@authhero/multi-tenancy": patch
"@authhero/admin": patch
---

Stop returning and logging the tenant setting `mfa.twilio.auth_token` in clear text.

- The tenant endpoints return `********` in its place, as the Guardian Twilio endpoint already did. A tenant export that includes credentials still contains the token. Code that read the token from `GET /tenants/settings` or `GET /tenants` no longer gets it.
- A tenant write that leaves the token out, blank or as `********` keeps the stored one, so saving a whole tenant record back is safe. The Guardian Twilio endpoint now trims the token too, so whitespace alone no longer replaces it.
- Audit events redact `auth_token`, and `twilio_token` as well.
- `@authhero/multi-tenancy` now requires `authhero` 10.8.1 or later as a peer.
- The admin UI shows the masked token as an empty field with a "Leave blank to keep the current value" hint.
