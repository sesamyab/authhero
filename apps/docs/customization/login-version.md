# Removal of the classic login (/u)

AuthHero 10.0 removed the classic, server-rendered universal login at `/u`. Every application logs in through the widget login at `/u2`, which is also served at `/u`. The classic login was deprecated in the release before; see the [changelog](/changelog/) for that release.

## What was removed

- The classic pages behind the `/u` routes: `/u/login/identifier`, `/u/enter-password`, `/u/login/email-otp-challenge`, `/u/signup`, `/u/account`, `/u/impersonate`, `/u/continue`, `/u/forms/...` and the other classic pages, plus `/u/css/tailwind.css` and `/u/js/client.js`.
- The `flags.universal_login_version` tenant flag and the `client_metadata.universal_login_version` application override. Stored values are ignored; the admin drops them when it saves a tenant or application.
- The `login-migration` CLI.
- The legacy JSX components, the `tailwindCss` and `injectTailwindCSS` exports, the `authhero/styles` export, and `universalApp` in the object `init()` returns.

`/u` now serves the same widget login as `/u2`: `/u/login/identifier`, `/u/impersonate`, `/u/continue`, `/u/forms/...` and the other paths render the `/u2` screens, and the screens link on to `/u2`. Classic paths with no `/u2` screen (`/u/forgot-password`, `/u/pre-signup`, `/u/validate-email`) are not served.

The widget asset routes stay: `/widget/*`, `/widget/client.js`, and the `/u/widget/*` alias where the published assets (`dist/assets/u/widget`) keep the bundle. A `widgetHandler` that strips `/u/widget` keeps working.

## Upgrading

- **Serve the widget bundle.** `/u2` loads the widget from `/widget/authhero-widget.esm.js`. Serve it through `widgetHandler`, or as static files under `/widget/` or `/u/widget/`. Check it before upgrading:

  ```bash
  curl -fsSIL https://login.example.com/widget/authhero-widget.esm.js
  ```

- **Tenants or applications pinned to `/u`** (`universal_login_version: "1"`) move to `/u2`. Check their theme, custom text and prompt partials on `/u2` first, for example with an application of the tenant before you upgrade.
- **Hooks that redirect into `/u`**, such as `api.redirect.sendUserTo("/u/impersonate")`, keep working, because `/u` serves the widget login. Point new hooks at `/u2`.
- **Links to `/u/...`** in your applications or email templates keep working for paths `/u2` also has. Password-reset and pre-signup links that AuthHero sent to `/u` before the upgrade no longer work; the user can request a new one.
- **Composing the routers yourself:** stop mounting `universalApp`, and mount `createWidgetAssetRoutes(config)` at the root (see the `authhero` package README).
