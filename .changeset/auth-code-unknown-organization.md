---
"authhero": patch
---

The authorization-code exchange now answers `400 invalid_request` ("Organization '<id>' not found") when the login session names an organization that doesn't exist, like the refresh-token and token-exchange grants. Before, a user allowed into every organization (`access:all_organizations`, or `admin:organizations` with `inherit_global_permissions_in_organizations`) got a token with the unknown value in `org_id`.
