---
title: Universal Login
description: AuthHero's universal login system — the u2 widget-based UI.
---

# Universal Login

Universal Login is the authentication UI that users interact with when logging in. AuthHero redirects users here from the `/authorize` endpoint.

## /u/ — Widget-Based Login

The current login experience uses the `@authhero/widget`, a StencilJS web component that renders server-driven UI:

- **Server-Driven UI (SDUI)** — The server controls what screens and fields are displayed
- **Zero-deploy updates** — Change auth flows via the Management API without redeploying
- **Framework-agnostic** — Works with React, Vue, Angular, or vanilla JS
- **Customizable** — Theme via CSS custom properties
- **Auth0 Forms compatible** — Uses the same Forms API schema as Auth0

The widget fetches screen configurations from the Auth API and renders the appropriate UI (identifier, password, code entry, signup, password reset, MFA, etc.).

Forms and flows configured via the Management API (progressive profiling, custom consent, multi-step forms) render through the same widget at `/u/forms/:formId/nodes/:nodeId`, and the screens are also available as JSON from `/u/screen/:screenId`.

::: info
The universal login is served under `/u`. The older server-rendered pages that used to be there were removed in authhero 10.0. `/u2` serves the same screens so that old links, tickets and flows in progress keep working, but it is [deprecated](/customization/login-version).
:::

## "Last Used" Connection Badge

The u2 identifier and combined login screens can highlight the connection the user last logged in with — a "Last used" pill on the matching social (or passwordless) button. It is **opt-in** via the `show_last_used_connection` prompt setting (default `false`):

```http
PATCH /api/v2/prompts
{
  "show_last_used_connection": true
}
```

How it works:

- On a **successful** login (never on failure), AuthHero sets a per-tenant `{tenant_id}-last-used-connection` cookie holding only the connection name — no user id or other PII. It is `httpOnly`, `SameSite=Lax`, and lives for one year.
- On the next visit, the matching button in `provider_details` gets `last_used: true` plus a server-translated `last_used_label` ("Last used", localized in all eight locales; overridable per tenant via prompt custom text as `lastUsedText`).
- A stale cookie naming a connection that no longer exists on the client shows nothing.

Style it from outside the widget via the `button-social-badge` CSS part, or recolor it with the `--ah-color-last-used` / `--ah-color-last-used-text` custom properties — see [Widget Customization](/customization/ui-widget/customization).

## Embedding in a modal

The `/u/` pages can also run inside an `<iframe>` on the application's own site: start the flow with `response_mode=web_message`, and the pages render in a compact layout, report their height, and post the authorization response to the page. Framing is allowed only from the application's Allowed Web Origins; every other universal-login response denies framing. See [Embedded Login (iframe)](/customization/embedded-login).

## Customization

For details on customizing the login experience, see [UI Widget](/customization/ui-widget/) in the Customization section.

### Page chrome

The `/u/` page is a column: an optional header bar, the centred `.ah-page` column holding the card, and a footer bar. The default footer carries the terms and privacy links, the "powered by" mark, the theme switch (auto, light, dark) and the language picker, at every width; on a phone it stacks centred. The bars are in normal flow, so they never cover the card, and `page_layout` aligns the card inside the column without any breakpoint moving it.

The language picker's options are plain links built on the server (the current URL with `ui_locales` set), so switching language works without JavaScript and keeps the login state.

Everything around the card comes from the tenant's [page template](/customization/ui-widget/liquid-templates): header and footer bars with `start`/`center`/`end` zones, a flat or card surface, legal links as a sentence, and a template library in the admin. The older `logo_placement` setting is deprecated but still honoured.
