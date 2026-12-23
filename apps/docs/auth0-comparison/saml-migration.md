---
title: SAML Migration Guide
description: Move from HTTP signing (SAML_SIGN_URL, HttpSamlSigner) to in-process signing with LocalSamlSigner on Node.js or Cloudflare Workers.
---

# SAML Migration Guide

This guide covers the removal of HTTP signing and the move of SAML code to the `@authhero/saml` package.

## Removal of HTTP signing

`authhero` 11.0.0 and `@authhero/saml` 0.9.0 remove signing through an external HTTP service:

- `HttpSamlSigner` is no longer exported from `authhero`, `@authhero/saml` or `@authhero/saml/core`.
- The `SAML_SIGN_URL` environment variable is no longer read.
- SAML logins without a `samlSigner` are refused. Earlier versions sent an **unsigned** response when neither `samlSigner` nor `SAML_SIGN_URL` was set.

This affects applications with the `samlp` addon, and code that calls `createSamlResponse` itself (see [Direct Package Usage](#direct-package-usage)). If you have neither, there is nothing to do.

To upgrade:

1. Pass `LocalSamlSigner` to `init()`:

   ```typescript
   import { init } from "authhero";
   import { LocalSamlSigner } from "@authhero/saml/local-signer";

   const app = init({
     dataAdapter,
     samlSigner: new LocalSamlSigner(),
   });
   ```

2. On Cloudflare Workers, set the `nodejs_compat` compatibility flag.
3. Add `@authhero/saml` to your own dependencies if your package manager doesn't hoist it, and make sure its optional dependency `xml-crypto` is installed.
4. Remove `SAML_SIGN_URL` from your environment. It is ignored, and there is no warning about it at startup.
5. Sign in to one SAML application.

The signing key, certificate and entity ID don't change, so service providers need no update. You can make this change before upgrading: `samlSigner` already takes priority over `SAML_SIGN_URL` in earlier versions.

The Docker image and projects created with `create-authhero` from 0.56.0 pass `LocalSamlSigner` already. Older projects need step 1.

If you have to keep signing outside the process, implement [`SamlSigner`](/customization/saml/custom-signers).

## Direct Package Usage

If you were importing SAML utilities directly, update imports:

### Before

<!-- docs-imports-ignore -->

```typescript
import { createSamlResponse } from "authhero";
```

### After

```typescript
import { createSamlResponse } from "@authhero/saml";
```

From `@authhero/saml` 0.9.0, pass `createSamlResponse` both a `signature` (key and certificate) and a signer, or neither. Only one of them now throws; earlier versions returned unsigned XML. This applies even if you have no applications with the `samlp` addon.

## TypeScript Types

SAML types are now exported from both packages:

```typescript
// From main package (recommended)
import type { SamlSigner } from "authhero";

// Or from SAML package directly
import type { SamlSigner, SAMLResponseJSON } from "@authhero/saml";
```

## Testing

### Mock Signer for Tests

```typescript
import type { SamlSigner } from "authhero";

class MockSigner implements SamlSigner {
  async signSAML(xmlContent: string): Promise<string> {
    return xmlContent; // Return unsigned for tests
  }
}

// In tests
const app = init({
  dataAdapter: mockAdapter,
  samlSigner: new MockSigner(),
});
```

## Troubleshooting

### "Cannot find module '@authhero/saml'"

The `@authhero/saml` package is installed automatically as a dependency of `authhero`. If you see this error:

```bash
pnpm install authhero
# or
npm install authhero
```

### SAML logins fail with "SAML login is not available"

The tenant log has the reason, "No SAML signer configured". No `samlSigner` was passed to `init()`. See [Removal of HTTP signing](#removal-of-http-signing).

### "Failed to sign SAML locally"

`LocalSamlSigner` reports every signing failure this way. The cause is at the end of the message, after `Error:`:

- A module could not be loaded: install `xml-crypto`, and on Cloudflare Workers set the `nodejs_compat` compatibility flag.
- Anything else, such as an error about the key: check that the private key and certificate are valid PEM. Installing `xml-crypto` doesn't help here.

## Getting Help

- [SAML Package Documentation](/customization/saml/)
- [SAML Configuration Guide](/customization/saml/configuration)
- [Custom Signers Guide](/customization/saml/custom-signers)
- [GitHub Issues](https://github.com/markusahlstrand/authhero/issues)
