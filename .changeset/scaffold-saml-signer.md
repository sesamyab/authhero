---
"create-authhero": minor
---

Sign SAML responses in generated projects. The `local`, `cloudflare`, `cloudflare-control-plane`, `cloudflare-wfp-tenant` and `aws-sst` templates pass `LocalSamlSigner` to AuthHero and depend on `@authhero/saml`, so applications with the `samlp` addon work without further setup. Without a signer their logins are refused from `authhero` 11.0.0.

To add it to an existing project, install `@authhero/saml` and pass `samlSigner: new LocalSamlSigner()` in the AuthHero config.
