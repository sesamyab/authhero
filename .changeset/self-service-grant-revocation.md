---
"@authhero/adapter-interfaces": minor
"@authhero/kysely-adapter": minor
"@authhero/drizzle": minor
"authhero": minor
---

Let users revoke the applications they have granted access to, and make revoking a grant take effect.

- New `/u2/account/apps` page, linked from the account hub, lists the user's grants (application, granted scopes, last use) with a Revoke button. It fires `pre-screen` as `account-apps` with the `revoke-grant` operation.
- Revoking a grant, from that page or through `DELETE /api/v2/grants/{id}` and `DELETE /api/v2/grants?user_id=`, now also revokes the refresh tokens the user holds for the grant's client.
- `GrantsAdapter` gains `getById`, implemented in the kysely and drizzle adapters. Custom grants adapters need to add it.
- Fix the action buttons on the account pages, which did nothing when clicked: Unlink on linked accounts, Remove on security settings, and Rename and Remove on passkeys. Buttons rendered in rich text sit outside the widget's form, so they now submit through a shared script that posts via the widget.
