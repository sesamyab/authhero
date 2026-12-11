---
"authhero": minor
"@authhero/admin": patch
---

User ids of `oidc`, `okta` and `oauth2` connections now include the connection, as in Auth0: new users get `{strategy}|{connection name}|{sub}` (for example `oidc|corporate-oidc|248289761001`), like `samlp` users already do. A login matches users of its own connection only, both by id and by email.

- Existing users keep their `{strategy}|{sub}` id. A login still finds such a user when the user belongs to the connection the login comes through.
- `POST /api/v2/users` and Custom Token Exchange `setUserByConnection` on `oidc`, `okta`, `oauth2` and `samlp` connections build the same id a login does, and `POST /api/v2/users` stores the connection's name.
- The name of an `oidc`, `okta`, `oauth2` or `samlp` connection can no longer be changed (`PATCH /api/v2/connections/{id}` answers 400), as in Auth0. The admin UI shows the name of such a connection read-only.
- When a first login on an `oidc`, `okta`, `oauth2` or `samlp` connection cannot store its user because a user of another connection has the same id, email or username, the login returns to the login page with `access_denied` instead of answering with a bare 409.
- A login on an `oidc`, `okta`, `oauth2` or `samlp` connection requires a user id (subject) from the identity provider; an empty one returns to the login page with `access_denied`.
- The account pages compare identities on the full id after the provider, so ids with more than one `|` show correctly.

**Upgrade note:** someone who signs in through two `oidc`, `okta` or `oauth2` connections of the same strategy now has one user per connection, unless the users are linked. Email addresses are still unique per provider, so when the second connection asserts an email that a user of the first connection already has, the login through the second connection is refused: it returns to the login page with `access_denied`, and a failed-login log entry names the existing user and its connection. To let such a person keep signing in through both connections with one account, create the second connection's user without an email (`POST /api/v2/users` with that connection and the subject as `user_id`) and link it to the existing user (`POST /api/v2/users/{id}/identities`).
