---
"authhero": minor
"@authhero/adapter-interfaces": minor
"@authhero/multi-tenancy": patch
---

Require the accounts of a domain to sign in through the company's Google Workspace connection. Off by default: list the domains in `options.enforced_domains` on the `google-apps` connection. The Google button then lets users choose an account and sends a Workspace account to its connection, and every other way into a protected account is refused, also through linked identities, existing sessions and refresh tokens. See the docs page "Google Workspace Enforcement" for what happens to existing sessions when you turn it on.
