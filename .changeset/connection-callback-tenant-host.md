---
"authhero": minor
---

The default `redirect_uri` a connection hands to its identity provider is now `/login/callback` on the **tenant's own host**, not on the host the login happened to start on.

For connections **without** `options.callback_url` (social, OIDC, OAuth2, Entra, Google Workspace, SAML ACS), the default is built with `getTenantBaseUrl`: the tenant's ready custom domain, then the tenant host the request came in on, then `{tenant}.{issuer-host}` when `tenantSubdomains` is on, and only then the shared host. The Google Workspace directory consent, the SAML SP metadata ACS URL and logins now all send the same URL wherever they start.

**Action needed:** a tenant that has a ready custom domain (or, with `tenantSubdomains` on, a subdomain) but whose users start logins on the shared host now sends `https://{tenant host}/login/callback` instead of `https://{shared host}/login/callback`. Register that URL at the identity provider (Google OAuth client, Entra app, OIDC client, SAML IdP) before upgrading, or set `options.callback_url` on the connection to keep the current one. Connections with `options.callback_url` are unchanged.

**The default follows the tenant's custom domain over time.** It is resolved when each login starts, so it moves whenever the tenant's ready custom domain changes: adding a first custom domain (as soon as it turns `ready`) or changing the primary one moves the callback of every connection without `options.callback_url`, also for logins started on the shared host or the tenant's subdomain. Logins started on a secondary (non-primary) custom domain use the primary domain's callback. Register the new URL at each identity provider **before** the domain becomes ready or primary, or pin `options.callback_url`.

Logins in flight keep working: the `redirect_uri` a login was started with is now stored on its state, and the callback redeems the code with exactly that URL; states written before this version fall back to the previous default. `/login/callback` on the shared host keeps working.

When the callback lands on another host than a Universal Login started on, `/authorize/resume` hops back to where it started so the session cookie lands there; the hop now also accepts the deployment's own hosts (the `ISSUER` and `OAUTH_API_URL` hosts and `{tenant}.{issuer-host}`), not only registered custom domains. Logins that go straight to a connection (`/authorize?connection=…`) don't record their authorization URL, so nothing could hop them back: their default callback stays on the host the login started on (as before), so the session cookie lands where later `prompt=none` requests run. A `callback_url` on the connection still pins them, as before.

The SAML SP metadata (`/samlp/metadata?connection=`) lists the tenant host's ACS URL as the default and also the request-host ACS URLs that direct logins keep, so an IdP configured from the metadata accepts both.
