---
"@authhero/aws-adapter": patch
"@authhero/adapter-interfaces": patch
---

`roles.create` uses the `id` it is given, like the other adapters, instead of always generating one. An id that is already taken is refused with a 409. The `RolesAdapter.create` contract now says so explicitly, and creating the admin role fails with a clear error on a custom adapter that picks its own id.
