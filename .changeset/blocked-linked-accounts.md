---
"authhero": patch
---

A blocked linked account cannot sign in. Blocking it also ends the sessions and refresh tokens that were issued to it: a refresh answers `invalid_grant`, an authorization code of such a session is refused, and a login needs a new sign-in. The primary user and its other linked accounts are not affected. Automatic linking by email does not follow a blocked linked account to its primary user: an account with that address becomes a user of its own, unless the primary user has the same verified address. When the primary user is blocked as well, the address still leads to it and the login is refused.
