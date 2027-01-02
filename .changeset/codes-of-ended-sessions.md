---
"authhero": patch
---

An authorization code is refused when the session of its sign-in was revoked or deleted after the code was issued. A login that is still in progress can't go on with such a session either: the browser returns to the app with `error=access_denied`.
