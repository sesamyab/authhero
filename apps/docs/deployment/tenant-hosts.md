---
title: Tenant Hosts and Generated Links
description: Which host AuthHero puts in the links it generates for a tenant (emails, tickets, setup links, callbacks, SAML metadata), the tenantSubdomains option, and why links on the shared host keep working.
---

# Tenant hosts and generated links

AuthHero builds two kinds of URLs, and they follow different rules.

**URLs that belong to the current request** follow the host the client called. That covers the `iss` claim, discovery (`/.well-known/openid-configuration`), the token endpoint and error pages. A client that talks to the shared host gets the shared issuer, and a client on a custom domain gets that domain. These must match what the client called, so they never change host.

**URLs that outlive the request** follow the **tenant**, not the host the request happened to arrive on:

- links in emails: password reset, magic links, email verification;
- tickets: email verification, password change, MFA enrollment, SSO access, app invite and edit links;
- organization invitations;
- the Google Workspace `provisioning_ticket_url`;
- the device flow `verification_uri`;
- URLs in Management API responses and stored URLs (uploaded branding assets);
- the default `redirect_uri` a connection hands to its identity provider;
- the SSO and logout URLs in SAML IdP metadata.

## The host rule

For a link that outlives the request, AuthHero picks the first of:

1. **The tenant's ready custom domain.** When the tenant has several, the primary one wins. A custom domain always wins, even when the request came in on the tenant's subdomain: it is the host the tenant's users know.
2. **The tenant host the request came in on**: a custom domain or `{tenant}.{issuer-host}` subdomain that resolved to this same tenant.
3. **The platform subdomain `{tenant}.{issuer-host}`**, only when `tenantSubdomains` is on (see below).
4. **The shared host**, with `?tenant_id={tenant}` added. Nothing else on that host tells the server which tenant the link is for.

The custom domain lookup is cached per request. In code, the rule is `getTenantBaseUrl(ctx, tenantId)`.

```text
Tenant "acme", ISSUER=https://auth.example.com/

ready custom domain login.acme.com    → https://login.acme.com/u2/tickets/…?ticket=…
tenantSubdomains on                    → https://acme.auth.example.com/u2/tickets/…?ticket=…
neither                                → https://auth.example.com/u2/tickets/…?ticket=…&tenant_id=acme
```

## `tenantSubdomains`

AuthHero always accepts requests on `{tenant}.{issuer-host}`, but it can't know whether DNS and a wildcard certificate cover those hosts. A self-hosted single-tenant install usually has neither. So the platform subdomain is only used for generated links when you turn it on:

```ts
const { app } = init({
  dataAdapter,
  tenantSubdomains: true, // *.auth.example.com is served
});
```

or with the `TENANT_SUBDOMAINS=true` environment variable.

Even when it is on, the platform subdomain is never used for:

- **the control-plane tenant** (`multiTenancyConfig.controlPlaneTenantId`), whose links stay on the shared host (`OAUTH_API_URL`, else `ISSUER`) unless it has a custom domain or the request came in on its own host;
- **tenant ids that aren't a DNS label** (mixed case, dots), which can't round-trip through a hostname.

On a **WFP tenant worker**, `ISSUER` already is the tenant's own subdomain (`https://acme.auth.example.com/`). AuthHero uses it as is instead of deriving `acme.acme.auth.example.com`, and keeps `tenant_id` in the link, because the worker doesn't resolve the tenant from that host.

`OAUTH_API_URL` is never used to build a tenant's host: it usually sits outside the issuer's domain, so it can't identify a tenant. It is only the shared-host fallback.

## Links on the shared host keep working

Only what AuthHero **generates** follows the rule. Requests arriving on the shared host are handled as before: `?tenant_id=` in the query, the `tenant-id` header, `/authorize` with a `client_id`, `/login/callback` (resolved from its state), `/p/google-apps/…`, `/samlp/{client_id}`. Tickets, magic links and setup links that were already sent stay valid, and integrations configured with shared-host URLs keep working.

## Connection callbacks

A connection without `options.callback_url` hands its identity provider `/login/callback` on the tenant's host (the rule above) for Universal Logins (the login page and its buttons), wherever they start, and for the Google Workspace consent. The admin UI shows that URL on the connection's page. If a tenant has a custom domain but its users start logins on the shared host, it is the custom domain's.

**The default moves with the custom domain.** It is resolved when each login starts, so adding a tenant's first custom domain (as soon as it turns `ready`) or changing its primary one moves the callback of every connection without `options.callback_url`. Logins started on a secondary custom domain use the primary's callback. Register the new URL at each identity provider before the domain becomes ready or primary, or pin `options.callback_url`.

**Exception: direct logins.** A login that goes straight to a connection (`/authorize?connection=…`, no login page) sends `/login/callback` on the host it **started on**, because nothing could send the browser back there afterwards and the session cookie has to land on that host. If your apps start logins that way on another host than the tenant host (typically the shared host), register that callback URL at the provider too, or set `options.callback_url` to pin one URL for every login. For SAML connections the SP metadata lists those ACS URLs as well, after the default one.

The URL a login started with is stored with its state, and the callback redeems the code with exactly that URL. When the callback of a Universal Login lands on another host than it started on, the browser is sent back there (over https) through `/authorize/resume`, so the session cookie is set where the login started.

## SAML IdP entity ID

As SAML IdP, AuthHero's entity ID is part of each service provider's trust configuration, so it is pinned per application in `addons.samlp.issuer`. An application that gets the SAML addon through the Management API has it set once to the tenant's issuer URL (rule above, with the shared `ISSUER` as the last step). Applications configured before the field existed have none and keep the deployment-wide `ISSUER`. See [SAML configuration](/customization/saml/configuration#applications-authhero-as-identity-provider).
