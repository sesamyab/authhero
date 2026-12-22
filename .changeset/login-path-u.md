---
"authhero": minor
---

The universal login is now served under `/u`. Every URL AuthHero generates starts with `/u`: the redirects from `/authorize`, screens and form actions, and the links in emails and tickets. `/u/info` is the built-in test callback.

`/u2` is deprecated, to be removed in a future major version at the earliest. It still serves the same pages without redirecting, so old links, tickets and logins in progress keep working, and `/u2/info` is still accepted.

**Upgrade note:** if a proxy, firewall, rate limit, cache rule, log filter or analytics report picks out the login by its path, allow `/u/*`. Keep `/u2/*` allowed as long as old links can arrive.
