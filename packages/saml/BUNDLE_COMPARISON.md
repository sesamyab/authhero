# Bundle Size Comparison: @authhero/saml Import Paths

`xml-crypto` and its dependencies (`@xmldom/xmldom`, `xpath`) are only needed to sign and to verify XML signatures. The import paths let you leave them out.

| Import                        | Contains                                        | Minified | Gzipped | xml-crypto |
| ----------------------------- | ----------------------------------------------- | -------- | ------- | ---------- |
| `@authhero/saml/core`         | Everything except the local signer and verifier | ~597 KB  | ~138 KB | No         |
| `@authhero/saml`              | Everything                                      | ~783 KB  | ~189 KB | Yes        |
| `@authhero/saml/local-signer` | `LocalSamlSigner` only                          | ~185 KB  | ~51 KB  | Yes        |

Measured with esbuild (`--bundle --minify --format=esm --platform=node`), dependencies included. `@authhero/saml/local-verifier` pulls in the same dependencies as the local signer.

## Which one to use

- **With `authhero`**: import `LocalSamlSigner` from `@authhero/saml/local-signer` and pass it to `init()`. `authhero` itself only imports `@authhero/saml/core`, so a deployment without SAML has no `xml-crypto` in its bundle.
- **Metadata and request parsing only**: `@authhero/saml/core`.
- **Bundle size doesn't matter**: `@authhero/saml`.

## Runtimes

`@authhero/saml/core` has no Node.js requirement. `LocalSamlSigner` and `LocalSamlVerifier` need `node:crypto`: they run on Node.js and on Cloudflare Workers with the `nodejs_compat` flag.

`xml-crypto` is loaded with a dynamic import on first use, so it costs nothing at startup. Bundlers still include dynamic imports, which is why the signer has its own import path.
