---
"authhero": patch
---

Return an OAuth `server_error` (500) when scopes and permissions cannot be resolved during token issuance, instead of issuing tokens with the requested scopes. Applies to the `/oauth/token` grants and to front-channel completion on `/authorize`.

A refresh exchange now writes rotation, the in-place idle-window update and session activity, and mints any session_transfer_token, only once issuance is authorized. A refresh request refused at that point leaves the token and its session exactly as they were.
