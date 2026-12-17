---
"@authhero/cloudflare-adapter": patch
---

Fix `/stats/daily` returning 500 with Analytics Engine logs. The sampled event counts used `SUM(CASE WHEN … THEN _sample_interval ELSE 0 END)`, which the Analytics Engine SQL API rejects with a 422 ("unsupported expression type"). They now use `sumIf(_sample_interval, …)`.
