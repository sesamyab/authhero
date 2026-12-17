---
"@authhero/admin": minor
---

Connection pages show the real URLs to register at the identity provider instead of an `{auth-domain}` placeholder: the callback URL of OAuth/OIDC connections and the ACS and SP metadata URLs of SAML connections, on the host the admin reaches the tenant on, plus a second callback/ACS URL for logins on the tenant's ready custom domain (callbacks stay on the host a login starts on). The client SSO tab gets an "IdP entity ID (issuer)" field for `addons.samlp.issuer`.
