---
"@authhero/admin": minor
---

Email provider page: add Cloudflare (no credentials; sends through the server's `emailService` adapter) plus Resend and Postmark, and drop the providers the server has no sender for (Mandrill, SendGrid, Amazon SES, SparkPost, SMTP, Azure Communication Services). A stored row with an unlisted provider name is now shown and kept on save, saving keeps only the selected provider's credential keys, and the config-inheritance fields (`scope`, `override`, `enforce`) are preserved.
