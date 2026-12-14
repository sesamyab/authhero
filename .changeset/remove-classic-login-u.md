---
"authhero": major
"@authhero/adapter-interfaces": minor
"@authhero/admin": minor
"@authhero/multi-tenancy": patch
"create-authhero": patch
---

Remove the classic universal login at `/u` (#1743, #1744). Every application now logs in through the widget login at `/u2`, which is also served at `/u`.

Removed from `authhero`:

- The classic login pages (`/u/login/identifier`, `/u/enter-password`, `/u/login/email-otp-challenge`, `/u/signup`, `/u/account`, `/u/impersonate`, `/u/continue`, `/u/forms/...`, `/u/validate-email`, `/u/pre-signup`, `/u/css/tailwind.css`, `/u/js/client.js` and the others), and `universalApp` in the object `init()` returns.
- The login-version setting: `flags.universal_login_version` on the tenant and `client_metadata.universal_login_version` on an application. Stored values are ignored, so older rows still parse. Form hooks, page hooks, `/authorize`, SAML and the connection callback always use `/u2`.
- The `login-migration` CLI.
- The legacy JSX components (`AuthLayout`, `IdentifierPage`, `Button`, `SocialButton` and the rest of the `components` exports), the `tailwindCss` and `injectTailwindCSS` exports, the `authhero/styles` export, the Storybook, and the i18next strings only those pages used. `/widget/client.js` now only carries the private-browsing check the `/u2` pages use.

`/u` now serves the same widget login as `/u2`, so hooks and links into `/u` (for example `api.redirect.sendUserTo("/u/impersonate")`) keep working and land on the `/u2` screens. Classic paths with no `/u2` screen, such as `/u/forgot-password`, `/u/pre-signup` and `/u/validate-email`, are not served.

Kept: `/widget/*`, `/widget/client.js` and the `/u/widget/*` alias for the widget bundle. The published assets keep it at `dist/assets/u/widget`, and a `widgetHandler` that strips `/u/widget` keeps working on both paths.

`@authhero/adapter-interfaces` drops `universal_login_version` from the tenant `flags` type. The admin removes the "Use the widget login (/u2)" switch and the application "Login version" select, and drops the old values when it saves. `@authhero/multi-tenancy` and `create-authhero` no longer stamp `universal_login_version: "2"` on new tenants and applications.

**Upgrading:** serve the widget bundle at `/widget/*` (through `widgetHandler`, or as static files under `/widget/` or `/u/widget/`) and check that `GET <base-url>/widget/authhero-widget.esm.js` returns it. Tenants or applications pinned to `"1"` move to `/u2`. Hooks and links into `/u` keep working; point new ones at `/u2`. Password-reset and pre-signup links sent to `/u` before the upgrade stop working; users can request new ones. If you compose the routers yourself, stop mounting `universalApp`. See https://docs.authhero.net/customization/login-version.
