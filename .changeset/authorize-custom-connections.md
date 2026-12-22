---
"authhero": patch
---

`/authorize?connection=` answers 403 "Connection Not Found" for a custom connection whose strategy has no login handler, instead of failing with a server error. Such connections no longer stop the direct redirect to a client's only login connection.
