---
"authhero": patch
---

Fix social login from a SAML login. A social button on the `/u2` login of a SAML service provider redirected back to the ACS URL with `Missing required parameter: response_type`, because the session `/samlp` creates carries no `response_type`. `/authorize?connection=X&state=Y` now resumes a live SAML login session with its stored parameters, as it does for connect, device and account sessions, and starts the social login. Since 10.0.0 every SAML login goes through `/u2`, so this hit every SAML client with social connections.
