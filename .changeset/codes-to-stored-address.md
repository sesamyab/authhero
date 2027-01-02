---
"authhero": patch
"@authhero/adapter-interfaces": patch
---

Sign-in codes, magic links and password reset mails are sent to the address stored on the account, and are only accepted for that account while it has that address. A verification link is only accepted while the account has the address the link was sent to.

User lookups by email, username or phone number compare the value of the returned users, ignoring case and surrounding spaces. This includes users imports with `upsert`, the SCIM `userName` filter and the user given to `pre-screen` actions.

When the mail service refuses an address, the login page says that the email is invalid instead of answering with a 500, or shows its usual page where the message could tell whether an account exists. An `emailService` adapter can mark such an error with `code: "invalid_recipient"`.
