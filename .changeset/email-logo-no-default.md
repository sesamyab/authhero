---
"authhero": patch
---

Emails no longer show a broken logo for tenants without a logo of their own. A branding read could fill in the built-in AuthHero logo, a relative SVG path that mail clients can't load, and an empty logo still rendered an `<img>` because `""` is truthy in Liquid. Emails now use only an absolute http(s) logo the tenant set, and the default layout shows the tenant name as text when there is none. This applies to every email that renders the default layout (password reset by link or code, login code, magic link, email verification, invitations).
