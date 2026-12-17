---
"@authhero/admin": patch
---

Mask secrets in the admin's JSON views. The Raw JSON tabs, the JSON copy and download actions and the "Try connection" result now show secret values (client secrets, passwords, tokens, private keys, provider credentials) as their first 4 characters followed by `••••••••`, so a pasted record no longer leaks them. The Management API is unchanged. Secret fields in forms gained a copy button, and a resource server's signing secret can be read from its Details tab.
