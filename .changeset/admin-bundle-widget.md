---
"@authhero/admin": patch
"@authhero/widget": patch
---

Bundle `@authhero/widget` into the admin instead of loading it from the auth server, so the prompt partials preview works when the server serves widget assets without CORS headers (Cloudflare static assets, CloudFront). The widget now exports its custom-elements build as `@authhero/widget/components/authhero-widget`.
