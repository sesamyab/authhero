---
"authhero": patch
---

"Try connection" always uses the connection's saved settings, such as a new `options.callback_url`. It could run with the previous settings for up to 15 minutes after a change when the cache can't delete by prefix, as on Cloudflare.
