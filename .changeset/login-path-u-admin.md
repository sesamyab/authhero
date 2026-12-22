---
"@authhero/admin": patch
---

The test-login button keeps using `/u2/info`, which older AuthHero servers require; `authhero` now serves the login under `/u` and accepts both addresses.

**Upgrade note:** if a proxy or firewall in front of the auth server picks out the login by its path, allow `/u/*` as well as `/u2/*`.
