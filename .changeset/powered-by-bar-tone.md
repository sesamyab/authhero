---
"@authhero/widget": patch
"authhero": patch
---

Show the powered-by logo variant that suits the page background. On a solid page background the footer bar already takes its text colour from the background; the powered-by logo now follows the same tone instead of the color scheme, so a dark page in light mode shows the dark-mode logo (`powered_by_logo_url_dark`) rather than a dark logo on a dark bar. Where the footer sits on the card (the phone layout without a background image, `surface="none"`, or powered-by inside the card) the logo still follows the color scheme. Tenants without a dark powered-by logo are unaffected.
