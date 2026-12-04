---
"@authhero/multi-tenancy": minor
"authhero": minor
"@authhero/admin": minor
"@authhero/cloudflare-adapter": patch
"@authhero/kysely-adapter": patch
---

Inherit branding, themes and the universal login template from the control plane.

- The runtime fallback adapter reads branding, the default theme and the universal login template child, then control plane, then built-in default. Branding merges field by field, so a child that overrides one value keeps inheriting the rest; the terms and privacy links and the publishing fields (`scope`, `override`, `enforce`) are not inherited. A theme is inherited as a whole row, and for a child without its own theme its own branding logo, primary colour, page background and font win over the inherited theme, so whatever a child sets itself wins. The defaults rollout and the config inheritance model carry the theme (and the rollout the template) next to branding.
- Sharing is on by default. A control plane whose children each have their own look sets `scope: "local"` on its branding (admin: Branding > Style > Child tenants); its branding, theme and template are then not inherited.
- The management API adds `GET /api/v2/branding/inherited`, which returns what a tenant inherits and which values it stores itself, and `DELETE /api/v2/branding/themes/{themeId}`. The theme and template GETs and the preview fall back to the inherited values before the built-in defaults.
- `PATCH /api/v2/branding` accepts a sparse `colors` object (no `primary` needed) and `null` for `dark_mode` and `dark_mode_toggle` to unset them, so a child can go back to the inherited value. The kysely adapter stores a `null` `dark_mode_toggle` as unset.
- A change to the control plane's branding or theme purges every cached client bundle (best effort on the Cloudflare Cache API).
- Synced tenants: a theme the tenant already has is replaced by the sync only while the parent's branding is locked (`override: "none"` or `enforce: true`).
- Admin marks each branding field "Inherited" or "Overridden", and "Reset" returns a field, the theme or the template to the inherited value.

- The WFP tenant app gives its management API the tenant's own branding, theme and template, so a first theme PATCH creates the row, `/branding/inherited` reports `own` correctly and `GET /branding` does not return merged values.

New `authhero` exports: `mergeInheritedFields`, `resolveInheritedBranding`, `resolveInheritedTheme`, `sharesBranding` and `NON_INHERITED_BRANDING_FIELDS`. `@authhero/multi-tenancy` now needs `authhero` 9.45 or later.

Setups without multi-tenancy are unchanged.

Rollout note for tenants with their own database (WFP): the theme and template are inherited only after both the control plane and the tenant worker run this version and a new defaults sync has run. Branding was already projected, so in the meantime a child can show the control plane's branding over the built-in default theme.
