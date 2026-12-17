---
"@authhero/admin": patch
---

Keep the HTTP status of a refused request on multi-tenant deployments. The organization-scoped client dropped it, so a "not set up yet" 404 showed as an error: a Google Workspace connection without directory sync showed "Directory provisioning configuration not found" instead of the **Enable directory sync** button, and a connection without SCIM failed the same way. Other checks for a missing route or a refusal (universal login template, tenant operations, rollouts, tenant deployment options and creation limit, inherited branding) now read the status the same way.
