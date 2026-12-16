---
title: Google Workspace Enforcement
description: Require the accounts of a company's domain to sign in through its Google Workspace connection, whichever login button, linked account or existing session they use.
---

# Google Workspace Enforcement

A company that uses Google Workspace often wants its people to sign in with their work account and nothing else: no passwords, no emailed codes, no private Google accounts. Enforcement does that per domain. It is **off by default**, and turned on by listing the domain on the company's `google-apps` connection.

With enforcement on for `acme.example`:

- **The Google button finds the work account.** Users choose which Google account to use. A Workspace account of `acme.example` is sent on to the company's own connection. A private Google account signs in as before.
- **Every other way in is refused** for accounts of the domain: passwords, codes, passkeys, other identity providers, and private accounts that are linked to a work account.
- **Sessions and refresh tokens follow the same rule.** See [Existing sessions and tokens](#existing-sessions-and-tokens).

This is an AuthHero feature. Auth0 has no such option.

## Turn it on

You need a `google-apps` connection for the company, enabled on the applications its people use. See [Set up the connection](./directory-sync.md#set-up-the-connection); directory sync itself is not needed.

Then list the domains to enforce in `options.enforced_domains`. A `PATCH` replaces `options` as a whole, so read the connection first with `GET /api/v2/connections/{id}`, and send back all of its options with `enforced_domains` added. This example is complete only for a connection that has no other options, such as those for directory sync:

```http
PATCH /api/v2/connections/{id}
Content-Type: application/json

{
  "options": {
    "client_id": "…apps.googleusercontent.com",
    "domain": "acme.example",
    "domain_aliases": ["acme-labs.example"],
    "enforced_domains": ["acme.example", "acme-labs.example"]
  }
}
```

- A domain must be one of the connection's own: `domain`, `tenant_domain` or `domain_aliases`. List each one. Domains that are not listed, and subdomains, are not enforced.
- Only one connection in a tenant can enforce a domain. A second one is refused with a `400`.
- Leaving `enforced_domains` out of a later `PATCH` **keeps** the stored value, so that an older client can't turn enforcement off by accident. Send `[]` to turn it off. Secrets such as `client_secret` are kept as well.
- It is only available on `google-apps` connections.
- A tenant doesn't inherit the enforced domains of a parent tenant's connection when it has a connection of its own.

::: warning Connections with directory sync
Keep `api_enable_users`, `api_enable_groups` and the connection's domains as they are. Without `api_enable_users` the request is refused while directory sync is configured; if it isn't configured yet, the administrator's consent is deleted. Changing the domains deletes the consent too.
:::

Before you turn it on:

1. Sign in through the connection with a work account, in each application.
2. Make sure an administrator who doesn't depend on the connection can still reach the Management API. If the connection breaks, nobody in the domain can sign in until it is repaired or enforcement is turned off.
3. If existing accounts of the domain should keep their data, check that the first Workspace sign-in ends up in the right account. See [Account Linking](./account-linking.md).

## Who is protected

The rule belongs to the **tenant**, not to an application, and it looks at the **account** a login ends up in, not only at the email that was typed. An account is protected when any of these is in an enforced domain:

- its own email,
- the email of an identity that is linked to it,
- the hosted domain (`hd`) of a Google identity that is linked to it.

So a private Google account that is linked to a protected account can't be used to get into it, and a private account becomes protected when a work identity is linked to it.

An account that belongs to two enforced domains with different connections can't sign in at all, because neither connection answers for the other. The same goes for a domain that two connections enforce, if that was written directly to the database. AuthHero never picks one of them.

## How a sign-in is checked

With enforcement on in a tenant, the **Google button** (`google-oauth2`) asks Google for `prompt=select_account` and for the `openid email` scopes. When the user comes back, AuthHero checks the issuer, audience and expiry of the ID token and looks at its `hd` claim, before any user is looked up or created:

| The Google account                                                           | What happens                                                                                                                             |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace account of an enforced domain                                      | Sent on to the Workspace connection, with the email as `login_hint`. No user and no session is created for the Google button's identity. |
| Email of an enforced domain, but no `hd` (a private account with that email) | Refused.                                                                                                                                 |
| Anything else                                                                | Signs in as usual, unless it is linked to a protected account.                                                                           |

The user is refused, and not sent on, when the connection isn't enabled on the application or when it isn't clear which connection applies.

`hd` and `login_hint` in the request to Google only make it easier to pick the right account; a user can change them. What counts is the ID token that comes back to the **Workspace connection**: its `hd` must be one of that connection's domains.

[Home Realm Discovery](./home-realm-discovery.md) works as before: whoever types an address in the connection's domains goes straight to it. That includes plus-addresses such as `anna+test@acme.example`: the option that lets them [skip Home Realm Discovery](./home-realm-discovery.md#plus-addresses) is ignored for enforced domains.

A refused user sees _"Your organization requires you to sign in with your Google Workspace account."_ API clients get `access_denied`, or `invalid_grant` from a grant that exchanges a token. The tenant's log has the reason, starting with `Google Workspace sign-in required:`.

## Existing sessions and tokens

Enforcement applies as soon as the server sees the changed connection. That is at once, except on Cloudflare: cached connection settings can't all be cleared there, so turning enforcement on or off can take **up to 15 minutes** to reach every request. Sign-ins in that time may still follow the previous setting. Nothing is deleted or revoked; sessions and tokens that don't comply are not accepted.

| Issued before                                                                    | After enforcement is turned on                                                                          |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Browser session started through the Workspace connection                         | Keeps working, if it was started with a version of AuthHero that has this feature. Otherwise, as below. |
| Any other browser session of a protected account                                 | Ignored. The user signs in again; silent authentication answers `login_required`.                       |
| Refresh token issued for a sign-in through the Workspace connection              | Keeps working.                                                                                          |
| Any other refresh token of a protected account                                   | Refused with `invalid_grant`. It works again if enforcement is turned off before the token expires.     |
| Authorization code that has not been redeemed, for a sign-in that doesn't comply | Refused.                                                                                                |
| Access token or ID token                                                         | Valid until it expires. `/userinfo` accepts it until then.                                              |

For a clean start, revoke the sessions and refresh tokens of the domain's users when you turn enforcement on.

## Other grants

- **Impersonation.** A protected account can't be impersonated: the impersonator has not signed in as that person.
- **Token exchange** works while the subject token's session exists and complies.
- **Custom token exchange** can't issue tokens for protected accounts, since there is no Workspace sign-in behind it. The same applies to refresh tokens that are migrated from another authorization server.
- **Client credentials** are not affected. There is no user.

## What it does not do

Enforcement decides how people sign in. It doesn't manage the accounts:

- **Leavers.** A person who is suspended in Google can't start a new Google sign-in, but their AuthHero session and refresh tokens last until they expire. Use [directory sync](./directory-sync.md) to block them and end their sessions.
- **Existing accounts are not changed.** Passwords, linked identities and private accounts stay, they just don't open a protected account. An account may still be created by a sign-up with an address in the domain, but it can't be signed in to without the Workspace connection.
- **It ends with the connection.** Deleting the connection, or taking the domain out of `enforced_domains`, ends enforcement for the domain.
- **Multi-factor authentication** is separate. Use Google's, or the tenant's [MFA policy](./mfa.md).
- **Databases without `linked_to`.** The `@authhero/drizzle` adapter doesn't return `linked_to` when it reads a user. A login with a linked identity stays an account of its own there, and is not resolved to the account it is linked to. It gives no access to the protected account, but it is not refused either.

## See also

- [Home Realm Discovery](./home-realm-discovery.md)
- [Google Workspace Directory Sync](./directory-sync.md)
- [Account Linking](./account-linking.md)
- [Session Management](./session-management.md)
