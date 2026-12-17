---
"@authhero/admin": minor
---

Configure OIDC Back-Channel Logout on an application: a "Back-Channel Logout URI" field (https only) on the Details tab, stored as `oidc_logout.backchannel_logout_urls`.

Saving an application now sends only the fields that changed instead of the whole record, and no longer writes `client_metadata.email_validation: "disabled"` to applications that never had it set.
