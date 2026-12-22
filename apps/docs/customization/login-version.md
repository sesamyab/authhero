# The login path and the classic login (/u)

AuthHero 10.0 removed the classic, server-rendered universal login at `/u`. Every application logs in through the widget login, which is served under `/u`. The classic login was deprecated in the release before; see the [changelog](/changelog/) for that release.

## `/u` is the login path, `/u2` is deprecated

AuthHero generates every login URL under `/u`: the redirects from `/authorize`, the screens and their form actions, and the links in emails and tickets. `/u/info` is the server's built-in test callback.

`/u2` serves the same pages without redirecting, so bookmarks, emailed links, tickets and flows in progress keep working. It is deprecated, and will be removed in a future major version at the earliest. `/u2/info` is accepted as a test callback for as long as `/u2` is served.

## What was removed

- The classic pages behind the `/u` routes: `/u/login/identifier`, `/u/enter-password`, `/u/login/email-otp-challenge`, `/u/signup`, `/u/account`, `/u/impersonate`, `/u/continue`, `/u/forms/...` and the other classic pages, plus `/u/css/tailwind.css` and `/u/js/client.js`.
- The `flags.universal_login_version` tenant flag and the `client_metadata.universal_login_version` application override. Stored values are ignored; the admin drops them when it saves a tenant or application.
- The `login-migration` CLI.
- The legacy JSX components, the `tailwindCss` and `injectTailwindCSS` exports, the `authhero/styles` export, and `universalApp` in the object `init()` returns.

`/u` now serves the widget login: `/u/login/identifier`, `/u/impersonate`, `/u/continue`, `/u/forms/...` and the other paths render the widget screens. Classic paths with no widget screen (`/u/forgot-password`, `/u/pre-signup`, `/u/validate-email`) are not served.

The widget asset routes stay: `/widget/*`, `/widget/client.js`, and the `/u/widget/*` alias where the published assets (`dist/assets/u/widget`) keep the bundle. A `widgetHandler` that strips `/u/widget` keeps working.

## Upgrading

- **Allow `/u/*`.** If a proxy, firewall, WAF rule, rate limit, cache rule, log filter or analytics report selects the login by path, it must include `/u/*`. Keep `/u2/*` as well while old links can still arrive.
- **Test callbacks.** If you registered or allowlisted `/u2/info` yourself, add `/u/info`.
- **Widget.** Update `@authhero/widget` together with `authhero`. An older widget still works on `/u`, but loads each linked screen as a full page.
- **Serve the widget bundle.** The login loads the widget from `/widget/authhero-widget.esm.js`. Serve it through `widgetHandler`, or as static files under `/widget/` or `/u/widget/`. Check it before upgrading:

  ```bash
  curl -fsSIL https://login.example.com/widget/authhero-widget.esm.js
  ```

- **Tenants or applications that were on the classic login** (`universal_login_version: "1"`, upgrading from before 10.0) get the widget login. Check their theme, custom text and prompt partials first, for example with an application of the tenant before you upgrade.
- **Hooks that redirect into the login**, such as `api.redirect.sendUserTo("/u/impersonate")`, should use `/u`. Ones that still point at `/u2` keep working.
- **Links to the classic login** that AuthHero sent before 10.0 (password reset and pre-signup) no longer work; the user can request a new one.
- **Composing the routers yourself:** mount the `u2App` that `init()` returns at `/u` (and at `/u2` while you still need it), stop mounting `universalApp`, and mount `createWidgetAssetRoutes(config)` at the root (see the `authhero` package README).
