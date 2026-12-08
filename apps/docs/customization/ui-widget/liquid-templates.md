---
title: Universal Login Page Templates (Liquid)
description: Customize the Universal Login page chrome with Liquid templates — header and footer bars, composable components (logo, theme switch, language picker, legal), layouts, a template library and a full-page preview. How it differs from Auth0 and why.
---

# Universal Login Page Templates

The Universal Login **page template** controls the chrome _around_ the login widget — the header and footer bars with the logo, the theme switch, the language picker, the "powered by" mark and the terms/privacy links, the card's surface, the page layout, and any custom content you place around the card.

It is rendered with **Liquid** (the same engine as [Email Templates](/features/email-templates)), so a template can use variables, conditionals, and a small set of AuthHero **slot tags** that expand to ready-made, fully-styled components.

::: tip The mental model in one sentence
You don't author a whole HTML page — you compose a **body** out of slots and your own markup, and AuthHero wraps it in a fixed, accessible page shell.
:::

## What you control, and what you don't

AuthHero splits the page into two layers:

```text
┌─ Page shell — owned by AuthHero (fixed) ───────────────────┐
│  <!doctype html> · <head> · favicon · fonts · page CSS     │
│  background tint · dark-mode runtime · responsive layout   │
│                                                            │
│   ┌─ Body — owned by your template (Liquid) ───────────┐   │
│   │  header bar (optional)       {% authhero:bar %}    │   │
│   │                                                    │   │
│   │              ┌──────────────────────┐              │   │
│   │              │ {% auth0:widget %}   │ ← required   │   │
│   │              └──────────────────────┘              │   │
│   │                                                    │   │
│   │  footer bar: legal · powered by · theme · language │   │
│   └────────────────────────────────────────────────────┘   │
└────────────────────────────────────────────────────────────┘
```

- **The shell is fixed.** You never write `<head>`, the dark-mode runtime, the background CSS, or the responsive rules. That keeps every tenant's login accessible, secure, and consistent across upgrades — and keeps you out of CSS-and-JS authoring you'd otherwise have to maintain.
- **The body is yours.** You decide which slots render, where they go, and what custom markup sits around them.

## Why this design

The goal is a **gentle slope** from "tweak the defaults" to "fully custom", with no cliff in between:

- **Adjust the default design.** Start from the default template and rearrange or restyle the built-in components.
- **Add ready-made components.** Drop in a dark-mode toggle or a language picker as a single tag — they come pre-built, themed, and wired up (the toggle persists a cookie; the picker re-renders the page in the chosen locale). You don't reimplement them.
- **Remove what you don't want.** Delete a slot tag and that component is gone. No flag, no config — absence _is_ the configuration.
- **Go full custom.** Because the body is plain Liquid + HTML, you can ignore every slot except the required widget and build whatever you like around it.

## How this differs from Auth0

Auth0's [page template](https://auth0.com/docs/customize/login-pages/universal-login/customize-templates) is a **single Liquid layout that you own end-to-end**: you write the `<html>`/`<head>`/`<body>`, your own CSS, and drop in two magic tags — `{%- auth0:head -%}` and `{%- auth0:widget -%}`. Powerful, but you're now responsible for the whole document, and a dark-mode toggle or language switcher is something you build and maintain yourself.

AuthHero keeps the document shell and gives you **composable, pre-built slot components** instead:

|                             | Auth0                                    | AuthHero                                                                                     |
| --------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------- |
| What you author             | The whole page (`<html>`, `<head>`, CSS) | Just the **body**                                                                            |
| Magic tags                  | `auth0:head`, `auth0:widget`             | `auth0:widget` (required) + `authhero:*` component slots; `auth0:head` in full-document mode |
| Dark mode / language picker | Build it yourself                        | `{%- authhero:dark-mode-toggle -%}` / `{%- authhero:language-picker -%}`                     |
| Page CSS / runtime          | Yours to maintain                        | Managed by the shell                                                                         |
| Removing a component        | Edit your own markup                     | Delete the slot tag                                                                          |
| Bad template                | Can break the page                       | Validated on save; falls back to a working page at render                                    |

The `{%- auth0:widget -%}` tag is intentionally identical to Auth0's, so the muscle memory carries over. The `authhero:*` namespace is the additive part: batteries-included components you opt into.

### Auth0-style full-document templates

For migration, AuthHero also accepts a **full HTML document** — the Auth0 page-template shape — as an escape hatch. If your stored template contains an `<html>` element, AuthHero renders it as the entire page instead of wrapping it in the shell, and the `{%- auth0:head -%}` tag expands to the functional head essentials (page CSS, fonts, favicon, the widget script, and the dark-mode runtime):

```html
<!DOCTYPE html>
<html>
  <head>
    {%- auth0:head -%}
    <link rel="stylesheet" href="https://example.com/my-brand.css" />
  </head>
  <body>
    {%- auth0:widget -%}
  </body>
</html>
```

This means an existing Auth0 template can be pasted in and work. `auth0:head` ships the essentials the widget needs to render and theme — the page CSS (including a **centered body layout on the page background**, so a vanilla Auth0 template looks styled out of the box rather than rendering top-left on a blank page), fonts, favicon, the widget script, and the dark-mode runtime. The trade-off still mirrors Auth0: in full-document mode **you own the document**, so the default bars aren't forced on you — but every `authhero:*` tag, bars included, is available if you want to drop it in. Bars render where you put them.

::: tip Which mode am I in?
A template containing `<html>` is rendered as a **full document**. Anything else is a **body fragment** wrapped in the fixed shell (the recommended path). Most tenants should stay with fragments — reach for a full document only when migrating an Auth0 template or when you truly need to own the whole page.
:::

## The render pipeline

```mermaid
flowchart LR
  A[Tenant template body] --> L{Liquid engine}
  V[Variables<br/>branding · theme · page] --> L
  S[Slot tags<br/>auth0/authhero] --> L
  L --> B[Rendered body + hoisted bars]
  B --> Shell[Fixed page shell<br/>head · CSS · runtime]
  Shell --> P[Full login page]
```

Slot tags are real Liquid tags, so they can live inside `{% if %}` blocks and loops, and they sit alongside ordinary variable output (the `branding.logo_url` style references shown below).

In a body fragment the page is a column: an optional **header bar**, the `.ah-page` column with the card, and a **footer bar**. Bars are in normal flow — never fixed — so they can't cover the card at any width.

```text
<body class="ah-body">
  [header bar]   {% authhero:bar position="top" %}
  .ah-page       {% auth0:widget %} and anything else in the template
  [footer bar]   {% authhero:bar position="bottom" %}
</body>
```

## Tags

| Tag                                                               | What it renders                                                                                    |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `{% auth0:widget %}`                                              | **required** — the login widget. Attributes: `surface="card\|none"`, `powered-by="inside"`         |
| `{% auth0:head %}`                                                | full-document templates only — the head essentials                                                 |
| `{% authhero:bar position="top\|bottom" %}…{% endauthhero:bar %}` | a header or footer bar with `start`, `center` and `end` zones. `variant="bar\|band\|plain\|under"` |
| `{% auth0:footer %}` / `{% authhero:footer %}`                    | the default footer bar in one tag                                                                  |
| `{% authhero:logo %}`                                             | the tenant logo (or the application name)                                                          |
| `{% authhero:legal %}`                                            | terms and privacy links. `variant="sentence"` renders one sentence under the card                  |
| `{% authhero:powered-by %}`                                       | the "powered by" mark, when one is configured                                                      |
| `{% authhero:dark-mode-toggle %}`                                 | the theme switch: auto, light and dark                                                             |
| `{% authhero:language-picker %}`                                  | the language picker, when two or more languages are available                                      |
| `{% authhero:settings %}`                                         | deprecated — the theme and language corner chip                                                    |

An element whose condition isn't met renders nothing — so you can list every element and they appear only when relevant. An **unknown** tag (a typo like `authhero:lego`) also renders empty rather than erroring. `auth0:footer` is an AuthHero addition; Auth0 has no footer tag. In a full HTML document it renders nothing, so use `authhero:footer` or a bar there.

### Bars and zones

Inside a bar each element goes to a default zone, so the order in the template doesn't matter:

| Element                               | Default zone |
| ------------------------------------- | ------------ |
| `logo`, `legal`                       | `start`      |
| `powered-by`                          | `center`     |
| `dark-mode-toggle`, `language-picker` | `end`        |

Override it with `zone="start|center|end"`, e.g. `{% authhero:logo zone="center" %}`. Free HTML inside a bar goes to the `start` zone.

Variants:

- `bar` (default) — a full-width bar with a subtle line, frosted over a background image.
- `band` — a tinted full-width band, everything centred.
- `plain` — no surface. A plain header keeps its zones; a plain footer centres everything.
- `under` — as wide as the card, directly under it, instead of at the page edge.

In body fragments, bars (except `under`) are hoisted out of `.ah-page` so they span the page edge to edge. In full documents they render where you put them.

The bar's text colour follows the page background: dark text on a light background, light text on a dark one, picked by contrast (both stops of a gradient are checked). Over a background image the bar gets a frosted surface in the card colour.

On a phone (640px and below) a footer stacks centred — links, then theme and language, then powered by — and a header stays on one row.

### The language picker

The picker is a button that opens a popover listing every language as a plain link. Each link is the current URL with every parameter kept and `ui_locales` set, so it works without JavaScript (the popover is native HTML) and keeps the login state. It supports the keyboard (arrow keys, Home/End, Enter, Escape) and becomes a bottom sheet on a phone.

## The default template

This is what's served when a tenant hasn't uploaded a custom template — copy it as your starting point:

```liquid
{% auth0:widget %}
{% authhero:bar position="bottom" %}
  {% authhero:legal %}
  {% authhero:powered-by %}
  {% authhero:dark-mode-toggle %}
  {% authhero:language-picker %}
{% endauthhero:bar %}
```

## Template library

In the admin, **Branding → Universal Login** has a **Start from template** select next to Save. Picking a layout puts it in the editor (asking first if the editor holds a custom template), and **Open full preview** shows it before you save; nothing is live until you save. Each is built only from the tags above, so it follows your theme and language:

- **Standard** — the default template.
- **Flat with header** — no card (`surface="none"`). The logo on the left of a header with only the language picker on the right, terms and privacy as a sentence under the form (`authhero:legal variant="sentence"`), and powered by in a plain footer.
- **Flat with band footer** — no card, the logo above the heading, and a tinted `band` footer with everything centred.
- **Card with row underneath** — powered by in a strip at the bottom of the card (`powered-by="inside"`), and an `under` bar as wide as the card with theme and language on the left and the legal links on the right.
- **Flat with header controls** — no card. The logo on the left and theme and language on the right of a header, and a `plain` footer with small centred links.
- **Card with header** — the card, with the logo on the left and theme and language on the right of a header bar, and a footer bar with the legal links and powered-by.
- **Minimal** — just the card, with the legal links and language picker in an `under` row.

A logo in a bar replaces the widget's own logo, so it never shows twice. It uses the theme's logo height, up to 30px.

## Deprecated settings

`theme.page_background.logo_placement` predates templates. The API still accepts it, and `"chip"` still hides the widget's own logo, but the default template no longer adds a header for it. To show the logo in a header, use the **Flat with header** layout or put `{% authhero:logo %}` in your own `{% authhero:bar position="top" %}`.

## Dark mode and locking the color scheme

Dark mode is off by default: with `branding.dark_mode` unset the login page is light and the theme switch is hidden. Setting `branding.dark_mode` to `auto`, `light` or `dark` turns dark mode on and sets the default scheme, and users can then switch it with the theme switch. Their choice is kept in an `ah-dark-mode` cookie and wins over the tenant default.

In the dark scheme, every colour the theme leaves unset in `colors_dark` comes from the AuthHero dark palette; nothing is derived from the light colours. Set the dark colours that go with your brand (Branding > Themes > Dark in the admin, which also warns about low contrast).

To lock the scheme, set `branding.dark_mode_toggle: false`. The cookie is then ignored, so `dark_mode` always applies (`light` is always light, `dark` is always dark, and `auto` follows the visitor's OS setting), and the theme switch is hidden on every template.

Removing `{% authhero:dark-mode-toggle %}` from the template only hides the switch: visitors who already chose keep their choice from the cookie.

```http
PATCH /api/v2/branding
{ "dark_mode": "light", "dark_mode_toggle": false }
```

## Examples

### A header with the controls

```liquid
{% authhero:bar position="top" %}
  {% authhero:logo %}
  {% authhero:dark-mode-toggle %}
  {% authhero:language-picker %}
{% endauthhero:bar %}
{% auth0:widget %}
{% authhero:bar position="bottom" %}
  {% authhero:legal %}
  {% authhero:powered-by %}
{% endauthhero:bar %}
```

### Remove a component

Delete its tag. Just the widget, nothing else, is a valid template:

```liquid
{% auth0:widget %}
```

### Page container and `page_layout`

The body fragment is rendered inside a centred `.ah-page` column — at most 1295px wide (`--ah-page-max-width`) plus a margin on either side that shrinks with the window (`--ah-page-margin`, 16–40px), the same box the classic `/u` login uses. The theme's `page_background.page_layout` (`left` / `center` / `right`) aligns the card inside that column, and the bars' content lines up with the same edges. No breakpoint moves the card while the window is resized: it slides with the column to the minimum margin, then the card itself narrows.

Because the fragment is no longer a direct child of `<body>`, selectors like `body > .my-wrapper` need to become `.ah-page > .my-wrapper`. Full-document templates own `<body>` and are not wrapped; add `<div class="ah-page">…</div>` around your content to opt in to the same layout.

### Corner chips (deprecated)

Element tags outside a bar render the older fixed corner chips (logo top-left, settings top-right, powered by bottom-left, legal bottom-right), so templates written before bars keep working for now. The chips are deprecated and will be removed in the next major version: move the tags into an `{% authhero:bar %}`. Chips are hidden on a phone, so a chip-only template shows no links or language picker there. Override their look per tag with `style="auto|plain|pill"`:

```liquid
{%- auth0:widget -%}
{%- authhero:legal style="plain" -%}
{%- authhero:powered-by style="pill" -%}
```

The optional `.ah-widget-stack` with `.ah-above-widget` / `.ah-below-widget` regions also still works for content above and below the card.

### Branch on page context

Slot tags are real Liquid, so you can branch — for example, only show a band footer when there's no background image:

```liquid
{% auth0:widget %}
{% if page.has_background_image %}
  {% auth0:footer %}
{% else %}
  {% authhero:bar position="bottom" variant="band" %}
    {% authhero:legal %}
    {% authhero:language-picker %}
  {% endauthhero:bar %}
{% endif %}
```

### Full custom

Because the body is just Liquid + HTML, you can lay things out yourself. Only `{% auth0:widget %}` is required:

```liquid
<main class="my-layout">
  {% auth0:widget %}
</main>

{% authhero:bar position="bottom" %}
  <a href="https://support.example.com">Support</a>
  {% authhero:language-picker %}
{% endauthhero:bar %}
```

## Variables

These are available in the Liquid scope:

```liquid
{{ branding.logo_url }}          {{ branding.colors.primary }}
{{ theme.page_background.background_image_url }}
{{ client.name }}                <!-- the application name -->
{{ prompt.screen.name }}         <!-- current screen, e.g. "login-id" -->
{{ locale }}                     <!-- active language code -->

{{ page.has_background_image }}  <!-- true / false -->
{{ page.dark_mode }}             <!-- "auto" | "light" | "dark" -->
{{ page.dark_mode_toggle }}      <!-- false when the scheme is locked -->
{{ page.logo_position }}         <!-- "widget" | "chip" | "none" (deprecated setting) -->
{{ page.layout }}                <!-- "center" | "left" | "right" -->
```

`branding` and `theme` are the tenant's full Branding and Theme objects, so anything stored there is reachable.

## Validation & safety

Saving a template (`PUT`) is validated:

- It **must** mount the widget — any spelling of the tag works (`{%- auth0:widget -%}`, `{% auth0:widget %}`).
- It **must** be syntactically valid Liquid. An unclosed `{% if %}` or `{% authhero:bar %}`, or a mismatched end tag, is rejected with `400`.

At render time, if a stored template somehow fails (e.g. a variable edge case), AuthHero falls back to the **default template**, and finally to the **bare widget** — the login page can never be taken down by a template.

## Management API

```http
GET    /api/v2/branding/templates/universal-login
PUT    /api/v2/branding/templates/universal-login
DELETE /api/v2/branding/templates/universal-login
POST   /api/v2/branding/templates/universal-login/preview
```

- `GET` returns the stored template, or the AuthHero default when none is set.
- `PUT` stores a template (`{ "body": "…" }`), subject to the validation above.
- `DELETE` reverts to the default.
- `POST …/preview` renders a **full-page** preview HTML for a sample screen. It accepts optional `body`, `branding`, and `theme` overrides so an editor can preview unsaved edits:

```json
{
  "screen": "login",
  "body": "{% auth0:widget %}{% auth0:footer %}"
}
```

## Admin UI

In the admin app, **Branding → Universal Login** has the [template library](#template-library), the template editor, the tag and variable reference, and an **Open full preview** button that opens the rendered page in a new tab. Saving stores the template with `PUT /api/v2/branding/templates/universal-login`.

## See Also

- [UI Widget — Customization](/customization/ui-widget/customization) — theming the widget itself via CSS custom properties and parts
- [Universal Login](/architecture/universal-login) — the `/u2/` widget-based login architecture
- [Email Templates](/features/email-templates) — the other Liquid-rendered surface
