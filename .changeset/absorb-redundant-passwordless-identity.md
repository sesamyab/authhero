---
"authhero": patch
---

PATCH /api/v2/users/{id}: changing a user's email to an address already held by one of its own linked passwordless (`email`) identities no longer fails with "Another user with the same email address already exists." The redundant linked identity is removed and the primary takes the address. Username-password cluster-mates and identities of other users still return 409.
