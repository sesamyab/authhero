---
"@authhero/adapter-interfaces": minor
"authhero": minor
"@authhero/admin": patch
---

Allow printable Unicode in group names, through SCIM `displayName` and the Management API alike. A name is 1–128 characters counted in code points, so `Säljare`, `営業チーム` and `🚀 Launch` are valid; control characters, line breaks, bidi controls, invisible format characters and unpaired surrogates are rejected with `400`. Names are stored and returned exactly as sent (no trimming or Unicode normalization) and compared exactly. Auth0 allows only printable ASCII, so such a group cannot be moved to Auth0 as it is; every name Auth0 accepts is still accepted. The rule is defined once as `groupNameError` in `@authhero/adapter-interfaces`. SCIM filters now also decode JSON `\uXXXX` escapes in string values. Compound SCIM `/Groups` filters now compare values exactly, like the targeted `displayName`/`externalId` lookups, instead of lowercasing them.
