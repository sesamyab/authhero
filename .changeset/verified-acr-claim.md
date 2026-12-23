---
"authhero": minor
"@authhero/adapter-interfaces": minor
---

The ID token's `acr` claim now states the level the login reached instead of repeating the first requested `acr_values` entry. It is `http://schemas.openid.net/pape/policies/2007/06/multi-factor` when the login completed MFA, together with `amr: ["mfa"]`, and is omitted otherwise. Refreshed ID tokens and silent authentication follow the browser session's MFA state. Discovery now publishes `acr_values_supported`.

Applications that expect `acr` to echo a requested value have to change: the claim is missing when the user did not complete MFA. `acr_values` still doesn't trigger MFA.
