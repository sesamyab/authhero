---
"@authhero/drizzle": patch
---

On better-sqlite3, a write made outside a transaction now waits for any transaction that is open on the shared connection, instead of running inside it and being undone if it rolls back. This covers every adapter. A write through the outer adapters inside a `transaction()` callback now fails with a timeout error, and a write through the adapters of a finished transaction is refused, as multi-statement writes already were. D1 is unchanged.
