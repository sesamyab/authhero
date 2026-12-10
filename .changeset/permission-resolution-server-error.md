---
"authhero": patch
---

Return `server_error` from the token endpoint and login completion when the user's permissions can't be resolved, instead of issuing tokens without resolved permissions.
