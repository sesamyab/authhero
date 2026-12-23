# SAML Signing Configuration

AuthHero signs the SAML login responses it sends to service providers (applications with the `samlp` addon) with the signer passed to `init()`:

```typescript
import { init } from "authhero";
import { LocalSamlSigner } from "@authhero/saml/local-signer";

const app = init({
  dataAdapter,
  samlSigner: new LocalSamlSigner(),
});
```

`LocalSamlSigner` signs in-process with `xml-crypto`. It runs on Node.js and on Cloudflare Workers with the `nodejs_compat` compatibility flag. The key and certificate are the tenant's own SAML signing key.

## What is signed

`LocalSamlSigner` signs the assertion, not the `Response` element around it. Most service providers accept that. One that requires a signature on the `Response` itself needs a [custom signer](#custom-signer).

Logout responses (`LogoutResponse`) are sent unsigned, whichever signer is used.

## Without a signer

There is no default signer and no unsigned mode. Without `samlSigner`, SAML logins fail, and the tenant log gets a failed login entry with the reason (`No SAML signer configured`). Everything else keeps working, so a deployment that doesn't use SAML needs no signer.

The `SAML_SIGN_URL` environment variable and `HttpSamlSigner` were removed in `authhero` 11.0.0. See the [migration note](https://authhero.net/auth0-comparison/saml-migration#removal-of-http-signing).

## Custom signer

To sign some other way, for example with a key held in a KMS, implement `SamlSigner`:

```typescript
import type { SamlSigner } from "authhero";

class MyCustomSigner implements SamlSigner {
  async signSAML(
    xmlContent: string,
    privateKey: string,
    publicCert: string,
  ): Promise<string> {
    // Return the signed XML
  }
}
```

## Bundle size

`authhero` only imports `@authhero/saml/core`, which contains no `xml-crypto`. Importing `LocalSamlSigner` adds `xml-crypto` and its dependencies: about 190 KB minified (50 KB gzipped).
