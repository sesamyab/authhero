---
"authhero": major
---

Remove HTTP-based SAML signing, and refuse SAML logins when no signer is configured.

Removed: the `HttpSamlSigner` export and the `SAML_SIGN_URL` binding, including the automatic fallback to it.

**Breaking:** applications with the `samlp` addon now need a `samlSigner`. Without one the login fails, with the reason in a failed login entry in the tenant log. Before, the response was sent unsigned when neither `samlSigner` nor `SAML_SIGN_URL` was set. A leftover `SAML_SIGN_URL` is ignored.

To migrate, sign in-process:

```ts
import { LocalSamlSigner } from "@authhero/saml/local-signer";

init({ dataAdapter, samlSigner: new LocalSamlSigner() });
```

`LocalSamlSigner` runs on Node.js and on Cloudflare Workers with the `nodejs_compat` flag. Deployments without SAML applications need no change.
