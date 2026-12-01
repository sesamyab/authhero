---
"authhero": patch
---

Use a default dark page background (`#111827`) on the login page in dark mode when the tenant has no dark background configured and the light background is a plain light colour, so the dark-mode toggle and language picker stay visible. Explicit dark backgrounds, pages with a background image, and tenants with an already dark background are unchanged.
