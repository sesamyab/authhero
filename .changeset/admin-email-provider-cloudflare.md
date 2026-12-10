---
"@authhero/admin": minor
---

Email provider page: add a Cloudflare option (no credentials; sends through the server's `emailService` adapter). A stored row with an unlisted provider name is now shown and kept on save, and the config-inheritance fields (`scope`, `override`, `enforce`) are preserved, so editing an inherited Cloudflare row doesn't break it.
