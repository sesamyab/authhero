---
"authhero": minor
---

Links that outlive the request now point at the tenant's own host instead of the host the request happened to come in on.

A new helper, `getTenantBaseUrl(ctx, tenantId)`, answers "what is this tenant's public base URL?" in this order: the tenant's ready custom domain (primary first), then the tenant host the request came in on, then the platform subdomain `{tenant}.{issuer-host}` when the new `tenantSubdomains` init option (or `TENANT_SUBDOMAINS=true`) is on. Only when none applies does a link fall back to the shared host with `?tenant_id=`, exactly as before. The lookup is cached per request. The platform subdomain is never used for the control-plane tenant, and on a WFP tenant worker, where `ISSUER` already is the tenant's host, `ISSUER` is used as is.

It is used for:

- the Google Workspace `provisioning_ticket_url`;
- organization invitation links, which on the shared host now also carry `tenant_id` (before, they 404ed in multi-tenant deployments);
- password reset links and magic links, which before always went to the shared host;
- email verification, password change, MFA enrollment, SSO access, and app invite and edit tickets, now built by one shared ticket builder;
- the validation link in verification emails;
- the device flow `verification_uri`;
- try-connection, where `/authorize` and the result page now always share one host;
- uploaded branding asset URLs, which are stored;
- default avatar URLs and the sample URL in test emails.

Inbound requests on the shared host with `?tenant_id=` keep working, so links already sent stay valid. Try-connection on a custom domain or subdomain also works now: `/authorize` accepts the Try Connection client's result page on the host the request came in on. The unused `loginDomain` email variable is removed.
