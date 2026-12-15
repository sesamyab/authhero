---
"@authhero/adapter-interfaces": minor
"authhero": minor
---

Add the tenant flag `flags.reject_unknown_user_connections`, off by default. With it on, `POST /api/v2/users` answers `400 inexistent_connection` ("The connection does not exist.") for a `connection` the tenant doesn't have, as Auth0 does. A connection can be named by name or id. `email`, `sms` and `Username-Password-Authentication` are accepted when the tenant has a connection of that type, whatever it is called.

With the flag off such a request still creates the user. Its tenant log entry now has the description `User created with unknown connection` instead of `User created`, and the requested name in `connection`, so `type:sapi description:"User created with unknown connection"` lists the requests the flag would refuse.
