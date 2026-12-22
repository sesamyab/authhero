---
"@authhero/widget": patch
---

The widget recognizes links to screens under `/u` as well as `/u2`, so it keeps switching screens in place now that AuthHero serves the login under `/u`.

**Upgrade note:** update the widget together with `authhero`. If a proxy, firewall or analytics report picks out the login by its path, allow `/u/*`.
