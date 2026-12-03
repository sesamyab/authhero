---
"authhero": patch
---

Post-login actions now run for silent authentication (`prompt=none`) too: the `onExecutePostLogin` config hook and the tenant's post-login code actions get the same event and API as on an interactive login, with `event.transaction.prompt` set to `"none"`.

Nothing can be shown to the user during silent authentication, so the outcome is returned to the application as an authorization response:

- Claims set by an action are added to the tokens.
- `api.access.deny(...)`, a failing `fail_closed` action, or a 4xx `HTTPException` thrown by `onExecutePostLogin` answers `access_denied`.
- `api.multifactor.enable(...)` answers `interaction_required` unless the browser session already completed MFA, or the browser is remembered and the action allows that.
- A redirect requested by `onExecutePostLogin` answers `interaction_required`.

The browser session is kept in every case. A silent authentication is still not a login: `login_count` and `last_login` are unchanged, no login log event is written, and the template, form, page and webhook hooks of the trigger don't run.

**Before upgrading**, check your `onExecutePostLogin` config hook. It now runs on every silent authentication, so:

- a hook that redirects (for example to an impersonation or terms page) makes silent authentication answer `interaction_required` for those users;
- side effects such as sending a "user logged in" event happen on every silent authentication.

Guard anything that belongs to an interactive login with `event.transaction.prompt !== "none"`.
