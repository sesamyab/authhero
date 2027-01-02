# @authhero/saml

## 0.8.7

### Patch Changes

- 558220c: Add descriptions and keywords to the npm packages, and point links at `www.authhero.net` and `docs.authhero.net`. The READMEs of the AGPL-3.0 packages no longer say MIT.
- Updated dependencies [00a22b0]
- Updated dependencies [5ce38e2]
- Updated dependencies [39d1bf9]
- Updated dependencies [00a22b0]
- Updated dependencies [f1301e2]
- Updated dependencies [de5fdcd]
- Updated dependencies [558220c]
- Updated dependencies [00a22b0]
- Updated dependencies [00a22b0]
- Updated dependencies [772474d]
  - @authhero/adapter-interfaces@5.0.0

## 0.8.6

### Patch Changes

- Updated dependencies [9d53586]
  - @authhero/adapter-interfaces@4.50.1

## 0.8.5

### Patch Changes

- Updated dependencies [213e796]
- Updated dependencies [66c0724]
- Updated dependencies [20074df]
- Updated dependencies [561c911]
- Updated dependencies [f19df6a]
  - @authhero/adapter-interfaces@4.50.0

## 0.8.4

### Patch Changes

- Updated dependencies [e827663]
- Updated dependencies [0abfa4a]
- Updated dependencies [0abfa4a]
  - @authhero/adapter-interfaces@4.49.0

## 0.8.3

### Patch Changes

- Updated dependencies [c9d9837]
  - @authhero/adapter-interfaces@4.48.0

## 0.8.2

### Patch Changes

- Updated dependencies [6145aa4]
  - @authhero/adapter-interfaces@4.47.0

## 0.8.1

### Patch Changes

- Updated dependencies [8b3d70e]
- Updated dependencies [2ebba43]
  - @authhero/adapter-interfaces@4.46.0

## 0.8.0

### Minor Changes

- 0cb35a1: `createSamlSpMetadata` takes `additionalAssertionConsumerServiceUrls`: further ACS URLs listed after the default one (index 1, 2, …), so an IdP configured from the metadata accepts every ACS URL the SP's AuthnRequests can carry.

## 0.7.8

### Patch Changes

- Updated dependencies [3a5654f]
- Updated dependencies [bad3ac4]
  - @authhero/adapter-interfaces@4.45.0

## 0.7.7

### Patch Changes

- Updated dependencies [f3106ea]
  - @authhero/adapter-interfaces@4.44.0

## 0.7.6

### Patch Changes

- Updated dependencies [77a1340]
- Updated dependencies [1e64f3f]
- Updated dependencies [516e2f7]
  - @authhero/adapter-interfaces@4.43.0

## 0.7.5

### Patch Changes

- Updated dependencies [0c40e39]
- Updated dependencies [f9974be]
- Updated dependencies [9b234e2]
  - @authhero/adapter-interfaces@4.42.0

## 0.7.4

### Patch Changes

- Updated dependencies [a150754]
- Updated dependencies [523a760]
- Updated dependencies [d6f58d2]
- Updated dependencies [e2c3191]
- Updated dependencies [2dc517b]
- Updated dependencies [44f25f5]
- Updated dependencies [fe53636]
- Updated dependencies [ddde38f]
- Updated dependencies [507e2e4]
  - @authhero/adapter-interfaces@4.41.0

## 0.7.3

### Patch Changes

- Updated dependencies [f2ff306]
  - @authhero/adapter-interfaces@4.40.0

## 0.7.2

### Patch Changes

- Updated dependencies [5445b5c]
- Updated dependencies [e1cbf00]
  - @authhero/adapter-interfaces@4.39.0

## 0.7.1

### Patch Changes

- Updated dependencies [9e7fb96]
  - @authhero/adapter-interfaces@4.38.0

## 0.7.0

### Minor Changes

- b6c7fe7: Close gaps in AuthHero as SAML identity provider:
  - `POST /samlp/{client_id}` accepts AuthnRequests over the HTTP-POST binding, which the IdP metadata already advertised.
  - AuthnRequests are read whatever namespace prefix the service provider uses (`samlp:`, `saml2p:`, default namespace), via the new `parseSamlAuthnRequest`.
  - Signed requests: with the SP's certificate in `addons.samlp.signingCert` (Auth0's setting), AuthnRequests and LogoutRequests must be signed with it. HTTP-Redirect query-string signatures are checked with WebCrypto (`verifyRedirectBindingSignature`), HTTP-POST XML signatures with the configured `samlVerifier`. `require_signed_requests` without a certificate still refuses every request.
  - The IdP metadata's `entityID` is now the issuer the assertions carry, instead of the SP's audience.
  - Admin: the client's SSO tab takes the SP's request signing certificate.

- 5b0c6b8: Add SAML connections (`samlp` strategy): AuthHero can now be the SAML service provider and sign users in through an upstream SAML 2.0 identity provider such as Okta, Microsoft Entra ID or ADFS, with Auth0-compatible options and endpoints.
  - `@authhero/saml`: AuthnRequest builder, HTTP-Redirect encoding with query-string signing (WebCrypto), IdP metadata parser, SP metadata builder and `validateSamlResponse`, which reads the assertion only from signed content and checks signature, InResponseTo, recipient, audience, issuer and validity window. Signatures are checked through the new `SamlSignatureVerifier` interface; `LocalSamlVerifier` (new `@authhero/saml/local-verifier` entry) implements it with xml-crypto and runs on Node.js and on Cloudflare Workers with `nodejs_compat`.
  - `@authhero/adapter-interfaces`: Auth0's `samlp` connection options (`signInEndpoint`, `signOutEndpoint`, `signingCert`, `metadataUrl`, `metadataXml`, `signSAMLRequest`, `protocolBinding`, `user_id_attribute`, `fieldsMap`, `entityId`, …). The user id is taken from `user_id_attribute`, else `fieldsMap.user_id` (as in Auth0), else the NameID; when migrating from Auth0, keep the same setting so users keep their ids.
  - `authhero`: the `samlp` strategy, the ACS on `POST /login/callback?connection=…`, SP metadata on `GET /samlp/metadata?connection=…`, single-use login state against replay, `init({ samlVerifier })`, metadata resolution on connection create/update, and Home Realm Discovery for SAML connections.
  - `@authhero/admin`: SAML fields on the connection details tab, with the ACS URL and entity ID to give the identity provider.

### Patch Changes

- Updated dependencies [5b0c6b8]
- Updated dependencies [e4f78ea]
  - @authhero/adapter-interfaces@4.37.0

## 0.6.16

### Patch Changes

- Updated dependencies [90a194e]
- Updated dependencies [7eacf33]
  - @authhero/adapter-interfaces@4.36.0

## 0.6.15

### Patch Changes

- Updated dependencies [546f80d]
- Updated dependencies [a94f12c]
- Updated dependencies [4c3426f]
  - @authhero/adapter-interfaces@4.35.0

## 0.6.14

### Patch Changes

- Updated dependencies [3d07a99]
  - @authhero/adapter-interfaces@4.34.0

## 0.6.13

### Patch Changes

- Updated dependencies [d70e034]
- Updated dependencies [2f19488]
- Updated dependencies [3c1aae0]
- Updated dependencies [96d3b79]
  - @authhero/adapter-interfaces@4.33.0

## 0.6.12

### Patch Changes

- Updated dependencies [07ed74e]
- Updated dependencies [1db1dbe]
  - @authhero/adapter-interfaces@4.32.0

## 0.6.11

### Patch Changes

- Updated dependencies [a580312]
- Updated dependencies [96a2910]
  - @authhero/adapter-interfaces@4.31.0

## 0.6.10

### Patch Changes

- Updated dependencies [b0cb2c3]
- Updated dependencies [a6e447d]
- Updated dependencies [9c185ad]
  - @authhero/adapter-interfaces@4.30.0

## 0.6.9

### Patch Changes

- Updated dependencies [87f2e7a]
- Updated dependencies [1bdd870]
  - @authhero/adapter-interfaces@4.29.0

## 0.6.8

### Patch Changes

- Updated dependencies [488ee5a]
- Updated dependencies [087b9ba]
  - @authhero/adapter-interfaces@4.28.0

## 0.6.7

### Patch Changes

- Updated dependencies [fb6746b]
  - @authhero/adapter-interfaces@4.27.0

## 0.6.6

### Patch Changes

- Updated dependencies [08f89af]
- Updated dependencies [e38186d]
- Updated dependencies [254f94f]
  - @authhero/adapter-interfaces@4.26.0

## 0.6.5

### Patch Changes

- Updated dependencies [278a5ea]
  - @authhero/adapter-interfaces@4.25.1

## 0.6.4

### Patch Changes

- Updated dependencies [f4c7e55]
  - @authhero/adapter-interfaces@4.25.0

## 0.6.3

### Patch Changes

- Updated dependencies [1485753]
- Updated dependencies [820d44f]
- Updated dependencies [cf6d9bf]
- Updated dependencies [02d3f45]
- Updated dependencies [5e85ab2]
- Updated dependencies [3bcd1d4]
- Updated dependencies [1a9d2a9]
  - @authhero/adapter-interfaces@4.24.0

## 0.6.2

### Patch Changes

- Updated dependencies [4ead040]
- Updated dependencies [df0cb5b]
- Updated dependencies [bc2fc83]
- Updated dependencies [938f6eb]
  - @authhero/adapter-interfaces@4.23.0

## 0.6.1

### Patch Changes

- Updated dependencies [f69bc42]
- Updated dependencies [649cf6a]
- Updated dependencies [a9316c6]
  - @authhero/adapter-interfaces@4.22.0

## 0.6.0

### Minor Changes

- 95e7668: Implement the SAML IdP single logout endpoint at `/samlp/:client_id/logout` (redirect and POST bindings). It revokes the session identified by the request's `SessionIndex` (or the session cookie), logs `slo`/`flo` with client, user, session and `login_session_id`, and answers with a `LogoutResponse` to `addons.samlp.logout.callback` when configured.

### Patch Changes

- Updated dependencies [87a4bc7]
- Updated dependencies [abb0d13]
- Updated dependencies [ac55cbf]
- Updated dependencies [f7c1e95]
- Updated dependencies [4c889c4]
  - @authhero/adapter-interfaces@4.21.0

## 0.5.18

### Patch Changes

- Updated dependencies [29e1618]
- Updated dependencies [6f3c9c7]
- Updated dependencies [dec362c]
  - @authhero/adapter-interfaces@4.20.0

## 0.5.17

### Patch Changes

- Updated dependencies [e988384]
  - @authhero/adapter-interfaces@4.19.0

## 0.5.16

### Patch Changes

- Updated dependencies [654154c]
  - @authhero/adapter-interfaces@4.18.0

## 0.5.15

### Patch Changes

- Updated dependencies [1d80d07]
  - @authhero/adapter-interfaces@4.17.0

## 0.5.14

### Patch Changes

- Updated dependencies [90cb85c]
- Updated dependencies [f94c944]
  - @authhero/adapter-interfaces@4.16.0

## 0.5.13

### Patch Changes

- Updated dependencies [83c941a]
- Updated dependencies [9fefea9]
  - @authhero/adapter-interfaces@4.15.0

## 0.5.12

### Patch Changes

- Updated dependencies [6254b46]
  - @authhero/adapter-interfaces@4.14.0

## 0.5.11

### Patch Changes

- Updated dependencies [b44cd0a]
  - @authhero/adapter-interfaces@4.13.0

## 0.5.10

### Patch Changes

- Updated dependencies [86e991b]
- Updated dependencies [bb9da90]
- Updated dependencies [90b21e4]
- Updated dependencies [b775994]
  - @authhero/adapter-interfaces@4.12.0

## 0.5.9

### Patch Changes

- Updated dependencies [5b5d019]
- Updated dependencies [1376877]
  - @authhero/adapter-interfaces@4.11.0

## 0.5.8

### Patch Changes

- Updated dependencies [fb874ea]
  - @authhero/adapter-interfaces@4.10.0

## 0.5.7

### Patch Changes

- Updated dependencies [0472ec4]
- Updated dependencies [c039bb9]
- Updated dependencies [95f091a]
- Updated dependencies [a748f96]
  - @authhero/adapter-interfaces@4.9.0

## 0.5.6

### Patch Changes

- Updated dependencies [285af35]
  - @authhero/adapter-interfaces@4.8.1

## 0.5.5

### Patch Changes

- Updated dependencies [6d82d84]
  - @authhero/adapter-interfaces@4.8.0

## 0.5.4

### Patch Changes

- Updated dependencies [060b2d5]
- Updated dependencies [9c9fefe]
- Updated dependencies [bed0939]
  - @authhero/adapter-interfaces@4.7.0

## 0.5.3

### Patch Changes

- Updated dependencies [3c960f4]
- Updated dependencies [73e8fff]
  - @authhero/adapter-interfaces@4.6.0

## 0.5.2

### Patch Changes

- Updated dependencies [8b3e137]
- Updated dependencies [c0d148a]
  - @authhero/adapter-interfaces@4.5.0

## 0.5.1

### Patch Changes

- Updated dependencies [5b31dcc]
- Updated dependencies [b7f67aa]
- Updated dependencies [52811ff]
- Updated dependencies [8af3eab]
  - @authhero/adapter-interfaces@4.4.0

## 0.5.0

### Minor Changes

- 47851c3: **License change: AuthHero is now dual-licensed (AGPL-3.0-only or commercial).**

  The core server and its runtime packages (`authhero`, the database adapters, `saml`,
  `multi-tenancy`, `proxy`, `@authhero/admin`) are now licensed **AGPL-3.0-only**, with
  commercial licenses available. The integration surfaces stay permissive:
  `@authhero/adapter-interfaces`, `create-authhero` (and the apps it scaffolds), and
  `@authhero/widget` are **MIT** — using these packages on their own imposes no AGPL
  obligations on your code. Use of the AGPL-licensed packages remains subject to
  AGPL-3.0-only (or a commercial license).

  Versions published before this release remain available under their original MIT
  terms. See LICENSING.md in the repository for the full model, and CLA.md for the
  contributor agreement that keeps dual licensing possible.

### Patch Changes

- Updated dependencies [47851c3]
- Updated dependencies [f1cbb4c]
- Updated dependencies [a5cb3a3]
  - @authhero/adapter-interfaces@4.3.0

## 0.4.8

### Patch Changes

- Updated dependencies [c3c4546]
  - @authhero/adapter-interfaces@4.2.1

## 0.4.7

### Patch Changes

- Updated dependencies [be34110]
  - @authhero/adapter-interfaces@4.2.0

## 0.4.6

### Patch Changes

- cbd5c0c: Migrate from fast-xml-parser v4 to v5 (^5.7.0). Resolves the remaining Dependabot alert (XMLBuilder XML comment/CDATA injection via unescaped delimiters), which is only patched on the v5 line. No API changes: parser options and the preserveOrder builder structures are unchanged between v4 and v5.
- Updated dependencies [32ceb43]
  - @authhero/adapter-interfaces@4.1.0

## 0.4.5

### Patch Changes

- 47db71e: Security dependency bumps for open Dependabot alerts:
  - `@authhero/saml`: fast-xml-parser `^4.5.1` → `^4.5.5` (DOCTYPE entity-encoding bypass, entity-expansion DoS) and @xmldom/xmldom 0.8.13 via xml-crypto (XML injection in serialization)
  - `@authhero/drizzle`: drizzle-orm `^0.44.2` → `^0.45.2` (SQL injection via improperly escaped identifiers)
  - `@authhero/aws-adapter`: @aws-sdk/client-dynamodb and @aws-sdk/lib-dynamodb `^3.700.0` → `^3.1085.0` (pulls patched fast-xml-parser 5.x)
  - `authhero`: regenerated client bundle against hono 4.12.30 (CORS middleware reflected any Origin with credentials when origin defaulted to wildcard)

## 0.4.4

### Patch Changes

- Updated dependencies [da635f1]
- Updated dependencies [5ede4a0]
  - @authhero/adapter-interfaces@4.0.0

## 0.4.3

### Patch Changes

- dbb6e70: Add canonical base64, base32, and hex encoding helpers to @authhero/adapter-interfaces (encodeBase64/decodeBase64, encodeBase32/decodeBase32, encodeHex) and migrate all authhero and saml call sites off oslo's encoding module (step 2 of #1099). oslo's sha256 wrapper is replaced with direct crypto.subtle.digest calls, and the oslo dependency is dropped from @authhero/saml entirely.
- Updated dependencies [dbb6e70]
  - @authhero/adapter-interfaces@3.12.0

## 0.4.2

### Patch Changes

- e0d6e50: Add `rollup` as an explicit devDependency so the build works on CI where the peer dependency of `rollup-plugin-dts` is not auto-hoisted.

## 0.4.1

### Patch Changes

- 528e196: Move `kysely` from `dependencies` to `peerDependencies` in `@authhero/kysely-adapter` so consumers control the installed version and avoid duplicate Kysely instances.

  Switch every adapter package's `.d.ts` bundling from `dts-bundle-generator` to `rollup-plugin-dts` (the same tool already used by `authhero`). Adds `export *` for previously-unexported adapter modules in `@authhero/adapter-interfaces` so the new bundler emits them (the old tool re-exported them implicitly).

## 0.4.0

### Minor Changes

- dcc6501: Migrate to Zod 4 and `@hono/zod-openapi` v1. The `@hono/zod-openapi` peer dependency now requires `^1.4.0` — consumers must upgrade alongside this release.

## 0.3.0

### Minor Changes

- Fix SAML response format for vimeo

## 0.2.0

### Minor Changes

- e52a74e: Move saml to separate package

## 0.1.0

### Minor Changes

- Initial release
- Extracted SAML functionality from authhero package
- Support for pluggable signing implementations (local and HTTP-based)
