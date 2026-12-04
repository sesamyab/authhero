---
"authhero": minor
"@authhero/widget": minor
"@authhero/adapter-interfaces": minor
"@authhero/admin": minor
---

Universal Login page chrome: header and footer bars, a new language picker and theme switch, and a template library.

- The default `/u2/` page now renders one footer bar at every width — terms and privacy links, the powered-by mark, a three-state theme switch (auto, light, dark) and the language picker — instead of floating corner chips plus a separate phone footer. On a phone the footer stacks centred. Bars are in normal flow, so they never cover the card, and the page column no longer jumps at the old 767px breakpoint: `page_layout` left/right keeps the card in place while the window narrows.
- The language picker is a native popover listing every language as a plain link (the current URL with `ui_locales` set), so it works without JavaScript and keeps the login state. It supports the keyboard and becomes a bottom sheet on a phone.
- New Liquid tags for page templates: `{% authhero:bar position="top|bottom" variant="bar|band|plain|under" %}…{% endauthhero:bar %}` with `start`/`center`/`end` zones (each element has a default zone, `zone=` overrides it), `{% auth0:footer %}` / `{% authhero:footer %}` (`auth0:footer` renders nothing in a full HTML document, as before), `{% auth0:widget surface="card|none" powered-by="inside" %}` and `{% authhero:legal variant="links|sentence" %}`. In body fragments bars are hoisted to the page edges, and a logo in a bar hides the widget's own logo. Element tags outside a bar still render the corner chips, so existing templates keep working, but the chips are deprecated and will be removed in the next major version.
- The row under the card and the language menu follow `theme.borders.widget_corner_radius`, and a logo in a bar uses `theme.widget.logo_height` (up to 30px).
- The bar text colour follows the page background by contrast (`barToneFor` in `@authhero/widget/page-chrome`), with a frosted surface over a background image.
- `@authhero/widget/page-chrome` exports the new renderers: `renderBar`, `renderHeaderBar`, `renderFooterBar`, `renderBarControls`, `renderLanguageMenu`, `renderThemeSwitch`, `renderLegalLinks`, `renderPoweredBy`, `renderBarLogo`, `parseBarVariant`, `withUiLocales` and `LANGUAGE_MENU_SCRIPT`. `renderMobileFooter` is a deprecated alias of `renderFooterBar`.
- Deprecated, still honoured: the corner chips (element tags outside a bar, `{% authhero:settings %}`, and `renderLogoChip`, `renderSettingsChip`, `renderPoweredByChip` and `renderLegalChip` in `@authhero/widget/page-chrome`), and `theme.page_background.logo_placement` (`"chip"` still hides the widget's own logo; put `{% authhero:logo %}` in a top bar to show it in a header). `branding.dark_mode_toggle` is unchanged: `false` locks the scheme and hides the theme switch on every template.
- Admin: Branding → Universal Login has a template library (Standard, Flat with header, Flat with band footer, Card with row underneath, Flat with header controls, Card with header, Minimal) in a **Start from template** select that puts the chosen layout in the editor; saving uses `PUT /api/v2/branding/templates/universal-login`. Saving a template no longer fails with a 500: the admin HTTP client now sends `PUT` bodies as JSON.
- New translated strings for the picker, theme switch and legal sentence in all eight locales.
