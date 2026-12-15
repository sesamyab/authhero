---
title: Feature Comparison
description: What AuthHero supports and what it doesn't, next to Auth0, Clerk, WorkOS, Logto, FusionAuth, Ory, Keycloak, ZITADEL and Better Auth.
aside: false
pageClass: feature-comparison
---

# Feature Comparison

What AuthHero supports, what it doesn't, and how that compares to nine other
services. If you only want to know what is missing, go straight to
[What AuthHero doesn't have](#what-authhero-doesn-t-have).

**Checked on 15 December 2026.** The AuthHero column was checked against the
code. The other columns come from each vendor's public documentation, listed
under [Sources](#sources), and weren't tested. Products change quickly, so
check with the vendor before you decide.

::: tip Is something wrong?
If you think anything in this comparison is incorrect or out of date, including
about your own product, [open a GitHub issue](https://github.com/sesamyab/authhero/issues/new)
with a link to the documentation that shows it, and we'll correct it.
:::

| Symbol | Meaning                                                                                                           |
| :----: | ----------------------------------------------------------------------------------------------------------------- |
|   ✅   | Supported                                                                                                         |
|   🟡   | Partly supported, in preview, or only in a higher plan or separate product. The notes under each table say which. |
|   ❌   | AuthHero doesn't support it                                                                                       |
|   –    | We didn't find it in the vendor's documentation                                                                   |

Auth0, Clerk and WorkOS are hosted services. The others can be self-hosted, and
Better Auth is a library that runs inside your own TypeScript app.

## Hosting and operations

| Feature                                       | AuthHero | Auth0 | Clerk | WorkOS | Logto | FusionAuth | Ory | Keycloak | ZITADEL | Better Auth |
| --------------------------------------------- | :------: | :---: | :---: | :----: | :---: | :--------: | :-: | :------: | :-----: | :---------: |
| Self-hosting                                  |    ✅    |   –   |   –   |   –    |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| Hosted by the vendor (you get an account)     |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    –     |   ✅    |     🟡      |
| Source available under an open-source license |    ✅    |   –   |   –   |   –    |  ✅   |     –      | ✅  |    ✅    |   ✅    |     ✅      |
| Documented Auth0-compatible APIs              |    ✅    |  ✅   |   –   |   –    |   –   |     –      |  –  |    –     |    –    |      –      |
| Terraform provider                            |    ✅    |  ✅   |   –   |   –    |   –   |     ✅     | ✅  |    ✅    |   ✅    |      –      |
| MCP server for administration                 |    ✅    |  ✅   |   –   |   ✅   |  ✅   |     ✅     |  –  |    –     |    –    |      –      |

- **AuthHero**: AuthHero Cloud is hosted by us on Cloudflare. You can also run AuthHero in your own Cloudflare account, or on Node.js, Docker or AWS Lambda. Terraform uses the official [`auth0/auth0` provider](/auth0-comparison/terraform). The license is AGPL-3.0, with a commercial license available.
- **Auth0**: also has a private cloud, which Auth0 operates.
- **Logto** is MPL-2.0, **Ory** Apache-2.0, **Keycloak** Apache-2.0, **ZITADEL** AGPL-3.0 and **Better Auth** MIT. **FusionAuth** is proprietary, with a free Community plan you can self-host.
- **Better Auth**: you run the library yourself. A hosted dashboard is available as Better Auth Infrastructure.
- **Ory**, **Better Auth**: an MCP server for the documentation, or support for protecting your own MCP server, but not one for administration.

## Sign-in methods

| Feature                                                                | AuthHero | Auth0 | Clerk | WorkOS | Logto | FusionAuth | Ory | Keycloak | ZITADEL | Better Auth |
| ---------------------------------------------------------------------- | :------: | :---: | :---: | :----: | :---: | :--------: | :-: | :------: | :-----: | :---------: |
| Email and password                                                     |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| [Username login](/entities/configuration/connections)                  |    ✅    |  ✅   |  ✅   |   –    |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| One-time code by email                                                 |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    –     |    –    |     ✅      |
| Magic link                                                             |    ✅    |  ✅   |  ✅   |   🟡   |  🟡   |     ✅     |  –  |    –     |    –    |     ✅      |
| One-time code by SMS                                                   |    ✅    |  ✅   |  ✅   |   –    |  ✅   |     ✅     | ✅  |    –     |    –    |     ✅      |
| [Passkeys](/features/mfa#webauthn-and-passkeys) as the only login step |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     🟡     | ✅  |    ✅    |   ✅    |     ✅      |
| Social login                                                           |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| Generic OIDC or OAuth 2.0 connection                                   |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| Anonymous or guest users                                               |    ❌    |   –   |   –   |   –    |   –   |     🟡     |  –  |    –     |   🟡    |     ✅      |
| Web3 wallets                                                           |    ❌    |   –   |  ✅   |   –    |   –   |     –      |  –  |    –     |    –    |     ✅      |

- **AuthHero**: built-in social login for Google, Apple, Facebook, GitHub, Microsoft and Vipps. Other providers work through a generic OIDC or OAuth 2.0 connection. See [Connections](/entities/configuration/connections).
- **WorkOS**: AuthKit emails a code (Magic Auth). Magic links are a separate API.
- **Logto**: magic links are built from one-time tokens that you create through the API and email yourself.
- **FusionAuth**: passkeys need the Starter plan.
- **FusionAuth**, **ZITADEL**: guest users are created through the API and turned into full accounts later.
- **ZITADEL**: email and SMS codes are second factors only.

## Multi-factor authentication

| Feature                    | AuthHero | Auth0 | Clerk | WorkOS | Logto | FusionAuth | Ory | Keycloak | ZITADEL | Better Auth |
| -------------------------- | :------: | :---: | :---: | :----: | :---: | :--------: | :-: | :------: | :-----: | :---------: |
| Authenticator app (TOTP)   |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| SMS code                   |    ✅    |  ✅   |  ✅   |   🟡   |  ✅   |     🟡     | ✅  |    –     |   ✅    |     ✅      |
| Email code                 |    ❌    |  ✅   |  🟡   |   –    |  ✅   |     🟡     | ✅  |    –     |   ✅    |     ✅      |
| Security keys and passkeys |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     –      | ✅  |    ✅    |   ✅    |      –      |
| Recovery codes             |    ❌    |  ✅   |  ✅   |   –    |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| Push notification          |    ❌    |  ✅   |   –   |   –    |   –   |     –      |  –  |    –     |    –    |      –      |
| Step-up authentication     |    🟡    |  ✅   |  ✅   |   🟡   |  ✅   |     ✅     | ✅  |    ✅    |    –    |      –      |
| Adaptive, risk-based MFA   |    ❌    |  🟡   |   –   |   🟡   |  ✅   |     🟡     |  –  |    –     |    –    |      –      |

- **AuthHero**: a [post-login Action](/features/mfa#requiring-mfa-from-a-post-login-action) can require MFA for a specific login. Requesting a level with `acr_values` doesn't trigger MFA ([#1729](https://github.com/sesamyab/authhero/issues/1729)).
- **Auth0**: Adaptive MFA is an add-on.
- **Clerk**: email codes are used as a second factor when a user signs in from a new device.
- **WorkOS**: SMS factors exist in the standalone MFA API but not in AuthKit. Step-up is a fresh login, requested with `max_age`. Risk checks are part of Radar.
- **FusionAuth**: email and SMS factors need the Starter plan, and risk-based MFA a higher one.

## Enterprise single sign-on and provisioning

| Feature                                                                  | AuthHero | Auth0 | Clerk | WorkOS | Logto | FusionAuth | Ory | Keycloak | ZITADEL | Better Auth |
| ------------------------------------------------------------------------ | :------: | :---: | :---: | :----: | :---: | :--------: | :-: | :------: | :-----: | :---------: |
| [SAML](/customization/saml/connections) and OIDC connections             |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| IdP-initiated SAML SSO                                                   |    ❌    |  ✅   |  ✅   |   ✅   |  🟡   |     🟡     | ✅  |    🟡    |    –    |     ✅      |
| [Home realm discovery](/features/home-realm-discovery) by email domain   |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| Acts as a [SAML identity provider](/customization/saml/)                 |    ✅    |  ✅   |   –   |   –    |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |      –      |
| [SCIM](/features/scim-provisioning) user provisioning into the service   |    ✅    |  ✅   |  ✅   |   ✅   |   –   |     🟡     | ✅  |    ✅    |   ✅    |     ✅      |
| SCIM groups                                                              |    ✅    |  ✅   |  ✅   |   ✅   |   –   |     🟡     | ✅  |    ✅    |    –    |     ✅      |
| [Google Workspace directory sync](/features/directory-sync) without SCIM |    ✅    |  ✅   |  ✅   |   ✅   |   –   |     –      | ✅  |    –     |    –    |      –      |
| LDAP / Active Directory                                                  |    ❌    |  ✅   |   –   |   –    |   –   |     🟡     |  –  |    ✅    |   ✅    |      –      |
| Setup screens where your customer configures SSO                         |    🟡    |  ✅   |  ✅   |   ✅   |   –   |     🟡     | ✅  |    –     |    –    |     🟡      |
| Email domain ownership check (DNS)                                       |    ❌    |  ✅   |  ✅   |   ✅   |   –   |     –      |  –  |    –     |   ✅    |     ✅      |

- **AuthHero**: the Management API for Auth0-compatible self-service SSO profiles and tickets exists, but the setup screens don't yet ([#1763](https://github.com/sesamyab/authhero/issues/1763)). SAML logins must start in your app ([#1944](https://github.com/sesamyab/authhero/issues/1944)).
- **Logto**: the documentation describes IdP-initiated SSO but marks it as coming soon.
- **FusionAuth**: LDAP and IdP-initiated SSO need the Starter plan. SCIM and Tenant Manager, where a customer sets up SSO, need Enterprise.
- **Ory**: SAML, directory sync and setup links come from Ory Polis.
- **Keycloak**: IdP-initiated SSO is documented for Keycloak as the identity provider.
- **Better Auth**: self-service SSO is part of Better Auth Infrastructure.

## OAuth 2.0 and OpenID Connect

| Feature                                                | AuthHero | Auth0 | Clerk | WorkOS | Logto | FusionAuth | Ory | Keycloak | ZITADEL | Better Auth |
| ------------------------------------------------------ | :------: | :---: | :---: | :----: | :---: | :--------: | :-: | :------: | :-----: | :---------: |
| OpenID Connect provider for your own apps              |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| Machine-to-machine tokens (client credentials)         |    ✅    |  ✅   |  🟡   |   ✅   |  ✅   |     🟡     | ✅  |    ✅    |   ✅    |     ✅      |
| [Device authorization](/features/device-authorization) |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| [Dynamic client registration](/standards/rfc-7591)     |    ✅    |  ✅   |  ✅   |   ✅   |   –   |     –      | ✅  |    ✅    |   ✅    |     ✅      |
| [Client ID Metadata Documents](/standards/cimd)        |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     🟡     |  –  |    🟡    |    –    |     ✅      |
| [Token exchange](/standards/rfc-8693)                  |    ✅    |  ✅   |   –   |   ✅   |  🟡   |     🟡     |  –  |    ✅    |   ✅    |      –      |
| [Back-channel logout](/standards/backchannel-logout)   |    ✅    |  ✅   |   –   |   –    |  ✅   |     –      | ✅  |    ✅    |   ✅    |     ✅      |
| Token introspection                                    |    ❌    |   –   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| Pushed authorization requests (PAR)                    |    ❌    |  🟡   |   –   |   –    |   –   |     –      |  –  |    ✅    |    –    |     🟡      |
| DPoP                                                   |    ❌    |  ✅   |   –   |   –    |   –   |     🟡     |  –  |    ✅    |    –    |     ✅      |
| Mutual TLS client authentication                       |    ❌    |  🟡   |   –   |   –    |   –   |     –      |  –  |    ✅    |    –    |      –      |
| CIBA                                                   |    ❌    |  ✅   |   –   |   –    |   –   |     –      |  –  |    ✅    |    –    |      –      |

- **AuthHero**: see [Standards](/standards/) for how complete each one is. Token exchange covers [custom tokens](/features/custom-token-exchange) and switching organization. Signed request objects ([JAR](/standards/rfc-9101)) are supported too.
- **Auth0**: PAR and mTLS are part of Highly Regulated Identity.
- **Clerk**: has its own machine tokens rather than the client credentials grant.
- **Logto**: token exchange is used for impersonation and personal access tokens.
- **FusionAuth**: client credentials need the Starter plan. CIMD, token exchange and DPoP need Enterprise.
- **Keycloak**: CIMD is experimental.
- **Better Auth**: you supply the PAR endpoint yourself.

## Authorization

| Feature                                               | AuthHero | Auth0 | Clerk | WorkOS | Logto | FusionAuth | Ory | Keycloak | ZITADEL | Better Auth |
| ----------------------------------------------------- | :------: | :---: | :---: | :----: | :---: | :--------: | :-: | :------: | :-----: | :---------: |
| [Roles and permissions](/features/rbac-and-scopes)    |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| [Organizations](/entities/identity/organizations)     |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     –      | 🟡  |    ✅    |   ✅    |     ✅      |
| [User groups](/features/user-groups) that carry roles |    ✅    |  ✅   |  🟡   |   ✅   |   –   |     ✅     |  –  |    ✅    |   🟡    |      –      |
| Nested groups                                         |    ✅    |   –   |   –   |   –    |   –   |     –      |  –  |    ✅    |    –    |      –      |
| Fine-grained or relationship-based authorization      |    ❌    |  🟡   |   –   |   ✅   |   –   |     🟡     | ✅  |    🟡    |    –    |      –      |
| API keys your users can create                        |    ❌    |   –   |  ✅   |   ✅   |  🟡   |     –      | ✅  |    –     |    –    |     ✅      |
| [Impersonation](/features/impersonation)              |    ✅    |   –   |  ✅   |   ✅   |  ✅   |     –      | 🟡  |    ✅    |   ✅    |     ✅      |

- **Auth0**: fine-grained authorization is a separate product, Auth0 FGA.
- **Clerk**: groups from the identity provider map to roles, but groups aren't objects of their own.
- **Logto**: users can have personal access tokens, which your app exchanges for access tokens.
- **FusionAuth**: fine-grained authorization comes from Permify. Tenants and entities are used instead of organizations.
- **Ory**: organizations connect users to their company's SSO. Roles and relationships are modelled in Ory Keto, API keys come from Ory Talos, and impersonation is a documented pattern that you build.
- **Keycloak**: resource and policy-based permissions (UMA), not a relationship graph.
- **ZITADEL**: groups exist in the API.

## Attack protection

| Feature                                   | AuthHero | Auth0 | Clerk | WorkOS | Logto | FusionAuth | Ory | Keycloak | ZITADEL | Better Auth |
| ----------------------------------------- | :------: | :---: | :---: | :----: | :---: | :--------: | :-: | :------: | :-----: | :---------: |
| Lockout or throttling after failed logins |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    ✅    |   ✅    |     ✅      |
| Breached-password check                   |    ❌    |  ✅   |  ✅   |   ✅   |  ✅   |     🟡     | ✅  |    –     |    –    |     ✅      |
| CAPTCHA                                   |    ❌    |  ✅   |  ✅   |   ✅   |  ✅   |     🟡     | 🟡  |    ✅    |    –    |     ✅      |
| Bot and risk detection                    |    ❌    |  ✅   |  ✅   |   ✅   |  🟡   |     🟡     |  –  |    –     |    –    |     🟡      |

- **AuthHero**: accounts lock after repeated failed passwords, and logins can be [rate limited](/customization/adapter-interfaces/rate-limit) by IP address. Breached-password settings can be saved through the Management API for Auth0 compatibility, but nothing is checked.
- **Logto**: risk signals are used for adaptive MFA.
- **FusionAuth**: breached-password checks need the Starter plan, CAPTCHA and threat detection Enterprise.
- **Ory**: CAPTCHA depends on your plan.
- **Keycloak**: can reject passwords from a list that you provide.
- **Better Auth**: risk detection (Sentinel) is part of Better Auth Infrastructure.

## Extending and integrating

| Feature                                                     | AuthHero | Auth0 | Clerk | WorkOS | Logto | FusionAuth | Ory | Keycloak | ZITADEL | Better Auth |
| ----------------------------------------------------------- | :------: | :---: | :---: | :----: | :---: | :--------: | :-: | :------: | :-----: | :---------: |
| Your code can change or stop a login                        |    ✅    |  ✅   |   –   |   🟡   |  ✅   |     ✅     | 🟡  |    ✅    |   🟡    |     ✅      |
| [Webhooks](/features/hooks)                                 |    ✅    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    –     |   ✅    |      –      |
| Visual or declarative [forms](/features/forms) inside login |    ✅    |  ✅   |   –   |   –    |  🟡   |     🟡     |  –  |    –     |    –    |      –      |
| [Log streaming](/features/log-streams-recipes)              |    🟡    |  ✅   |   –   |   ✅   |   –   |     🟡     | ✅  |    –     |   ✅    |      –      |
| Password hash import                                        |    🟡    |  ✅   |  ✅   |   ✅   |  ✅   |     ✅     | ✅  |    –     |   ✅    |     🟡      |

- **AuthHero**: [Actions](/features/actions) use Auth0's API and code format. Log streams go to any HTTP endpoint or to Amazon Data Firehose, so Datadog and Splunk need [a recipe](/features/log-streams-recipes) rather than a ready-made integration. Only bcrypt hashes can be [imported](/auth0-comparison/bulk-user-import#passwords-bcrypt-only), but [lazy migration](/auth0-comparison/lazy-migration) covers the rest.
- **WorkOS**, **Ory**, **ZITADEL**: your code runs on your own server and is called over HTTP.
- **Logto**: can collect extra profile fields at sign-up.
- **FusionAuth**: custom registration forms need the Starter plan. Events go to webhooks or Kafka.
- **Keycloak**: extended with Java providers.
- **Better Auth**: hooks run in your own code, so webhooks aren't needed. You can plug in your own password check for old hashes.

## What AuthHero doesn't have

Features that several of the others have and AuthHero lacks today. This is a
list of gaps, not a roadmap.

### Common elsewhere

| Missing                            | Who has it                                                | What you can do today                                                        |
| ---------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Breached-password check            | Auth0, Clerk, WorkOS, Logto, FusionAuth, Ory, Better Auth | Offer passkeys or passwordless login                                         |
| CAPTCHA and bot detection          | CAPTCHA in all but ZITADEL                                | Put a bot filter such as Cloudflare's in front of AuthHero                   |
| MFA recovery codes                 | All but WorkOS                                            | An administrator [removes the factor](/features/mfa#removing-mfa-for-a-user) |
| Token introspection                | All but Auth0                                             | Validate the JWT with the [published keys](/standards/rfc-7517)              |
| IdP-initiated SAML SSO             | Auth0, Clerk, WorkOS, FusionAuth, Ory, Better Auth        | Link to a page in your app that starts the login                             |
| Setup screens for a customer's SSO | Auth0, Clerk, WorkOS, FusionAuth, Ory, Better Auth        | Create the connection for them                                               |
| Email domain ownership check       | Auth0, Clerk, WorkOS, ZITADEL, Better Auth                | Verify the domain yourself before adding it to a connection                  |
| API keys for your users            | Clerk, WorkOS, Ory, Better Auth                           | Use client credentials                                                       |

### Needed in some projects

- **LDAP and Active Directory**: Auth0, FusionAuth, Keycloak and ZITADEL. AuthHero needs an identity provider that speaks OIDC or SAML.
- **Fine-grained authorization**: WorkOS, Ory and Auth0 FGA. With AuthHero you would run a separate service, such as OpenFGA.
- **Email codes, push notifications and adaptive MFA**: Auth0 has all three. Email codes are also in Logto, FusionAuth, Ory, ZITADEL and Better Auth.
- **High-security OAuth (PAR, DPoP, mTLS, CIBA)**: most complete in Keycloak and Auth0. AuthHero isn't a fit if you need FAPI.
- **Encrypted SAML assertions**: AuthHero neither reads nor sends them. See [SAML 2.0](/standards/saml-2).
- **Importing argon2, scrypt or PBKDF2 hashes**: most of the others import at least one.
- **Storing users' tokens for other services**, so that your app or an AI agent can call them: Auth0 Token Vault, WorkOS Pipes and Logto Secret Vault.
- **Guest users**: Better Auth, and through the API in FusionAuth and ZITADEL.
- **Web3 login**: Clerk and Better Auth.
- **Ready-made UI components for your own app**, such as user profile and organization switcher: Clerk and WorkOS. AuthHero has a [login widget](/customization/ui-widget/) and hosted account pages.

Beyond features, the hosted services have support teams, service-level
agreements and security certifications. If you self-host AuthHero, operations
and compliance are yours.

## Where AuthHero stands out

- **Auth0 compatibility.** Auth0's SDKs, Management API clients, Actions and Terraform provider work against AuthHero. None of the other alternatives here document that. See [Auth0 Compatibility](/architecture/auth0-compatibility).
- **Runs at the edge on your own account.** The full server runs on Cloudflare Workers with D1, with the option of [a worker and database per tenant](/deployment/cloudflare-wfp).
- **Many tenants in one installation.** Each tenant has its own users, connections, branding, domains and keys, managed from a [control plane](/customization/multi-tenancy/control-plane).
- **No plan limits when self-hosting.** SCIM, SAML, organizations and custom domains are all in the open-source version.
- **More hooks than Auth0.** Actions can run before a login screen is shown, and before and after a user is updated or deleted. See [Actions](/features/actions).
- **Nested groups with roles**, which here only Keycloak also has.

## When another service fits better

| If you want                                                    | Look at     |
| -------------------------------------------------------------- | ----------- |
| A hosted service with the widest feature set                   | Auth0       |
| Ready-made React components and the quickest start             | Clerk       |
| Enterprise SSO and SCIM added to an app that already has login | WorkOS      |
| LDAP, Kerberos or FAPI in your own data centre                 | Keycloak    |
| Relationship-based permissions at large scale                  | Ory         |
| A library inside a TypeScript app, not a separate server       | Better Auth |

## Why these services

Auth0, Clerk and WorkOS are the hosted services most teams consider. Logto,
FusionAuth, Ory, Keycloak and ZITADEL are the closest self-hosted alternatives,
and Better Auth is the common choice for TypeScript teams that want login inside
their own app.

Others you may come across:

- **Descope** and **Stytch** (owned by Twilio): hosted, close to Clerk and WorkOS.
- **Amazon Cognito**, **Microsoft Entra External ID** and **Firebase Authentication**: natural choices if you are already on that cloud.
- **Supabase Auth**: if you use Supabase as your database.
- **authentik**, **Casdoor** and **SuperTokens**: more self-hosted options. authentik is mostly used for employee single sign-on.
- **Kinde**, **PropelAuth** and **Frontegg**: hosted, aimed at B2B SaaS.

## Sources

- **AuthHero**: the source code and these docs
- **Auth0**: [documentation](https://auth0.com/docs)
- **Clerk**: [documentation](https://clerk.com/docs)
- **WorkOS**: [documentation](https://workos.com/docs)
- **Logto**: [documentation](https://docs.logto.io), [self-hosted limits](https://docs.logto.io/introduction/set-up-logto-oss)
- **FusionAuth**: [documentation](https://fusionauth.io/docs/), [plans and features](https://fusionauth.io/docs/concepts/plans-and-limits/plans-features)
- **Ory**: [documentation](https://www.ory.com/docs). The public source we read was last updated in July 2026.
- **Keycloak**: [administration guide](https://www.keycloak.org/docs/latest/server_admin/), [specifications](https://www.keycloak.org/securing-apps/specifications), [features](https://www.keycloak.org/server/features)
- **ZITADEL**: [documentation](https://zitadel.com/docs)
- **Better Auth**: [documentation](https://better-auth.com/docs)

Product names belong to their owners. AuthHero isn't affiliated with any of them.

<style>
.feature-comparison table th,
.feature-comparison table td {
  padding: 8px 10px;
  font-size: 13px;
}
.feature-comparison table th:nth-child(n + 4) {
  white-space: nowrap;
}
</style>
