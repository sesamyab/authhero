---
"authhero": minor
---

The default `redirect_uri` a connection hands to its identity provider is now `/login/callback` on a **stable** host, one that never changes by itself.

For connections **without** `options.callback_url` (social, OIDC, OAuth2, Entra, Google Workspace, SAML ACS) it is, in order:

1. the tenant's own host the login came in on: one of its custom domains (a secondary one too) or its subdomain;
2. else the tenant's platform subdomain `{tenant}.{issuer-host}`, when `tenantSubdomains` is on (never for the control-plane tenant);
3. else the shared host.

It never moves to a tenant's custom domain on its own: a custom domain becoming `ready`, or a change of the primary domain, doesn't change the callback of logins that start elsewhere. (Links that outlive the request, built with `getTenantBaseUrl`, still follow the custom domain.) The Google Workspace directory consent uses the same rule.

**Action needed only when you turn on `tenantSubdomains`:** Universal Logins that start on the shared host then send `https://{tenant}.{issuer-host}/login/callback`. Register that URL at the identity provider (Google OAuth client, Entra app, OIDC client, SAML IdP), or set `options.callback_url` on the connection to keep the current one. With the flag off the callback URL is the same as before. Connections with `options.callback_url` are unchanged.

Logins in flight keep working: the `redirect_uri` a login was started with is now stored on its state, and the callback redeems the code with exactly that URL; states written before this version fall back to the previous default. `/login/callback` on the shared host keeps working.

When the callback lands on another host than a Universal Login started on, the browser is sent back there through `/authorize/resume`, so the session cookie lands where the login started. The hop now also accepts the deployment's own hosts (the `ISSUER` and `OAUTH_API_URL` hosts and `{tenant}.{issuer-host}`), not only registered custom domains, and it always goes over `https:` unless `ISSUER` itself is `http:` (local development). Logins that go straight to a connection (`/authorize?connection=…`) can't be sent back, so their callback stays on the host they started on, where later `prompt=none` requests run.

The SAML SP metadata (`/samlp/metadata?connection=`) lists the default ACS URL first and then the ACS URL of every host a login can start on and keep (each ready custom domain, the request's host, the platform subdomain and the shared host), so an IdP configured from the metadata accepts each.
