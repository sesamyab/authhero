# AuthHero

**Open-source, Auth0-compatible login for your apps. Runs on Cloudflare Workers, Node.js, Docker or AWS.**

[![npm](https://img.shields.io/npm/v/authhero)](https://www.npmjs.com/package/authhero)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSING.md)

[Website](https://www.authhero.net) · [Documentation](https://docs.authhero.net) · [Coming from Auth0?](https://docs.authhero.net/auth0-comparison/) · [Discussions](https://github.com/sesamyab/authhero/discussions)

AuthHero is an OAuth 2.0 and OpenID Connect server that you host yourself. It implements the Auth0 Authentication and Management APIs, so you can keep using the Auth0 SDKs and point them at your own domain.

It handles sign-in for millions of users at [Linkfire](https://www.linkfire.com) and [Sesamy](https://sesamy.com).

## Quick start

You need [Node.js](https://nodejs.org/) 22 or later, and `openssl` or [`mkcert`](https://github.com/FiloSottile/mkcert) for the local HTTPS certificate.

```bash
npx create-authhero my-auth --template local --admin-ui --yes
cd my-auth
npm run dev
```

This creates a project with a SQLite database and starts the server. Open `https://localhost:3000/setup` to create your admin user, then sign in to the admin UI at `https://localhost:3000/admin`. The local certificate is self-signed, so your browser will warn you the first time.

Next:

- [Your first login](https://docs.authhero.net/first-login) takes you through a complete login.
- [Deploy to Cloudflare](https://docs.authhero.net/deployment/cloudflare) with `--template cloudflare`, or use [Docker](https://docs.authhero.net/deployment/docker) or [AWS](https://docs.authhero.net/deployment/aws).

## Moving from Auth0

Change the domain and keep your code:

```diff
 const auth = new Auth0Client({
-  domain: "acme.eu.auth0.com",
+  domain: "auth.acme.eu",
   clientId: "YOUR_CLIENT_ID",
 });
```

You can move your users in two ways:

- [Gradually](https://docs.authhero.net/auth0-comparison/lazy-migration): each user moves over the next time they sign in, with no password reset.
- [In bulk](https://docs.authhero.net/auth0-comparison/bulk-user-import): import users with their bcrypt password hashes.

Not everything in Auth0 is supported. Check [what AuthHero doesn't have](https://docs.authhero.net/features/comparison#what-authhero-doesn-t-have) before you start.

## Features

- **Sign-in:** passwords, email and SMS codes, magic links, passkeys, and social login with Google, Apple, Facebook, GitHub, Microsoft and Vipps
- **Enterprise:** SAML and OIDC connections, SCIM provisioning, organizations and roles
- **Standards:** OAuth 2.0 and OpenID Connect, [tested against the OpenID Foundation conformance suite](https://docs.authhero.net/standards/conformance)
- **Multi-tenant:** separate users, applications, branding and domains for each tenant
- **Extensible:** Auth0-compatible Actions, plus hooks and webhooks
- **Your database:** SQLite, Cloudflare D1, MySQL or DynamoDB

See the [full comparison](https://docs.authhero.net/features/comparison) with Auth0, Clerk, WorkOS, Logto, Keycloak, ZITADEL, Better Auth and others.

## Packages

| Package                                                       | What it is                                       |
| ------------------------------------------------------------- | ------------------------------------------------ |
| [`authhero`](packages/authhero)                               | The auth server                                  |
| [`create-authhero`](packages/create-authhero)                 | CLI that creates a new project                   |
| [`@authhero/drizzle`](packages/drizzle)                       | Database adapter for SQLite and Cloudflare D1    |
| [`@authhero/kysely-adapter`](packages/kysely)                 | Database adapter for MySQL (PlanetScale)         |
| [`@authhero/aws-adapter`](packages/aws)                       | Database adapter for DynamoDB                    |
| [`@authhero/cloudflare-adapter`](packages/cloudflare)         | Custom domains, cache and logs on Cloudflare     |
| [`@authhero/multi-tenancy`](packages/multi-tenancy)           | Tenant management and per-tenant databases       |
| [`@authhero/saml`](packages/saml)                             | SAML support                                     |
| [`@authhero/proxy`](packages/proxy)                           | Reverse proxy for your customers' custom domains |
| [`@authhero/widget`](packages/ui-widget)                      | Web component that renders the login screens     |
| [`@authhero/adapter-interfaces`](packages/adapter-interfaces) | Interfaces for writing your own adapter          |

## Contributing

Bug reports, questions and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers the development setup. Report security issues as described in [SECURITY.md](SECURITY.md).

## License

AuthHero is **dual-licensed** under [AGPL-3.0-only](LICENSE) or a commercial license —
see [LICENSING.md](LICENSING.md) for the full model and the per-package table. The
integration surfaces stay permissive on purpose: `@authhero/adapter-interfaces`,
`create-authhero` (and the apps it scaffolds), and `@authhero/widget` are **MIT**, so
using those packages on their own imposes no AGPL obligations on your code. The
AGPL-licensed packages remain subject to AGPL-3.0-only or a commercial license.

Versions published before this change remain MIT. Contributions are accepted under the
[CLA](CLA.md) — see [CONTRIBUTING.md](CONTRIBUTING.md).
