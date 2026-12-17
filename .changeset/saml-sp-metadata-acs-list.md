---
"@authhero/saml": minor
---

`createSamlSpMetadata` takes `additionalAssertionConsumerServiceUrls`: further ACS URLs listed after the default one (index 1, 2, …), so an IdP configured from the metadata accepts every ACS URL the SP's AuthnRequests can carry.
