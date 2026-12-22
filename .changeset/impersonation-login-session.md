---
"authhero": minor
"@authhero/adapter-interfaces": minor
---

Impersonation is recorded on the login session, and the browser session keeps belonging to the user who signed in. No database migration is needed. Upgrade `@authhero/aws-adapter` together with `authhero` if you use it: an older version drops the new session field.

Behaviour changes for applications that use impersonation:

- Tokens carry `act.sub`, last at most one hour and come without a refresh token for every response type, including the authorization code flow with `offline_access`.
- Silent authentication from the impersonating application answers `login_required`. A new interactive login, and other applications in the same browser, continue as the user who signed in.
- Browser sessions changed to another user by an earlier version need a new sign-in.
- Third-party applications need the target user's existing consent. Device logins and logins to the account and connect pages can't be continued as another user.
- Log entries written for an impersonation have `details.impersonation` with the ids and emails of both users, and no connection. `simp` is written for both users.
- Back-channel logout tokens for impersonated logins contain `sid` without `sub`.
