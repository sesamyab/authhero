// Core SAML functionality without LocalSamlSigner and LocalSamlVerifier, so
// that importing it never pulls xml-crypto into a bundle.

// Types
export * from "./types";

// Core functionality
export * from "./helpers";

// Service-provider side (AuthHero federating to an upstream IdP)
export * from "./sp";
export * from "./response";
export * from "./verifier";

// Identity-provider side request handling
export * from "./idp";

// Signing interface only; LocalSamlSigner is in @authhero/saml/local-signer
export * from "./signer";
