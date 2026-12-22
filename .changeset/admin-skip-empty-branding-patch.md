---
"@authhero/admin": patch
---

Don't send an empty `PATCH /api/v2/branding` when a save only changed the theme (for example picking a theme preset). The admin now skips the branding request, reads the tenant's own branding for the form instead, and leaves its branding ownership as it was, so a theme-only save no longer creates an empty branding row.
