import { describe, expect, it } from "vitest";
import {
  connectionCallbackUrl,
  samlAcsUrl,
  samlSpMetadataUrl,
} from "./callback-url";

describe("connection callback URLs", () => {
  it("puts the default callback on the tenant's host", () => {
    expect(connectionCallbackUrl("https://login.acme.example/")).toBe(
      "https://login.acme.example/login/callback",
    );
  });

  it("uses the override verbatim", () => {
    expect(
      connectionCallbackUrl(
        "https://login.acme.example",
        "https://auth.example.org/callback",
      ),
    ).toBe("https://auth.example.org/callback");
  });

  it("shows a placeholder while the host is unknown", () => {
    expect(connectionCallbackUrl(null)).toBe(
      "https://{auth-domain}/login/callback",
    );
  });

  it("builds the SAML ACS and metadata URLs with the connection", () => {
    expect(samlAcsUrl("https://acme.auth.example", "acme sso")).toBe(
      "https://acme.auth.example/login/callback?connection=acme%20sso",
    );
    expect(
      samlAcsUrl("https://acme.auth.example", "acme", "https://x/acs"),
    ).toBe("https://x/acs");
    expect(samlSpMetadataUrl("https://acme.auth.example", "acme")).toBe(
      "https://acme.auth.example/samlp/metadata?connection=acme",
    );
  });
});
