---
"@authhero/admin": patch
---

The application page's login button is now called "Try login" and, without a ready custom domain, opens the login on the tenant's own host (`{tenant}.{issuer host}`) when that host answers discovery for itself. Installs without wildcard DNS or a certificate keep the previous address. The dashboard's "Login domain" and "Try login" use the same lookup.
