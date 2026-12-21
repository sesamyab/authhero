---
"authhero": patch
---

Don't render custom-strategy connections that have no login handler as buttons on the universal login (u2) identifier and login screens. A connection whose strategy is neither built-in nor registered through the `STRATEGIES` env (for example one created in the admin UI with a free-text strategy and empty options) can't complete a login — its button would throw "Strategy not found" — so it is now hidden unless it explicitly sets `show_as_button: true`. Built-in social/enterprise providers, custom OAuth2/OIDC strategies registered via `STRATEGIES`, home-realm-discovery routing and passwordless behaviour are unchanged.
