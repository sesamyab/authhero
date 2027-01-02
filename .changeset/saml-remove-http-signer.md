---
"@authhero/saml": minor
---

**Breaking:** remove `HttpSamlSigner` from `@authhero/saml` and `@authhero/saml/core`. Use `LocalSamlSigner` from `@authhero/saml/local-signer`, or implement `SamlSigner`.

`createSamlResponse` now throws when it gets a `signature` key without a signer, or a signer without a key. Before, it returned an unsigned response.
