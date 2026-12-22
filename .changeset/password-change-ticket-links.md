---
"authhero": patch
---

Fix links issued by `POST /api/v2/tickets/password-change`. Opening the link now leads to the form for setting a new password, instead of the page that asks for a reset email. The link changes the password of the ticket's user only, and a link that can't be used for that user is refused without being used up. The email address is marked as verified only when `mark_email_as_verified` is set.
