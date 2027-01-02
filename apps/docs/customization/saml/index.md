---
title: SAML Package
description: SAML authentication for AuthHero with support for request parsing, response generation, metadata, and in-process or custom signing on Node.js and Cloudflare Workers.
---

# @authhero/saml

The `@authhero/saml` package provides SAML 2.0 for AuthHero, in both directions:

- **AuthHero as identity provider**: the `samlp` addon on an application issues signed assertions to a SAML service provider.
- **AuthHero as service provider**: a `samlp` [connection](./connections.md) signs users in through an upstream SAML identity provider such as Okta, Microsoft Entra ID or ADFS.

It runs on Node.js and on Cloudflare Workers with the `nodejs_compat` compatibility flag.

## Features

- 🔐 **SAML Request Parsing** - Parse and validate SAML authentication requests
- ✍️ **SAML Response Generation** - Create signed SAML responses
- 📄 **SAML Metadata** - Generate IdP and SP metadata, parse IdP metadata
- 🔁 **SAML Connections** - AuthnRequests and signed response validation for upstream identity providers
- 🔌 **Pluggable Signing** - Sign in-process with xml-crypto, or bring your own signer
- 🌍 **Workers Compatible** - Signing and verification run on Cloudflare Workers with `nodejs_compat`
- 📦 **Tree-shakeable** - Multiple entry points for optimal bundle size

## Installation

```bash
npm install @authhero/saml
# or
pnpm add @authhero/saml
# or
yarn add @authhero/saml
```

## Quick Start

### Signing SAML Responses

Required for applications with the `samlp` addon. Without a signer their logins are refused.

```typescript
import { init } from "authhero";
import { LocalSamlSigner } from "@authhero/saml/local-signer";

const app = init({
  dataAdapter,
  samlSigner: new LocalSamlSigner(),
});
```

### Enabling SAML Connections

```typescript
import { init } from "authhero";
import { LocalSamlVerifier } from "@authhero/saml/local-verifier";

const app = init({
  dataAdapter,
  samlVerifier: new LocalSamlVerifier(),
});
```

## Documentation

- [SAML Connections](./connections.md) - Sign users in through an upstream SAML identity provider
- [Configuration](./configuration.md) - Configuration options and usage
- [Certificate lifecycle](./configuration.md#certificate-lifecycle) - Rotating, renewing and revoking SAML certificates
- [API Reference](./api-reference.md) - Complete API documentation
- [Custom Signers](./custom-signers.md) - Implementing custom signing logic

## Package Structure

- **`@authhero/saml`** - Full package
- **`@authhero/saml/core`** - Everything except the local signer and verifier, without xml-crypto
- **`@authhero/saml/local-signer`** - Only `LocalSamlSigner`
- **`@authhero/saml/local-verifier`** - Only `LocalSamlVerifier`

`xml-crypto` and its dependencies add about 190 KB minified (50 KB gzipped) to a bundle. `authhero` only imports `@authhero/saml/core`, so a deployment pays for them only when it imports the signer or the verifier. See [Bundle size](./configuration.md#bundle-size).

## Related Packages

- [authhero](/architecture/authhero-package) - Core authentication library
- [Database Adapters](/architecture/adapters) - Database adapter interfaces
