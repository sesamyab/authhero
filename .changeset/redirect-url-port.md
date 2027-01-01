---
"authhero": minor
"create-authhero": patch
---

Compare the port when a redirect URL is checked against an application's registered URLs. **Behaviour change:** an application that uses a port it did not register must register it.

Before, the port was ignored, so `http://localhost:9999/cb` was accepted for a registered `http://localhost:3000/cb`, and `https://host:8443/cb` for `https://host/cb`. Both are now refused, as on Auth0. This applies to exact entries, path wildcards and subdomain wildcards, and to callback URLs on `/authorize`, `/account`, `/passwordless/verify_redirect` and `/samlp`, and to `returnTo` (and the `Referer` fallback) on `/v2/logout`. Default ports are equal to no port: `https://host` and `https://host:443` are the same.

Check the callback and logout URLs of your applications before upgrading, and add an entry for each port in use.

One exception, for command line tools and desktop apps that listen on a random port (RFC 8252 section 7.3): an application of type `native` that registers an `http` loopback callback without a port or wildcard, such as `http://127.0.0.1/callback`, can use any port there in an authorization code request to `/authorize` with PKCE and S256. A client ID metadata document that lists such a callback and has no `application_type` counts as `native`.

`seed()` and `/setup` now also register `http://localhost:5173/auth-callback`, and the local template's seed registers the address set by `PORT` or `ISSUER`.
