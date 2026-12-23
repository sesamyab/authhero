---
title: OpenID Connect Core 1.0
description: AuthHero's implementation status for the OpenID Connect Core 1.0 specification.
---

# OpenID Connect Core 1.0

**Spec:** [openid.net/specs/openid-connect-core-1_0.html](https://openid.net/specs/openid-connect-core-1_0.html)
**Status:** Partial

OpenID Connect Core layers identity semantics on top of OAuth 2.0: ID tokens, the UserInfo endpoint, and standard claims.

## Implemented

- **Authorization Code Flow** — `response_type=code`, with an ID token returned from the token endpoint.
- **Hybrid Flow** — `code id_token`, `code token`, `code id_token token`. The ID Token issued at `/authorize` carries `c_hash` (always) and `at_hash` (when an access token is co-issued) per OIDC Core §3.3.2.11; the code is exchanged at `/oauth/token`.
- **Implicit Flow response types** — `id_token` and `token id_token` are accepted, though direct implicit is discouraged.
- **ID Token** — signed JWT containing `iss`, `sub`, `aud`, `exp`, `iat`, `auth_time`, `nonce`, and `acr` when the login completed MFA. Signed with the tenant's `jwt_signing` key; RS256 is the default and EC keys produce ES256/ES384/ES512 depending on the curve.
- **Nonce** — round-tripped and validated to prevent replay.
- **`max_age` / `auth_time`** — enforced per OIDC Core §3.1.2.1; re-authentication is required when the existing session is older than `max_age`.
- **`acr_values`** — accepted as a voluntary request (§3.1.2.1); it does not trigger MFA. The ID token's `acr` is `http://schemas.openid.net/pape/policies/2007/06/multi-factor` when the login completed MFA, whether or not it was requested, and is omitted otherwise. See [Checking for MFA in the ID token](/features/mfa#checking-for-mfa-in-the-id-token).
- **UserInfo endpoint** — `GET` and `POST /userinfo`, scope-filtered (`openid`, `profile`, `email`, `address`, `phone`).
- **Standard claims** — `sub`, `email`, `email_verified`, `name`, `given_name`, `family_name`, `middle_name`, `nickname`, `preferred_username`, `profile`, `picture`, `website`, `gender`, `birthdate`, `zoneinfo`, `locale`, `phone_number`, `phone_number_verified`, `address` (per §5.1.1).
- **`prompt`** — `none`, `login`, `consent`, and `select_account` behaviors.
- **Request Objects (§6)** — `request` and `request_uri` parameters are accepted and signature-verified. See [RFC 9101 — JAR](/standards/rfc-9101).
- **Client authentication (§9)** — `client_secret_basic`, `client_secret_post`, `client_secret_jwt`, and `private_key_jwt`. See [RFC 7523](/standards/rfc-7523).

## Partial / not yet implemented

- **Pairwise subject identifiers** — only `public` subject type is supported.
- **Claims parameter** — the `claims` request parameter (OIDC Core §5.5) for requesting specific claims is partially honored (`essential` claims tracked in [#781](https://github.com/markusahlstrand/authhero/issues/781)). §5.5.1.1 requires a login to fail when it can't meet an essential `acr` request; AuthHero doesn't do that yet. The claim still states what the login reached: omitted without MFA, and the multi-factor value after MFA even if another value was requested.
- **Encrypted ID tokens / UserInfo** — JWE encryption (`id_token_encrypted_response_alg`, `userinfo_encrypted_response_alg`) is not supported.

## Related AuthHero documentation

- [OpenID Connect Discovery](/standards/openid-connect-discovery)
- [Authentication Flows](/features/authentication-flows)
- [Tokens](/entities/security/tokens)
