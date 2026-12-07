---
"authhero": minor
"@authhero/admin": minor
---

AuthHero default branding and a designed dark theme.

The built-in defaults are now AuthHero's own look instead of the previous purple theme and its externally hosted logo, favicon and font:

- Palette: ink (`#18181B`) text and primary buttons on white with a warm grey page (`#F5F5F4`) in light mode; saffron (`#FFC93C`) buttons, links and focus on zinc surfaces in dark mode. `DEFAULT_THEME` now has explicit `colors_dark` and a dark page background.
- Logo, favicon and font (Familjen Grotesk, SIL Open Font License) are served by the package itself at `/u/brand/*` and `/u/fonts/*`, and ship in `dist/assets/u/` for deployments that serve static assets. No external CDN is used.
- A tenant that stores neither branding nor a theme now shows the AuthHero logo on the login and error pages.
- Unset dark values of a theme that still uses the AuthHero light palette fall back to the AuthHero dark palette. A theme with its own light colours keeps the dark palette derived from them, as before. An organization's logo, primary colour or page background now also replaces the matching dark values, so the dark scheme follows the organization.

Admin: Colors (dark) shows the colours the login page actually uses (the AuthHero dark palette or the colours derived from your light colours), marked "Default", "Derived" or "Custom". Each field and each colour group has "Reset to default". "Generate from light" fills the dark colours from the light ones only when clicked, for review before saving. Logo URL (dark) and Background Color (dark) show the logo and colour that are used when they are empty.

**Compatibility:**

- Tenants with stored branding or theme values keep them and render unchanged, in light and dark mode.
- Tenants that rely on the built-in defaults (no stored theme or branding) get the new AuthHero look, including the AuthHero logo and the new dark theme instead of colours derived from the light theme.
- Deployments that want to keep a custom look should set it on the control plane before upgrading (child tenants inherit it), or store it on each tenant that relies on the defaults.
