---
"authhero": patch
---

Return an OAuth `server_error` (500) when scopes and permissions cannot be resolved during token issuance, instead of issuing tokens with the requested scopes. Applies to the `/oauth/token` grants and to front-channel completion on `/authorize`.

Refresh-token rotation is now written only once issuance is authorized, so a refresh request refused at that point leaves the presented token unrotated and usable on retry.
