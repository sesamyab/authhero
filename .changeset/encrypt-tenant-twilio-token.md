---
"authhero": patch
---

Encrypt the tenant setting `mfa.twilio.auth_token` at rest when the encrypted data adapter is used. Tokens already stored in plain text stay readable and are encrypted the next time the tenant's MFA settings are saved.
