---
"authhero": minor
"@authhero/admin": patch
---

Fix `password_no_personal_info` on database connections. The comparison was the wrong way around: a password was only refused when it was itself a part of the user's email or name, so `Jane.Example1` was accepted for Jane Example.

- A password is now refused when it contains the user's `name`, `username`, `nickname`, `given_name`, `family_name`, a name in `user_metadata` or the part of the email before the `@`, or a word of these. Case and accents make no difference, and very short names are ignored. The exact rule is in the connections documentation.
- The option is now also applied at signup (the universal-login screen and `/dbconnections/signup`) and when an invitation is accepted. Before, those flows skipped it.
- A password reset checks the code first, and the code stays usable after a policy error.

The option is still off by default. Login never checks it, so existing passwords keep working.
