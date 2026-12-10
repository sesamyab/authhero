---
"@authhero/drizzle": patch
---

On the synchronous better-sqlite3 driver, an atomic write of a single statement no longer opens its own transaction. It still waits for any open transaction on the shared connection, but a failing statement can no longer roll back an unrelated direct write that another request made in the meantime. Writes inside `data.transaction`, writes of several statements, and D1 batches are unchanged.
