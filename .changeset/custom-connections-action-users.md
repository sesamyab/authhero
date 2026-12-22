---
"authhero": minor
"@authhero/adapter-interfaces": minor
---

`api.users.ensure` now works in any custom connection whose strategy has no login handler, and gives the same user ids as Custom Token Exchange: `<strategy>|<id>`. The `allow_action_users` connection option is removed. Connections with `strategy: "external"` keep working with their existing user ids. Primaries in custom connections stay primary when an Action links accounts, also when Custom Token Exchange created them.
