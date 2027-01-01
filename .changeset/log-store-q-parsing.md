---
"@authhero/cloudflare-adapter": patch
---

The R2 SQL and Analytics Engine log stores read `q` with the same tokenizer as the database adapters. A quoted value is one value, and `-field:value` and `NOT field:value` exclude. On R2 SQL, a repeated field now matches any of its values, so the logs of every linked identity are listed.
