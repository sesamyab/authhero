---
title: Tenant Hosts and Generated Links
description: Which host AuthHero puts in the links it generates for a tenant (emails, tickets, setup links, SAML metadata), the stable host of connection callbacks, the tenantSubdomains option, and why links on the shared host keep working.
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
- the SSO and logout URLs in SAML IdP metadata.

The default `redirect_uri` a connection hands to its identity provider follows a rule of its own: it stays on a **stable** host (see [Connection callbacks](#connection-callbacks)).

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

Every identity provider has the callback URL registered, so a connection without `options.callback_url` hands it `/login/callback` on a **stable** host, one that never changes by itself:

1. **The tenant's own host the login came in on**: one of its custom domains (a secondary one too) or its `{tenant}.{issuer-host}` subdomain.
2. **The platform subdomain `{tenant}.{issuer-host}`**, when `tenantSubdomains` is on.
3. **The shared host.**

Unlike the links above, the callback never moves to a custom domain on its own. A custom domain becoming `ready`, or a change of the primary domain, doesn't change the callback of logins that start elsewhere. Logins that start on a custom domain call back there, so register each custom domain's `https://{domain}/login/callback` at the provider before logins start on it. The Google Workspace consent follows the same rule. The admin UI shows the callback URLs on the connection's page; set `options.callback_url` to pin one URL for every login.

```text
Tenant "acme", ISSUER=https://auth.example.com/, custom domains login.acme.com (primary) and id.acme.com

login on login.acme.com                → https://login.acme.com/login/callback
login on id.acme.com                   → https://id.acme.com/login/callback
login on the shared host, flag on      → https://acme.auth.example.com/login/callback
login on the shared host, flag off     → https://auth.example.com/login/callback
```

Turning on `tenantSubdomains` is the one change that moves callbacks: Universal Logins on the shared host then call back on the subdomain. Register it first. A login that goes straight to a connection (`/authorize?connection=…`, no login page) always calls back on the host it started on, because nothing could send the browser back there afterwards and the session cookie has to land on that host. For SAML connections the SP metadata lists the ACS URL of each of these hosts (each ready custom domain, the platform subdomain and the shared host), the default first.

The URL a login started with is stored with its state, and the callback redeems the code with exactly that URL. When the callback of a Universal Login lands on another host than it started on, the browser is sent back there (over https) through `/authorize/resume`, so the session cookie is set where the login started.

## SAML IdP entity ID

As SAML IdP, AuthHero's entity ID is part of each service provider's trust configuration, so it is pinned per application in `addons.samlp.issuer`. An application that gets the SAML addon through the Management API has it set once to the tenant's issuer URL (rule above, with the shared `ISSUER` as the last step). Applications configured before the field existed have none and keep the deployment-wide `ISSUER`. See [SAML configuration](/customization/saml/configuration#applications-authhero-as-identity-provider).
