---
"authhero": patch
---

Keep `email_verified` in step with the address it belongs to at social and enterprise logins.

- A login updates `email_verified` only when the identity provider sends the address that is stored for the user (ignoring case and surrounding spaces). When the provider sends another address, the stored address and its `email_verified` are both kept.
- `email_verified` is understood as a boolean and as the text `"true"` or `"false"`. Any other value, such as `0`, `"no"` or `null`, counts as `false`. The same applies to `phone_verified`.
- `"email_verified": false` from the provider is also respected for new users of connections with `set_user_root_attributes: "never_on_login"`.
- A user of a social or enterprise connection whose address is not verified is not linked with others by email. Both keep their own account until the provider reports the address as verified. This applies to `userLinkingMode: "builtin"` and to the `account-linking` template, unless the template's handler is configured with `requireVerifiedEmail: false`.
- `phone_verified` is taken only together with a phone number. When a login replaces the stored number and the provider does not say whether the new one is verified, `phone_verified` becomes `false`.
- GitHub logins say whether the email is verified. An address from the user's list of verified emails is stored with `email_verified: true`. When that list can't be read or has no verified address, the public profile address is stored with `email_verified: false`. Keep `user:email` in the connection's `scope` so that the list can be read.
