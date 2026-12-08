---
"authhero": patch
"@authhero/admin": patch
---

Remove the remaining vendor-specific defaults. Emails no longer fall back to a hard-coded support URL when the tenant has no `support_url`; the built-in templates now leave the support sentence out in that case instead of rendering an empty "Contact us" link, and the email copyright line uses the tenant name. The classic `/u` pages render inline SVG icons instead of loading an icon font from an external host. Unused locale keys are removed. The admin client "Login" button falls back to the connected auth domain instead of a hard-coded host.
