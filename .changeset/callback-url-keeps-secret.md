---
"authhero": patch
---

Changing `options.callback_url` or `options.icon_url` on a connection no longer requires the client secret to be entered again. No secret is sent to either URL. This affected Google Workspace (`google-apps`) connections and connections with a custom strategy.
