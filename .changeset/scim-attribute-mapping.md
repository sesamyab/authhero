---
"authhero": minor
"@authhero/admin": patch
---

Apply a connection's SCIM attribute mapping. Inbound SCIM now writes and reads users through the stored `mapping` (Auth0's `{ scim, auth0 }` format): core and enterprise-extension attributes, filtered multi-valued paths, and root profile fields or `app_metadata` / `user_metadata` paths as targets. `userName` filters and uniqueness use the mapped field, filters on unmapped attributes answer `invalidFilter`, and a PATCH `remove` clears the mapped field. Mappings are validated when written: unknown SCIM paths, identity or internal user fields and unsafe metadata paths are refused with a `400`. An empty or default mapping keeps the existing behaviour. PATCH paths qualified with the enterprise schema URN are supported, and `active` sent as the string `"False"` now deactivates the user.
