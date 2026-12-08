---
"authhero": patch
---

Fix the full-page Universal Login preview in the admin failing with "Failed to load preview" for a tenant that inherits its primary colour. The preview endpoint required `branding.colors.primary` in the live overrides; it now accepts a sparse `colors` object like `PATCH /api/v2/branding`, and merges the overrides into the stored branding field by field instead of replacing `colors` as a whole.
