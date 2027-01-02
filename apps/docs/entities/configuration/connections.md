---
title: Connections
description: Configure authentication methods in AuthHero including database connections, social logins (Google, Apple, Facebook, GitHub, Microsoft, Vipps), and enterprise OIDC/OAuth2 and SAML connections.
---

# Connections

Connections are authentication methods available to users, such as username/password, passwordless email/SMS codes, social logins, or enterprise identity providers that speak OpenID Connect, OAuth 2.0 or SAML 2.0.

## Connection Types

### Database Connections

Username and password authentication with AuthHero storing credentials:

```typescript
{
  "name": "Username-Password-Authentication",
  "strategy": "auth0",
  "enabled_clients": ["client_123"]
}
```

These options control the self-service parts of a database connection:

| Option                                 | Effect                                                                                                                                                                                                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `disable_signup`                       | No public signup: the universal-login signup screens (also when `/authorize` has `screen_hint=signup`) and `/dbconnections/signup` refuse new users. Server-side creation (the Management API and [Custom Token Exchange](../../features/custom-token-exchange)) still works, as in Auth0. |
| `disable_self_service_change_password` | As in Auth0: the login screens show no "Forgot password" link, the forgot-password screen sends no email, and `/dbconnections/change_password` answers `400 invalid_request`.                                                                                                              |
| `non_interactive`                      | AuthHero option. The connection's users are created only by server-side flows (Custom Token Exchange and the Management API) and sign in through [session transfer](../../features/session-transfer). See below.                                                                           |

#### Personal data in passwords

With `options.password_no_personal_info: { "enable": true }`, users of a database connection can't choose a password that contains their own name, username or email. It is off by default, as in Auth0. A refused password gives the error `password_contains_personal_info` (see [Error codes](/api/error-codes#password-policy-error-codes)).

These fields are compared:

- `name`, `username`, `nickname`, `user_metadata.name`, `user_metadata.first`, `user_metadata.last` and the part of the email before the `@`. This is the list [Auth0 documents](https://auth0.com/docs/authenticate/database-connections/password-options).
- also `given_name`, `family_name`, and `given_name`, `family_name`, `first_name` and `last_name` in `user_metadata`.

Auth0 doesn't document how the values are matched. AuthHero does it like this:

- Upper and lower case, and accents, make no difference: `José` also refuses `jose`. Letters such as `ø`, `æ` and `ß` are the same as `o`, `ae` and `ss`: `Bjørn` also refuses `bjorn`.
- The whole value and each word in it count. `Jane Example` refuses `Jane.Example1` and `MyJane2024!`.
- A value or word of four or more characters is refused anywhere in the password.
- One of three characters is refused only when no other letter is next to it: `Ann` refuses `Ann2024!`, but not `Channel24!`.
- Anything shorter, such as `Li` or an initial, is ignored. So are words that are only digits, such as `123` in `jane.123`. A whole value that is only digits, such as a member number used as the username, still counts.
- When a name or username is an email address, only the part before the `@` counts.

The rule applies when a user sets a password: signup (the universal-login screens and `/dbconnections/signup`), password reset, password-change tickets and accepted invitations. At signup only the submitted data is compared. For a password account that is linked to another account, the profile of the primary account is compared as well. Login never checks the policy, so existing passwords keep working. The Management API, [bulk imports](/auth0-comparison/bulk-user-import) and [lazy migration](/auth0-comparison/lazy-migration) store passwords without checking the connection's password policy.

#### Non-interactive database connections

With `options.non_interactive: true`, a database connection is never offered for any interactive login or account flow, even when it is enabled on an application:

- it is never the application's database connection for password login, signup or password reset, whatever its place in the connection list;
- a request that names it (`/authorize?connection=`, the `realm` on `/co/authenticate`, the `connection` field of `/dbconnections/signup` and `/dbconnections/change_password`) is refused like a connection the application doesn't enable;
- its users can't log in with a password, and no reset email is sent to them;
- an application that enables no database connection still falls back to the generic `Username-Password-Authentication` name for signup, password reset and invitations, unless the tenant's connection with that name is non-interactive. In that case those flows are refused too.

Custom Token Exchange (the `connection` user mapping, and `setUserByConnection` / `setUserById` in action profiles) and the Management API keep creating and updating its users. Enabling the connection on an application means that the application accepts [session transfers](../../features/session-transfer) for its users, not that it shows a login form for them.

Auth0 has no single option for this. The closest is combining `disable_signup` and `disable_self_service_change_password`, which still leaves password login and `/authorize?connection=` open.

### Social Connections

Third-party identity providers. The built-in strategies are `google-oauth2`, `apple`, `facebook`, `github`, `windowslive` (Microsoft accounts) and `vipps`:

```typescript
{
  "name": "google-oauth2",
  "strategy": "google-oauth2",
  "options": {
    "client_id": "google_client_id",
    "client_secret": "google_client_secret",
    "allowed_audiences": ["https://accounts.google.com"]
  }
}
```

### Enterprise Connections

Enterprise identity providers that speak OpenID Connect, OAuth 2.0 or SAML 2.0. The built-in enterprise strategies are `oidc`, `oauth2`, `okta` (handled as OIDC), `waad` (Microsoft Entra ID), `google-apps` (Google Workspace, see [Directory Sync](/features/directory-sync) and [Google Workspace Enforcement](/features/google-workspace-enforcement)) and `samlp` (any SAML 2.0 identity provider, see [SAML](#saml) below). The `oidc` strategy does not use discovery, so the endpoints are configured explicitly:

```typescript
{
  "name": "corporate-oidc",
  "strategy": "oidc",
  "options": {
    "client_id": "upstream_client_id",
    "client_secret": "upstream_client_secret",
    "authorization_endpoint": "https://idp.corp.example.com/oauth2/authorize",
    "token_endpoint": "https://idp.corp.example.com/oauth2/token",
    "userinfo_endpoint": "https://idp.corp.example.com/oauth2/userinfo",
    "scope": "openid profile email"
  }
}
```

The upstream provider redirects back to `https://{host}/login/callback` unless the connection sets `options.callback_url`. The host is stable: the tenant's own host the login came in on (one of its custom domains or its subdomain), else its subdomain when `tenantSubdomains` is on, else the shared host. It never moves to a custom domain by itself. Register the URL of each host logins start on at the provider, or pin `options.callback_url`. See [Tenant hosts and generated links](/deployment/tenant-hosts).

Users of `oidc`, `okta` and `oauth2` connections get the id `{strategy}|{connection name}|{sub}`, as in Auth0, and a login matches users of its own connection only. See [User ID Formats](/entities/identity/users#user-id-formats).

### Microsoft Entra ID

A `waad` connection signs in work and school accounts from Microsoft Entra ID (Azure AD):

```typescript
{
  "name": "contoso-entra",
  "strategy": "waad",
  "options": {
    "client_id": "app_registration_client_id",
    "client_secret": "app_registration_client_secret",
    "realms": "contoso.com"
  }
}
```

**Realms** (`options.realms`) is the directory people sign in from. Set it to the directory (tenant) ID, such as `8eaef023-2b34-4da1-9baa-8bc8c9d6a490`, or to a domain verified in that directory, such as `contoso.com`. This is recommended. Leaving it empty means `organizations`: any work or school account of any directory can sign in. `common` also lets personal Microsoft accounts in, and `consumers` only them.

How a login finds its user:

- Users get the id `waad|{sub}`, where `sub` is the subject Microsoft issues for the app registration. A login only finds users of its own connection; a user of another connection is never signed in, updated or linked by it.
- When Realms is a directory ID or a domain, a login whose subject isn't known yet also finds a user of the connection with the same email, for example a user you created in advance. This only happens when the ID token was issued by that directory (its `tid` and `iss` claims).
- When Realms is empty, `organizations`, `common`, `consumers` or a value that isn't a directory ID or domain, a login is matched by subject only. Microsoft does not verify the email of a work account in general, and anyone with an account in any directory could sign in, so the email is stored with `email_verified: false` and is never used to find or link to another account. Users who signed in before keep working: their subject doesn't change.
- When the ID token contains `xms_edov: false` (Microsoft's flag that the email's domain is not verified by its owner), the email is treated the same way.
- A login without a subject is refused.

If a sign-in is refused, the user returns to the login page with `access_denied` and the tenant logs have a failed-login entry that names the connection. It usually means another user already has the same email or Microsoft subject:

- The user exists on another connection (for example one you replaced). Sign them in through that connection, or delete or relink that user.
- The user was created in advance with an email, and Realms is not a directory. Set Realms to the directory ID or domain, so the login can find that user by email.
- To keep one account for someone who signs in through two connections, link the second identity to the existing user (`POST /api/v2/users/{id}/identities`).

## SAML

SAML 2.0 works in both directions in AuthHero:

- **AuthHero as service provider** — a `samlp` connection lets users sign in with an upstream SAML identity provider (Okta, Microsoft Entra ID, ADFS, Google Workspace, Shibboleth). AuthHero sends an `AuthnRequest`, validates the signed response and creates the user as `samlp|{connection}|{user id}`.
- **AuthHero as identity provider** — a client with the `samlp` addon can start a SAML login at `/samlp/{client_id}`, and AuthHero answers with a signed SAML response. This is configured on the application, not as a connection — see the [SAML package](/customization/saml/) and [SAML 2.0](/standards/saml-2).

### SAML Connection Example

```typescript
{
  "name": "enterprise-saml",
  "strategy": "samlp",
  "options": {
    "signInEndpoint": "https://idp.corp.example.com/saml/sso",
    "signOutEndpoint": "https://idp.corp.example.com/saml/slo",
    "signingCert": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----",
    "issuer": "https://idp.corp.example.com/saml/metadata",
    "signSAMLRequest": true,
    "signatureAlgorithm": "rsa-sha256"
  }
}
```

Or set `options.metadataUrl` (or `metadataXml`) and AuthHero fills in the endpoints, certificate and issuer from the identity provider's metadata. SAML connections need a signature verifier passed to `init({ samlVerifier })`. [Set up SAML connections →](/customization/saml/connections)

LDAP and Active Directory connections are not supported.

## Passwordless Connections

Email or SMS-based authentication without passwords:

```typescript
{
  "name": "email",
  "strategy": "email",
  "options": {
    "from": "auth@example.com",
    "subject": "Your verification code"
  }
}
```

## Custom Connections

A connection whose `strategy` is a name of your own holds users that come from
your systems instead of a login:

```json
{
  "name": "crm",
  "strategy": "crm"
}
```

Users come from [Custom Token Exchange](../../features/custom-token-exchange)
or from Actions that call
[`api.users.ensure`](../../features/hooks.md#anchoring-users-to-an-external-record-api-users-ensure).
Both give the user id `{strategy}|{id}`, so they work on the same user. Nobody
can log in with the connection unless your deployment registers a handler for
the strategy through `env.STRATEGIES`: login screens don't show it and
`/authorize?connection=` answers `403`. To move its users into an application
with [session transfer](../../features/session-transfer), enable the connection
on that application.

## Connection Configuration

Connections can be configured per application, allowing different apps to use different authentication methods. The body is the ordered list of connection ids:

```http
# Enable specific connections for an application
PATCH /api/v2/clients/{client_id}/connections

["con_database", "con_google", "con_corporate_oidc"]
```

You can also enable or disable one connection for several applications with `PATCH /api/v2/connections/{id}/clients`.

An application with no connections enabled uses every connection in the tenant.

### Several database connections on one application

An application can enable more than one database connection, as in Auth0. Password login, signup and password reset use one of them, chosen like this:

1. **The connection the request names**, when the application enables it: the `connection` parameter on `/authorize`, the `realm` of the password-realm grant on `/co/authenticate`, or the `connection` field of `/dbconnections/signup` and `/dbconnections/change_password`. A name the application doesn't enable is rejected (`/authorize` answers `403`, the others `400 invalid_request`); another connection is never used instead. The generic `Username-Password-Authentication` names a connection only when one has that exact name, and otherwise means "the default".
2. **Otherwise the application's first enabled database connection**, in the order of its connection list. The admin UI lists database connections in their own section, in that order, and marks the default.
3. **An application with no connections enabled** uses the tenant's oldest database connection, by creation time.

A login looks the user up in the chosen connection only, not across database connections. (User rows from before AuthHero recorded a database user's connection name stay visible to every connection.)

A database connection that only receives users from a [Custom Token Exchange](../../features/custom-token-exchange) profile doesn't need to be enabled on any application. Set `options.non_interactive` on it so that it is never used for password login, signup or password reset, whatever its place in an application's connection list (see [Non-interactive database connections](#non-interactive-database-connections)). To transfer its users into an application with [session transfer](../../features/session-transfer), enable it on that application.

Not implemented yet, compared with Auth0:

- **Organization logins** use the application's connections. Auth0 replaces them with the organization's enabled connections.
- **`default_directory`** (the tenant setting Auth0 uses for the `password` grant without a realm) is stored but unused: AuthHero has no `password` grant on `/oauth/token`.
- **Resuming a login with `/authorize?state=`** fills in the parameters the request leaves out from the stored login session, but not `connection`. A request that resumes a session without sending `connection` again uses the application's default database connection.

## API Reference

- [GET /api/v2/connections](/api/endpoints#get-connections)
- [POST /api/v2/connections](/api/endpoints#create-connection)
- [PATCH /api/v2/connections/:id](/api/endpoints#update-connection)
- [DELETE /api/v2/connections/:id](/api/endpoints#delete-connection)
