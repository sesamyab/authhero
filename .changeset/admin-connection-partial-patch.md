---
"@authhero/admin": patch
---

Saving a connection sends only the fields that changed instead of echoing the whole record, so locked and read-only fields (`is_system`, `scope`, `override`, `enforce`, `*_hint` options) are no longer posted back and concurrent edits to other fields are not overwritten. A changed `options` object is still sent whole, as the API replaces it.
