---
"authhero": patch
---

`GET` and `PATCH /api/v2/clients/{id}/connections` now return each connection in the same shape as `/api/v2/connections`, with secret options replaced by their masked `<field>_hint` values. The connection response shaping moves to a shared `helpers/connection-secrets` module used by both routers.
