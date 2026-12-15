---
"@authhero/admin": minor
---

Edit metadata in a key-value table or as JSON. User metadata, app metadata, application metadata and organization metadata now share one editor: a table with a row per key for everyday edits, and a JSON tab to paste or copy the whole object. Nested objects and arrays are kept and shown read-only in the table. Invalid JSON and duplicate or missing keys are shown inline and block saving, and an empty value is saved as `{}`, never `null`. Organizations can now edit their metadata in the admin.
