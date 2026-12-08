---
"authhero": patch
---

Fix the login button flashing in the widget's fallback purple on page load. In light mode the inline dark-mode script removed the server-rendered light colours from the widget instead of keeping them, so the page showed fallback colours until the widget hydrated, and switching from dark back to light left them missing. The script now restores the server-rendered values.
