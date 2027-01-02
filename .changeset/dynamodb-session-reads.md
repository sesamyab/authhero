---
"@authhero/aws-adapter": patch
---

`sessions.get` reads strongly consistently, so a session that was just stored is always found.
