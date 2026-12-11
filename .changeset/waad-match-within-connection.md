---
"authhero": minor
"@authhero/admin": patch
---

Microsoft Entra ID (`waad`) logins now match users of their own connection only, and use the email from Microsoft only when the connection names one directory. User ids stay `waad|{sub}`.

- A login finds a user by id only when the user belongs to the connection the login comes through, also after a lost race on a first login. A user of another connection is never signed in, updated or linked; the login returns to the login page with `access_denied` and a failed-login log entry.
- When `options.realms` is a directory (tenant) id or a domain, a login whose subject is not known yet also finds a user of the connection by email or username, if the ID token was issued by that directory (`tid` and `iss`).
- When `options.realms` is unset, `common`, `organizations`, `consumers` or not a directory id or domain, logins match the subject only and the email is stored with `email_verified: false` (also for returning users), so it is not used for account linking. A linked primary's `email_verified` is left as it is. The same applies when the token has `xms_edov: false`. With a directory id or a domain, `email_verified` comes from the token as before.
- A login without a subject is refused.
- `POST /api/v2/users` on a `waad` connection stores the connection's name, also when the caller passes the connection's id, so the login finds the user. The id stays `waad|{user_id}`.
- `options.realms` is trimmed before it is sent to Microsoft.
- The admin UI calls the `waad` field "Realms" and explains it; the docs describe the matching rule and what to do when a sign-in is refused.

**Upgrade note:** someone whose `waad` user belongs to a different connection than the one they now sign in through, or who was created in advance and signs in through a connection without a directory in Realms, is refused until an administrator sets Realms to the directory, links the identity, or moves the user. Users who signed in before through the same connection are not affected.
