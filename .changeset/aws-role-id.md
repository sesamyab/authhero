---
"@authhero/aws-adapter": patch
---

`roles.create` uses the `id` it is given, like the other adapters, instead of always generating one. An id that is already taken is refused with a 409.
