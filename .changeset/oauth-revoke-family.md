---
"authhero": minor
---

`POST /oauth/revoke` now works for browser applications at logout, and revokes the whole token family.

- **Client authentication follows the `refresh_token` grant.** A client that can use its refresh token without sending its `client_secret` can now also revoke it without one. Before, a client with a stored secret got `401 invalid_client`. A wrong secret is still refused, and a `client_assertion` is now accepted and checked as at `/oauth/token`.
- **The whole rotation family is revoked**, not only the token that was sent, so a copy that was rotated before the logout stops working. The token sent may itself be rotated or expired already.
- A revocation is written to the tenant logs as `srrt`.

An unknown token, or one that belongs to another client, still gives `200` without effect.
