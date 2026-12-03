---
"authhero": patch
---

`ensure-username` no longer gives up when shared mailbox names are taken. After the numbered variants (`info`, `info2` … `info11`) it tries the local part plus the email domain (`info-example-shop`) and finally a random suffix (`info-3fa9c1`). When it still cannot allocate a username, it writes a `FAILED_HOOK` tenant log instead of only a console warning.
