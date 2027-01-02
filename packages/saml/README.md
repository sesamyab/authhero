# @authhero/saml

SAML utilities for AuthHero, including SAML request/response parsing, metadata generation, and signing capabilities.

## Features

- Parse SAML requests
- Generate SAML metadata
- Create SAML responses
- In-process signing with xml-crypto (Node.js, and Cloudflare Workers with `nodejs_compat`)
- Pluggable signing through the `SamlSigner` interface

## Installation

```bash
npm install @authhero/saml
```

`LocalSamlSigner` and `LocalSamlVerifier` use xml-crypto and @xmldom/xmldom, which are optional dependencies. If your package manager skips those, install them yourself:

```bash
npm install xml-crypto @xmldom/xmldom
```

## Import Paths

| Import path                     | Contains                                        | xml-crypto |
| ------------------------------- | ----------------------------------------------- | ---------- |
| `@authhero/saml`                | Everything                                      | Yes        |
| `@authhero/saml/core`           | Everything except the local signer and verifier | No         |
| `@authhero/saml/local-signer`   | `LocalSamlSigner`                               | Yes        |
| `@authhero/saml/local-verifier` | `LocalSamlVerifier`                             | Yes        |

xml-crypto adds about 190 KB minified (50 KB gzipped) to a bundle. See [BUNDLE_COMPARISON.md](./BUNDLE_COMPARISON.md).

## Usage Examples

### Signing a Response

`LocalSamlSigner` runs on Node.js and on Cloudflare Workers with the `nodejs_compat` flag.

```typescript
import { createSamlResponse } from "@authhero/saml/core";
import { LocalSamlSigner } from "@authhero/saml/local-signer";

const response = await createSamlResponse(
  {
    issuer: "https://example.com",
    audience: "urn:example:audience",
    destination: "https://sp.example.com/acs",
    inResponseTo: "request-id",
    userId: "user-123",
    email: "user@example.com",
    sessionIndex: "session-123",
    signature: {
      privateKeyPem: "-----BEGIN PRIVATE KEY-----...",
      cert: "-----BEGIN CERTIFICATE-----...",
      kid: "key-id",
    },
  },
  new LocalSamlSigner(),
);
```

Pass both `signature` and a signer. Passing only one of them throws; leaving out both returns an unsigned response, which service providers should reject.

### Custom Signer Implementation

```typescript
import { SamlSigner } from "@authhero/saml";

class CustomSamlSigner implements SamlSigner {
  async signSAML(
    xmlContent: string,
    privateKey: string,
    publicCert: string,
  ): Promise<string> {
    // Your custom signing logic
    return signedXml;
  }
}
```

## License

Dual-licensed under AGPL-3.0-only or a commercial license. See
[LICENSING.md](https://github.com/sesamyab/authhero/blob/main/LICENSING.md).
