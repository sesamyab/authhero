---
"@authhero/widget": patch
"authhero": patch
---

Render the `poweredByLogo.darkUrl` variant on the /u2 login page. The powered-by chip and the phone footer now emit both images and switch between them with the page's light/dark scheme; previously `darkUrl` was accepted but ignored.

The custom universal-login template's `authhero:logo` slot now resolves the logo the same way the default layout does: `theme.widget.logo_url` wins over `branding.logo_url`, and `theme.widget.logo_url_dark` is swapped in under the dark scheme. Like the default layout, the slot now rejects protocol-relative logo URLs (`//cdn.example.com/logo.svg`) and falls back to the client name; use an absolute `https:` URL instead.
