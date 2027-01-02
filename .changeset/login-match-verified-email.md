---
"authhero": minor
---

Match a social or enterprise login to an existing user by email only when the email is verified.

- **At the provider:** a login with `email_verified: false` is matched by the provider's id only, including the connection-scoped id and the older id without the connection.
- **In AuthHero:** the existing user's email has to be verified too.
- If another user of the same provider has the email and one of the two is not verified, the login is refused with "You cannot sign in with this account. Contact the administrator." A failed login in the tenant log says which user has the email and what an administrator can do.
- Logins that find the user by the provider's id are not affected, nor are password and passwordless logins.

Providers that send no `email_verified`:

- **`windowslive` and custom strategies (`env.STRATEGIES`):** the address counts as not verified. New users are stored with `email_verified: false` and are not linked or matched by email. Existing users keep what is stored, still sign in by their id, and stay linked.
- **All others, such as Facebook and enterprise connections:** only the existing user's email has to be verified. What is stored for new users is unchanged.

Apple's `email_verified` is now used as well.

**Before upgrading**

- **If you have a custom strategy** whose provider checks addresses, return `email_verified: true` from it, as the provider sends it. Otherwise its new users are no longer linked by email.
- Look for users that have `email_verified: false` and that a login finds by email, because their id is not the one the provider sends. They can't sign in until an administrator sets `email_verified: true`:
  - Users created ahead of their first login. The Management API stores `false` when `email_verified` is left out.
  - Users of enterprise connections whose provider sends no `email_verified`, after their ids at the provider have changed. This affects every user of a Microsoft Entra ID connection whose app registration is replaced: Entra's user ids are different for each app registration, and it sends no `email_verified`.
- Users whose id is not the provider's (for example imported ones) and whose provider does not verify the email can no longer sign in until the email is verified at the provider. An administrator can also check that it is the same person, create the user with the provider's id, without an email, and link it to the existing user.

Setting an email to verified also links the user to other accounts with that email. Do it only for users you know.
