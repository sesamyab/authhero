---
"authhero": patch
---

Back-channel logout now reaches every client whose session ends:

- A client that joins an existing session through silent authentication (`prompt=none`) is recorded on the session, so it is notified when the session ends.
- `/v2/logout` without `returnTo` always ends the browser's sessions. It returns to an allowed Referer, else the application's first Allowed Logout URL (as on Auth0), else answers `OK`. Previously it answered `OK` without logging out.
- Blocking a user, deleting a user (Management API, self-service account deletion) and the session revocations of session transfer tokens (user mismatch, cascade revocation) send back-channel logout tokens. Deleting a user (Management API, self-service, SCIM) ends the sessions and refresh tokens of the user and of every identity linked to it, after the pre-deletion hooks approved it.
