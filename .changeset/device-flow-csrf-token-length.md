---
"authhero": patch
---

Fix the OAuth device flow on MySQL: `/activate` and the user code submit created login sessions with a CSRF token longer than the `login_sessions.csrf_token` column.
