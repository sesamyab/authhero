---
"authhero": minor
"@authhero/admin": minor
---

AuthHero default branding, a designed dark theme, and dark mode off by default.

The built-in defaults are now AuthHero's own look instead of the previous purple theme and its externally hosted logo, favicon and font:

- Palette: ink (`#18181B`) text and primary buttons on white with a warm grey page (`#F5F5F4`) in light mode; saffron (`#FFC93C`) buttons, links and focus on zinc surfaces (`#1C1C1F` card, `#111113` page) in dark mode. `DEFAULT_THEME` now has explicit `colors_dark` and a dark page background.
- Logo, favicon and font (Familjen Grotesk, SIL Open Font License) are served by the package itself at `/assets/brand/*` and `/assets/fonts/*` (next to tenant uploads, not tied to a login version), and ship in `dist/assets/assets/` for deployments that serve static assets. No external CDN is used.
- The built-in AuthHero logo, favicon, font and a "Powered by AuthHero" mark (`/assets/brand/authhero-powered-by.svg`, with a dark variant) fill every branding field a tenant leaves unset, field by field: the tenant's own value, then its control plane's, then the built-in one (the theme's logo and font win over the branding's). A fresh install looks branded without configuration, and a tenant that sets only its primary colour keeps the AuthHero assets and follows them when they change. Turn this off with `init({ builtInBranding: false })`.
- `DEFAULT_THEME` no longer sets `fonts.font_url`; the built-in font comes in as `branding.font.url`. A tenant without a stored theme that sets its own branding font now gets it (the default theme's font used to win), and `builtInBranding: false` loads no built-in font.
- A tenant's favicon still only shows on its custom domain; the shared auth domain now shows the built-in AuthHero favicon instead of none (and none with `builtInBranding: false`).
- The u2 login footer now also shows `branding.powered_by_logo_url` when the deployment sets no `poweredByLogo` in code; `poweredByLogo` still wins.

Dark mode is now opt-in, and nothing is derived from the light colours:

- With `branding.dark_mode` unset the login page is light and has no theme switch (a stored `dark_mode_toggle: true` no longer turns it on by itself). Setting `dark_mode` to `auto`, `light` or `dark` turns dark mode on, with the switch shown unless `dark_mode_toggle` is `false`.
- In the dark scheme every colour the theme leaves unset comes from the AuthHero dark palette, and the page background from the AuthHero dark background (a background image stays). A dark primary set by the tenant carries its hover and focus colours and gets a readable label.
- An organization's primary colour also replaces the dark primary (lightened until it reads on the dark card); its logo and page background replace the dark variants.

Admin: Style > Color scheme has "Off (light only)" as the default, and the visitor switch only shows while dark mode is on. Themes > Dark shows the colours the login page uses ("Default" until you set your own, then "Custom"), with "Reset to default" per field and per colour group, and the contrast warnings cover the dark palette. "Generate from light" is gone. Logo URL (dark) and Background Color (dark) show what is used when they are empty.

**Compatibility:**

- Tenants with stored branding or theme values keep them and render unchanged in light mode.
- Tenants that leave `dark_mode` unset now always get the light scheme; visitors whose system is set to dark no longer see a dark page.
- Tenants that turned dark mode on and have their own light colours but no dark colours used to get a dark palette derived from their light colours; they now get the AuthHero dark palette. To keep the old look, run `pnpm authhero login-migration freeze-dark --all [--control-plane <id>]` (try `--dry-run` first) before deploying: it stores the dark colours each such tenant used to render as its own `colors_dark`.
- `GET /api/v2/branding` returns only what the tenant stores (`{}` when nothing is stored) instead of the built-in defaults, and the admin no longer saves an unchanged built-in or inherited theme. The admin shows the built-in assets and colours as the fallbacks of empty Style fields; `GET /api/v2/branding/inherited` reports `built_in_branding`. Saving in the admin used to store the defaults as the tenant's own values, so the tenant stopped following later default changes. Tenants that saved this way keep the old default values (for example `/u/brand` logo URLs); clear them in the admin to follow the defaults again.
- Tenants that store branding without a logo, favicon, font or powered-by logo (and whose theme sets no logo or font) now show the AuthHero ones in their place. Deployments that don't want this should set `builtInBranding: false` before upgrading, or set those fields on the control plane.
- Tenants that rely on the built-in defaults (no stored theme or branding) get the new AuthHero look. Deployments that want to keep a custom look should set it on the control plane before upgrading (child tenants inherit it), or store it on each tenant that relies on the defaults.
