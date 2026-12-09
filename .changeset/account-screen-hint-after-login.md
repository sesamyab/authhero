---
"authhero": patch
---

`GET /account` now opens the requested account screen after a login. A user without a session was sent to log in and then to `redirect_url` with an authorization code, never reaching `screen_hint=change-email` (or the account page). A social login from that login screen failed with `Missing required parameter: response_type`.

The account screens now act on the primary user when the session belongs to an identity that a post-login action linked to another account.
