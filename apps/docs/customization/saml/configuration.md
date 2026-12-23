---
title: SAML Configuration
description: Configure SAML signing in AuthHero with LocalSamlSigner or a custom signer, on Node.js and Cloudflare Workers.
---

# SAML Configuration

## Signing

AuthHero signs the SAML responses it sends to service providers with the `SamlSigner` passed to `init()`:

```typescript
import { init } from "authhero";
import { LocalSamlSigner } from "@authhero/saml/local-signer";

const app = init({
  dataAdapter,
  samlSigner: new LocalSamlSigner(),
});
```

`LocalSamlSigner` signs in-process with the `xml-crypto` library, using the tenant's own SAML certificate.

::: warning Needs node:crypto
`LocalSamlSigner` runs on Node.js and on Cloudflare Workers with the `nodejs_compat` compatibility flag (all `create-authhero` Workers templates set it), but not on runtimes without `node:crypto`. Write a [custom signer](./custom-signers.md) for those.
:::

### What is signed

`LocalSamlSigner` signs the assertion, not the `Response` element around it. Most service providers accept that. One that requires a signature on the `Response` itself needs a [custom signer](./custom-signers.md).

Logout responses (`LogoutResponse`) are sent unsigned, whichever signer is used.

### Without a signer

There is no default signer and no unsigned mode. Without `samlSigner`, SAML logins fail, and the tenant log gets a failed login entry with the reason (`No SAML signer configured`). Other logins are not affected, so a deployment that doesn't use the `samlp` addon needs no signer.

The `SAML_SIGN_URL` environment variable is no longer read. See [Removal of HTTP signing](/auth0-comparison/saml-migration#removal-of-http-signing).

## Applications (AuthHero as Identity Provider)

An application with the `samlp` addon receives signed assertions from AuthHero. Give the service provider:

| Setting                | Value                                                                   |
| ---------------------- | ----------------------------------------------------------------------- |
| SSO URL                | `https://{auth-domain}/samlp/{client_id}` (HTTP-Redirect and HTTP-POST) |
| Single logout URL      | `https://{auth-domain}/samlp/{client_id}/logout`                        |
| IdP metadata           | `https://{auth-domain}/samlp/metadata/{client_id}`                      |
| IdP entity ID / Issuer | `addons.samlp.issuer`, else the deployment's `ISSUER`                   |

`{auth-domain}` is the tenant's own host (see [Tenant hosts and generated links](/deployment/tenant-hosts)); the metadata publishes it. The shared host serves the same endpoints.

The entity ID is part of the SP's trust configuration, so it is pinned per application. An application that gets the `samlp` addon through the Management API has `addons.samlp.issuer` set once to the tenant's issuer URL (its custom domain, else its subdomain, else `ISSUER`). Applications configured before `addons.samlp.issuer` existed have none and keep using `ISSUER`. Set it explicitly to choose another value, but don't change it for a live integration.

The `AssertionConsumerServiceURL` of every `AuthnRequest` must be one of the application's callback URLs.

Addon settings (`addons.samlp`):

| Setting                   | Description                                                                                                                                                 |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audience`                | Audience of the assertion. Defaults to the client id.                                                                                                       |
| `issuer`                  | The IdP entity ID: metadata `entityID` and assertion `Issuer`. Set automatically when the addon is first configured; see above.                             |
| `signingCert`             | The SP's certificate (PEM). When set, `AuthnRequest`s and `LogoutRequest`s must be signed with it, as in Auth0. HTTP-POST signatures need a `samlVerifier`. |
| `require_signed_requests` | Refuse unsigned requests. Without `signingCert` every request is refused, since nothing can be verified.                                                    |
| `logout.callback`         | Where the `LogoutResponse` is sent.                                                                                                                         |

## Signature Verification (SAML Connections)

[SAML connections](./connections.md), where AuthHero is the service provider, verify the signature of every response from the identity provider. Verification is pluggable like signing:

```typescript
import { init } from "authhero";
import { LocalSamlVerifier } from "@authhero/saml/local-verifier";

const app = init({
  dataAdapter,
  samlVerifier: new LocalSamlVerifier(),
});
```

`LocalSamlVerifier` uses `xml-crypto` and has the same runtime requirements as `LocalSamlSigner`; it loads xml-crypto on the first SAML login, not at startup. To verify some other way, implement `SamlSignatureVerifier`:

```typescript
import type { SamlSignatureVerifier } from "authhero";

class MyVerifier implements SamlSignatureVerifier {
  // Return the canonical XML of every element covered by a valid signature,
  // [] when the message is unsigned, and throw when a signature is invalid.
  // Trust only `certificates`, never a certificate inside the message.
  async verifySignedReferences(xml: string, certificates: string[]) {
    // ...
  }
}
```

Without a verifier, SAML connections reject every response.

## Custom Signer Implementation

You can implement custom signing logic by implementing the `SamlSigner` interface:

```typescript
import type { SamlSigner } from "authhero";

class MyCustomSigner implements SamlSigner {
  async signSAML(
    xmlContent: string,
    privateKey: string,
    publicCert: string,
  ): Promise<string> {
    // Your custom signing implementation
    const signedXml = await yourSigningLogic(
      xmlContent,
      privateKey,
      publicCert,
    );
    return signedXml;
  }
}

const app = init({
  dataAdapter,
  samlSigner: new MyCustomSigner(),
});
```

See [Custom Signers](./custom-signers.md) for detailed examples.

## Bundle Size

`xml-crypto` and its dependencies add about 190 KB minified (50 KB gzipped) to a bundle. `authhero` only imports `@authhero/saml/core`, which doesn't contain them, so a deployment without SAML doesn't pay for them. Importing `LocalSamlSigner` or `LocalSamlVerifier` adds them; both together add them once. They are loaded on the first SAML login, not at startup.

## Environment Variables Reference

| Variable            | Description                             | Required |
| ------------------- | --------------------------------------- | -------- |
| `ORGANIZATION_NAME` | Organization name for SAML certificates | No       |
| `AUTH_URL`          | Base URL for authentication endpoints   | Yes      |
| `ISSUER`            | Issuer identifier for SAML assertions   | Yes      |

`ORGANIZATION_NAME` only supplies the certificate subject (`CN=…`) when a key is minted. It is optional: the name falls back through `ORGANIZATION_NAME` → the tenant id (for a tenant-scoped key) → the literal `authhero`. Setting it is still recommended, because the subject is what an administrator on the service-provider side sees when they inspect the certificate you send them.

## Certificate lifecycle

SAML certificates are managed through the Management API's signing-key routes with `?type=saml_encryption`. That query parameter selects the key bucket; every route defaults to `jwt_signing`, so it must be passed explicitly for SAML.

SAML keys are **always tenant-scoped**, whatever the deployment's `signingKeyMode` is. A tenant's own certificate is preferred for signing, and the shared control-plane certificate is used only as a fallback while a tenant key is being provisioned. This is deliberate: each certificate is published in that tenant's IdP metadata and pinned by that tenant's service providers, so a shared certificate could not be rotated without forcing every unrelated tenant's SPs to re-trust at the same moment. A control-plane certificate that a tenant merely inherits comes back flagged `inherited: true` and the mutating routes refuse it.

The default validity for a SAML certificate is **five years** (JWT signing keys default to one year). Every route below accepts `validity_days` (1–3650) to override it.

### Inspecting

```http
GET /api/v2/keys/signing?type=saml_encryption
GET /api/v2/keys/signing/{kid}?type=saml_encryption
```

Requires `read:signing_keys`. Private key material is never returned. Each entry carries `expires_at` and `expired` read off the certificate itself, `current` for the key that is actually signing, `next` for a staged key, and `inherited` for a key the tenant does not own.

### Rotating

```http
POST /api/v2/keys/signing/rotate?type=saml_encryption&activate_in_days=7&grace_days=7
```

Requires `create:signing_keys`. Rotation mints a **new key pair**, so the `kid` and the public key change.

- `activate_in_days` (default `0`) — publish the new certificate now but only start signing with it after this many days. This is the mechanism that makes a zero-downtime rotation possible for SAML: a service provider cannot discover a new certificate on its own, so the new `KeyDescriptor` is published in `/samlp/metadata/{client_id}` **immediately** while the outgoing key keeps signing, giving you a window to deliver the new certificate out-of-band. Doing it the other way round breaks every login in between. The admin console defaults to 7 days for SAML.
- `grace_days` (default `1`) — how long the outgoing certificate stays valid. The clock runs from **activation**, not from now, so a staged rotation cannot retire the old key before the new one takes over. During the grace period both certificates appear in the metadata, so an SP will accept assertions from either.

### Renewing

```http
POST /api/v2/keys/signing/{kid}/renew?type=saml_encryption
```

Requires `create:signing_keys`. Renewal re-issues the certificate over the **existing key pair**: the public key is unchanged, so the `kid` and the signature-verification path stay the same and only the certificate's validity window moves.

This is the escape hatch for a service provider that pins the certificate bytes and cannot be updated on your schedule. An SP that trusts the public key or the `kid` needs to do nothing at all; only an SP comparing the certificate itself has to be handed the re-issued one. Prefer `rotate` when you can — renewal keeps the same key material, so it does not help if that material is what you are trying to replace.

### Revoking

```http
PUT /api/v2/keys/signing/{kid}/revoke?type=saml_encryption
```

Requires `update:signing_keys`. Revokes the key immediately and mints a replacement in the same scope. There is no staging window, so an SP that pins the certificate will fail until it has the replacement — use `rotate` with `activate_in_days` unless you are responding to a compromise.

### Admin console

All of the above is available in the admin console under **Signing Keys → SAML**, including the certificate in the form an SP needs and a rotation dialog pre-filled with the SAML defaults.

## Examples

### Cloudflare Workers

Set `compatibility_flags = ["nodejs_compat"]` in `wrangler.toml`.

```typescript
import { init } from "authhero";
import { LocalSamlSigner } from "@authhero/saml/local-signer";
import { drizzle } from "drizzle-orm/d1";
import createAdapters from "@authhero/drizzle";
import * as schema from "@authhero/drizzle/schema/sqlite";

export default {
  async fetch(request: Request, env: Env) {
    const dataAdapter = createAdapters(drizzle(env.AUTH_DB, { schema }));

    const { app } = init({ dataAdapter, samlSigner: new LocalSamlSigner() });

    return app.fetch(request, env);
  },
};
```

### Node.js Deployment

```typescript
import { init } from "authhero";
import { LocalSamlSigner } from "@authhero/saml/local-signer";
import createAdapters from "@authhero/drizzle";

const dataAdapter = createAdapters(db);

const { app } = init({
  dataAdapter,
  samlSigner: new LocalSamlSigner(),
});

serve({ fetch: app.fetch, port: 3000 });
```
