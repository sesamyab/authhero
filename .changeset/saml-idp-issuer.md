---
"authhero": minor
---

The SAML IdP entityID can now be set per client with `addons.samlp.issuer` (Auth0's override). It is used for the IdP metadata `entityID`, the `Issuer` of assertions and the `Issuer` of logout responses.

Existing SAML clients are not changed: a client without `addons.samlp.issuer` keeps using the deployment-wide `ISSUER`, exactly as before, so service providers that trust it keep working. A client that gets the SAML addon through the Management API (created with it, or adding it for the first time) is pinned to the tenant's issuer URL: its ready custom domain, else its subdomain when `tenantSubdomains` is on, else the shared `ISSUER`. The value is written to `addons.samlp.issuer` once, so adding a custom domain later doesn't move it. Saving the addon without `issuer` keeps whatever the client already had.

The SSO and single logout URLs in the IdP metadata now point at the tenant's own host. The shared host keeps serving `/samlp/{client_id}` and its logout endpoint.
