---
"authhero": patch
---

Return an OAuth `server_error` (500) when scopes and permissions cannot be resolved during token issuance, instead of issuing tokens with the requested scopes. Applies to the `/oauth/token` grants and to front-channel completion on `/authorize`.
