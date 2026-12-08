---
"authhero": patch
---

Propagate email verification to the primary user of a linked account. When a passwordless or username/password identity with a verified email is linked to a primary with the same, unverified address — or such a linked identity gets verified later — the primary's `email_verified` is set to `true`, so tokens and `/userinfo` (which read the primary) reflect the verification.
