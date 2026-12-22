---
title: The AuthHero Package
description: The three main parts of the authhero package — Auth API, Management API, and Universal Login.
---

# The AuthHero Package

The `authhero` package is a Hono.js HTTP application that contains all authentication logic. It exposes three distinct API surfaces:

## Auth API (OAuth2/OIDC)

Standard OAuth2 and OpenID Connect endpoints:

| Endpoint                                | Purpose                                        |
| --------------------------------------- | ---------------------------------------------- |
| `GET /authorize`                        | Authorization endpoint — starts the login flow |
| `POST /oauth/token`                     | Token endpoint — exchange codes for tokens     |
| `GET /userinfo`                         | Returns claims about the authenticated user    |
| `GET /.well-known/openid-configuration` | OIDC discovery document                        |
| `GET /.well-known/jwks.json`            | JSON Web Key Set for token verification        |
| `POST /oauth/revoke`                    | Revoke a refresh token and its rotation family |
| `GET /v2/logout`                        | End the user's session                         |

These endpoints implement the standard flows: authorization code (with PKCE), client credentials, refresh token, and device authorization.

## Management API

A REST API compatible with Auth0's Management API v2:

```
/api/v2/users          — User CRUD, search, role assignment
/api/v2/clients        — Application management
/api/v2/connections    — Identity provider configuration
/api/v2/roles          — Role and permission management
/api/v2/organizations  — Organization management and membership
/api/v2/resource-servers — API/audience configuration
/api/v2/hooks          — Webhook configuration
/api/v2/forms          — Custom form definitions
/api/v2/flows          — Authentication flow configuration
/api/v2/tenants        — Tenant settings
```

The Management API is secured with OAuth2 access tokens. Clients request tokens with scopes like `read:users`, `update:clients`, etc.

See [API Reference](/api/overview) for the full endpoint documentation.

## Universal Login

The user-facing authentication UI, served under `/u/`.

### /u/ — Widget-Based Login

The primary login experience, using the `@authhero/widget` web component:

- Client-side rendering with server-driven UI
- Fetches screen configuration from the Auth API
- Supports all authentication methods (password, code, social, enterprise)
- Customizable via CSS custom properties
- Compatible with Auth0's Forms API

Forms and flows configured via the Management API render through the same widget at `/u/forms/:formId/nodes/:nodeId`.

::: info
The universal login is served under `/u`. The older server-rendered login that used to be there was removed in authhero 10.0. `/u2` still serves the same screens but is [deprecated](/customization/login-version).
:::

## How It All Fits Together

```
User's Browser
     │
     ├─ /authorize ──────────────> Auth API
     │                                │
     │                                ├─ Redirect to /u/ (Universal Login)
     │                                │
     ├─ /u/ ────────────────────> Universal Login (widget loads)
     │   └─ widget fetches screen config from Auth API
     │   └─ user authenticates
     │   └─ redirect back with authorization code
     │
     ├─ /oauth/token ────────────> Auth API (exchange code for tokens)
     │
     └─ /api/v2/* ───────────────> Management API (admin operations)
```
