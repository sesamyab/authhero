---
"@authhero/admin": patch
---

Fix broken images in two admin previews. The Universal Login preview opened in a new tab now resolves server-relative URLs (the built-in logo, powered-by mark, font and widget script) against the API origin, as the inline preview does. The email template preview now shows a logo only when it is an absolute http(s) URL, as sent emails do, so the built-in relative logo no longer renders as a broken image.
