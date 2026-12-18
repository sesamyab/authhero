---
title: OIDC RP-Initiated Logout 1.0
description: AuthHero's implementation of the OpenID Connect RP-Initiated Logout 1.0 specification.
---

# OpenID Connect RP-Initiated Logout 1.0

**Spec:** [openid.net/specs/openid-connect-rpinitiated-1_0.html](https://openid.net/specs/openid-connect-rpinitiated-1_0.html)
**Status:** Partial

RP-Initiated Logout lets a Relying Party (RP) ask the OpenID Provider (OP) to terminate the End-User's session and optionally redirect the browser back to a registered URL. AuthHero exposes the endpoint at `GET /oidc/logout` and advertises it in the discovery document as `end_session_endpoint`.

## Endpoint

```http
GET /oidc/logout
  ?id_token_hint=<signed id_token>
  &client_id=<client-id>
  &post_logout_redirect_uri=<registered-uri>
  &state=<opaque-value>
  &logout_hint=<value>           # accepted, ignored
  &ui_locales=<lang-tags>        # accepted, ignored
```

All parameters are optional; the OP MUST handle requests with any subset.

| Parameter                   | Behavior                                                                                                                                                                                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id_token_hint`             | Signed JWT previously issued to the RP. Signature is verified against the JWKS; failures return `400`. The `aud` claim identifies the client.                                                                                                                                                     |
| `client_id`                 | Identifies the client when no `id_token_hint` is supplied. When both are present, `client_id` MUST equal `aud` from the `id_token_hint`.                                                                                                                                                          |
| `post_logout_redirect_uri`  | Must be registered for the client. Compared against `allowed_logout_urls` using **Simple String Comparison** (RFC 3986 §6.2.1) per OIDC RP-Initiated Logout 1.0 §2 — exact match including query/fragment, **no** wildcards. Without `id_token_hint` or `client_id` AuthHero refuses to redirect. |
| `state`                     | Echoed back as a query parameter on the redirect. Has no effect when no redirect occurs.                                                                                                                                                                                                          |
| `logout_hint`, `ui_locales` | Accepted for spec compliance; AuthHero does not yet act on them.                                                                                                                                                                                                                                  |

## Behavior

| Scenario                                                                   | Response                                                                                                                  |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Valid `id_token_hint` and registered `post_logout_redirect_uri`            | `302` to `post_logout_redirect_uri` with `state` appended. Session is revoked, audit log written, session cookie cleared. |
| Valid `id_token_hint`, no `post_logout_redirect_uri`                       | `200` with a static "You are signed out" HTML page. Session cleared.                                                      |
| `client_id` only (no `id_token_hint`)                                      | Same as above, scoped to the client.                                                                                      |
| No parameters at all                                                       | `200` with the signed-out page. Session cookie is _not_ cleared because the tenant cannot be resolved.                    |
| `id_token_hint` signature invalid                                          | `400` — session is **not** terminated (per spec §3 the OP MUST NOT log the user out on invalid signatures).               |
| `post_logout_redirect_uri` not registered for the client                   | `400` — the OP never redirects to an unregistered URL.                                                                    |
| `client_id` and `id_token_hint.aud` disagree                               | `400`.                                                                                                                    |
| `post_logout_redirect_uri` supplied without `id_token_hint` or `client_id` | `400` — there is no client context against which to validate.                                                             |

When the registered URI itself contains a query string (e.g. `https://app.example/cb?env=prod`), the RP must request that exact URI; the redirect then preserves those query parameters and appends (or replaces) `state`.

## Session cleanup

When the request resolves a client and locates an active session — either by the `sid` claim in `id_token_hint` or the AuthHero session cookie — AuthHero:

1. Sets `revoked_at` on the session row.
2. Notifies the clients that took part in the session through [back-channel logout](/standards/backchannel-logout).
3. Writes a `SUCCESS_LOGOUT` audit event.
4. Returns `Set-Cookie` headers that clear the partitioned and non-partitioned variants of the session cookie.

If only the front-channel cookie is sent (no `id_token_hint.sid`), the cookie's session id is used as a fallback.

**Refresh tokens are not revoked.** The session is shared by every client the user signed in to, while a refresh token belongs to one client and is designed to outlive the session. An application that holds a refresh token and wants to give it up at logout revokes it at [`POST /oauth/revoke`](/standards/rfc-7009) before it sends the browser here. See [Session Management](/features/session-management#revocation) for what ends a refresh token.

## Discovery

The endpoint is advertised by default:

```json
{
  "end_session_endpoint": "https://<your-domain>/oidc/logout"
}
```

The `oidc_logout.rp_logout_end_session_endpoint_discovery` tenant flag is treated as opt-_out_: set it to `false` to suppress the entry from `/.well-known/openid-configuration` (e.g. when migrating an existing deployment that depends on `/v2/logout` only). Any other value — including unset — leaves the endpoint advertised.

## Differences from `/v2/logout`

AuthHero also ships an Auth0-compatible `GET /v2/logout` route. The two endpoints share session-revocation logic but differ on the surface:

|                       | `/oidc/logout`                                  | `/v2/logout`                                                                                                             |
| --------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Spec                  | OIDC RP-Initiated Logout 1.0                    | Auth0 proprietary                                                                                                        |
| Token-bound logout    | `id_token_hint` (signed JWT)                    | none                                                                                                                     |
| Client identification | `client_id` or `id_token_hint.aud`              | `client_id`                                                                                                              |
| Post-logout redirect  | `post_logout_redirect_uri` + echoed `state`     | `returnTo`                                                                                                               |
| Bad redirect          | `400`, no redirect                              | `400`, no redirect                                                                                                       |
| No redirect parameter | `200`, session ended                            | Session ended; redirect to an allowed `Referer`, else the client's first Allowed Logout URL (as on Auth0), else `200 OK` |
| Unknown client        | `400`                                           | `200 OK` text                                                                                                            |
| Discovery             | Advertised by default (opt-out via tenant flag) | Not advertised                                                                                                           |

Both endpoints use the same `allowed_logout_urls` registration list on the client.

## Related AuthHero documentation

- [OIDC Back-Channel Logout 1.0](/standards/backchannel-logout) — server-to-server logout notifications sent when sessions revoked here end
- [OpenID Connect Discovery](/standards/openid-connect-discovery)
- [OpenID Connect Core](/standards/openid-connect-core)
- [Session Management](/features/session-management)
- [Conformance Testing](/standards/conformance)
