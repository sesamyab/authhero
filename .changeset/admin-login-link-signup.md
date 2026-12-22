---
"@authhero/admin": patch
---

The admin's test-login link uses `prompt=login` instead of `screen_hint=login`, so it still forces the login page but now shows the signup link, as real users see it.
