---
"@authhero/adapter-interfaces": minor
"authhero": minor
"@authhero/admin": minor
"@authhero/drizzle": patch
"@authhero/kysely-adapter": patch
---

Database connections get two new options, both stored in the connection options (no migration):

- `options.non_interactive`: the connection's users are created only by server-side flows (custom token exchange, including its action profiles, and the Management API) and sign in through session transfer. The connection is never offered for password login, signup or password reset, whatever its place in an application's connection list, and `/authorize?connection=`, the `/co/authenticate` realm and `/dbconnections` refuse it like a connection the application doesn't enable. Enabling it on an application lets that application accept session transfers for its users.
- `options.disable_self_service_change_password` (Auth0): hides the "Forgot password" link, sends no reset email and makes `/dbconnections/change_password` answer `400 invalid_request`.

Auth0 parity for `disable_signup`: `screen_hint=signup` no longer overrides it on the universal-login signup screens, and custom token exchange creates users in a connection with `disable_signup` (or `non_interactive`) whether or not the exchange application enables that connection. When a validate-registration hook, action or webhook, or a pre-registration hook or action, refuses a user created by custom token exchange, the token endpoint answers with an OAuth error body (`access_denied`).

Both options are available in the admin UI's database connection settings.
