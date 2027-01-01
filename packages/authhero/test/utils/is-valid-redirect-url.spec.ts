import { describe, it, expect } from "vitest";
import {
  AuthorizationResponseType,
  CodeChallengeMethod,
} from "@authhero/adapter-interfaces";
import {
  allowsAnyLoopbackPort,
  isValidRedirectUrl,
} from "../../src/utils/is-valid-redirect-url";

describe("isValidRedirectUrl", () => {
  describe("valid redirect URLs", () => {
    const validUrls = [
      "https://example.com",
      "https://example.com/",
      "https://example.com/callback",
      "https://example.com/callback?param=value",
      "https://sub.example.com/callback",
      "http://localhost",
      "http://localhost:3000",
      "http://localhost:3000/callback",
      "com.example.app://",
      "com.example.app://callback",
      "myapp://",
      "myapp://callback",
    ];

    validUrls.forEach((url) => {
      it(`should allow ${url}`, () => {
        expect(isValidRedirectUrl(url, validUrls)).toBe(true);
      });
    });
  });

  describe("query parameter matching", () => {
    it("rejects an added query parameter not present in the registration", () => {
      // OIDC conformance `oidcc-redirect-uri-query-added`: registered URI has no
      // query string, request adds one — must not match.
      expect(
        isValidRedirectUrl("https://example.com/callback?evil=1", [
          "https://example.com/callback",
        ]),
      ).toBe(false);
    });

    it("rejects an extra query parameter alongside a registered one", () => {
      expect(
        isValidRedirectUrl("https://example.com/callback?a=1&b=2", [
          "https://example.com/callback?a=1",
        ]),
      ).toBe(false);
    });

    it("requires registered query parameters to be present and unchanged", () => {
      expect(
        isValidRedirectUrl("https://example.com/callback", [
          "https://example.com/callback?a=1",
        ]),
      ).toBe(false);

      expect(
        isValidRedirectUrl("https://example.com/callback?a=2", [
          "https://example.com/callback?a=1",
        ]),
      ).toBe(false);
    });

    it("allows an exact query string match", () => {
      expect(
        isValidRedirectUrl("https://example.com/callback?a=1&b=2", [
          "https://example.com/callback?a=1&b=2",
        ]),
      ).toBe(true);
    });

    it("ignores query parameter ordering", () => {
      expect(
        isValidRedirectUrl("https://example.com/callback?b=2&a=1", [
          "https://example.com/callback?a=1&b=2",
        ]),
      ).toBe(true);
    });
  });

  describe("wildcard path matching", () => {
    it("should allow wildcard paths when configured", () => {
      expect(
        isValidRedirectUrl(
          "https://example.com/callback",
          ["https://example.com/*"],
          { allowPathWildcards: true },
        ),
      ).toBe(true);
    });

    it("should not allow wildcard paths when not configured", () => {
      expect(
        isValidRedirectUrl("https://example.com/callback", [
          "https://example.com/*",
        ]),
      ).toBe(false);
    });
  });

  describe("subdomain wildcard matching", () => {
    describe("when allowSubDomainWildcards is true", () => {
      it("should match wildcard domains", () => {
        expect(
          isValidRedirectUrl(
            "https://app.example.com/callback",
            ["https://*.example.com/callback"],
            { allowSubDomainWildcards: true },
          ),
        ).toBe(true);

        expect(
          isValidRedirectUrl(
            "https://api.example.com/callback",
            ["https://*.example.com/callback"],
            { allowSubDomainWildcards: true },
          ),
        ).toBe(true);

        expect(
          isValidRedirectUrl(
            "https://sub.domain.example.com",
            ["https://*.example.com"],
            { allowSubDomainWildcards: true },
          ),
        ).toBe(true);
      });

      it("should match Vercel-style subdomain URLs", () => {
        // Test basic subdomain wildcard first
        expect(
          isValidRedirectUrl(
            "https://test.example.com",
            ["https://*.example.com"],
            { allowSubDomainWildcards: true },
          ),
        ).toBe(true);

        // Test the specific Vercel case with exact path
        expect(
          isValidRedirectUrl(
            "https://account-drr49y1tn.vercel.example.com/subscriptions/acme",
            ["https://*.vercel.example.com/subscriptions/acme"],
            { allowSubDomainWildcards: true },
          ),
        ).toBe(true);
      });

      it("should match exact domains when wildcard is used", () => {
        expect(
          isValidRedirectUrl(
            "https://example.com/callback",
            ["https://*.example.com/callback"],
            { allowSubDomainWildcards: true },
          ),
        ).toBe(true);
      });

      it("should work with both path and subdomain wildcards", () => {
        expect(
          isValidRedirectUrl(
            "https://app.example.com/some/path",
            ["https://*.example.com/*"],
            { allowPathWildcards: true, allowSubDomainWildcards: true },
          ),
        ).toBe(true);
      });
    });

    describe("when allowSubDomainWildcards is false or not set", () => {
      it("should not match wildcard domains by default", () => {
        expect(
          isValidRedirectUrl("https://app.example.com/callback", [
            "https://*.example.com/callback",
          ]),
        ).toBe(false);

        expect(
          isValidRedirectUrl(
            "https://api.example.com/callback",
            ["https://*.example.com/callback"],
            { allowSubDomainWildcards: false },
          ),
        ).toBe(false);

        expect(
          isValidRedirectUrl(
            "https://account-drr49y1tn.vercel.example.com/subscriptions/acme",
            ["https://*.vercel.example.com/subscriptions/acme"],
          ),
        ).toBe(false);
      });

      it("should only match exact hostnames", () => {
        expect(
          isValidRedirectUrl("https://example.com/callback", [
            "https://example.com/callback",
          ]),
        ).toBe(true);

        expect(
          isValidRedirectUrl("https://app.example.com/callback", [
            "https://app.example.com/callback",
          ]),
        ).toBe(true);
      });
    });

    describe("security validations", () => {
      it("should not match invalid wildcard patterns even when enabled", () => {
        expect(
          isValidRedirectUrl("https://evil.com", ["https://*.example.com"], {
            allowSubDomainWildcards: true,
          }),
        ).toBe(false);

        expect(
          isValidRedirectUrl(
            "https://example.com.evil.com",
            ["https://*.example.com"],
            { allowSubDomainWildcards: true },
          ),
        ).toBe(false);
      });

      it("should not allow wildcard matching for non-HTTP(S) protocols", () => {
        expect(
          isValidRedirectUrl(
            "file://test.example.com",
            ["file://*.example.com"],
            { allowSubDomainWildcards: true },
          ),
        ).toBe(false);

        expect(
          isValidRedirectUrl(
            "ftp://test.example.com",
            ["ftp://*.example.com"],
            { allowSubDomainWildcards: true },
          ),
        ).toBe(false);
      });

      it("should require proper domain structure for wildcards", () => {
        // Wildcard domain must have at least one dot after the *
        expect(
          isValidRedirectUrl("https://test.com", ["https://*.com"], {
            allowSubDomainWildcards: true,
          }),
        ).toBe(false);
      });
    });
  });

  describe("port matching", () => {
    const wildcards = {
      allowPathWildcards: true,
      allowSubDomainWildcards: true,
    };

    it.each([
      // [url, registered, expected]
      ["http://localhost:3000/cb", "http://localhost:3000/cb", true],
      ["http://localhost:9999/cb", "http://localhost:3000/cb", false],
      ["http://localhost/cb", "http://localhost:3000/cb", false],
      ["http://localhost:3000/cb", "http://localhost/cb", false],
      ["https://host.example/cb", "https://host.example:443/cb", true],
      ["https://host.example:443/cb", "https://host.example/cb", true],
      ["http://host.example:80/cb", "http://host.example/cb", true],
      ["https://host.example:8443/cb", "https://host.example/cb", false],
      ["https://host.example:80/cb", "https://host.example/cb", false],
      ["http://host.example:443/cb", "http://host.example/cb", false],
      // Path wildcard
      ["https://host.example:8443/a/b", "https://host.example:8443/*", true],
      ["https://host.example:443/a/b", "https://host.example/*", true],
      ["https://host.example:8443/a/b", "https://host.example/*", false],
      ["https://host.example/a/b", "https://host.example:8443/*", false],
      // Subdomain wildcard, including the apex it also covers
      [
        "https://a.host.example:8443/cb",
        "https://*.host.example:8443/cb",
        true,
      ],
      ["https://a.host.example:443/cb", "https://*.host.example/cb", true],
      ["https://a.host.example:8443/cb", "https://*.host.example/cb", false],
      ["https://host.example:8443/cb", "https://*.host.example/cb", false],
      ["https://a.host.example/cb", "https://*.host.example:8443/cb", false],
      // Both wildcards
      ["https://a.host.example:8443/x", "https://*.host.example:8443/*", true],
      ["https://a.host.example:8443/x", "https://*.host.example/*", false],
      // Custom schemes have no default port
      ["com.example.app://callback", "com.example.app://callback", true],
      ["com.example.app://callback:1", "com.example.app://callback", false],
      // A port can't be a wildcard
      ["http://localhost:3000/cb", "http://localhost:*/cb", false],
    ])("%s against %s: %s", (url, registered, expected) => {
      expect(isValidRedirectUrl(url, [registered], wildcards)).toBe(expected);
    });

    it("accepts a URL when any registered entry has its port", () => {
      expect(
        isValidRedirectUrl("http://localhost:5173/cb", [
          "http://localhost:3000/cb",
          "http://localhost:5173/cb",
        ]),
      ).toBe(true);
    });
  });

  describe("any port on a loopback callback", () => {
    const options = {
      allowPathWildcards: true,
      allowSubDomainWildcards: true,
      allowAnyLoopbackPort: true,
    };

    it.each([
      ["http://127.0.0.1:51004/cb", "http://127.0.0.1/cb", true],
      ["http://[::1]:51004/cb", "http://[::1]/cb", true],
      ["http://localhost:51004/cb", "http://localhost/cb", true],
      // A registered port is still pinned
      ["http://127.0.0.1:51004/cb", "http://127.0.0.1:3000/cb", false],
      // Everything but the port must match
      ["http://localhost:51004/cb", "http://127.0.0.1/cb", false],
      ["http://127.0.0.1:51004/other", "http://127.0.0.1/cb", false],
      ["http://127.0.0.1:51004/cb?a=1", "http://127.0.0.1/cb", false],
      ["https://127.0.0.1:51004/cb", "http://127.0.0.1/cb", false],
      // Only http on a loopback host, without a wildcard
      ["https://127.0.0.1:51004/cb", "https://127.0.0.1/cb", false],
      ["http://127.0.0.1:51004/cb", "http://127.0.0.1/*", false],
      ["http://host.example:51004/cb", "http://host.example/cb", false],
      [
        "http://localhost.example:51004/cb",
        "http://localhost.example/cb",
        false,
      ],
      ["http://a.localhost:51004/cb", "http://a.localhost/cb", false],
      ["http://127.0.0.1@host.example:51004/cb", "http://127.0.0.1/cb", false],
    ])("%s against %s: %s", (url, registered, expected) => {
      expect(isValidRedirectUrl(url, [registered], options)).toBe(expected);
    });

    it("is off by default", () => {
      expect(
        isValidRedirectUrl("http://127.0.0.1:51004/cb", [
          "http://127.0.0.1/cb",
        ]),
      ).toBe(false);
    });

    it("is for native apps that request a code with PKCE and S256", () => {
      const code = {
        response_type: AuthorizationResponseType.CODE,
        code_challenge: "challenge",
        code_challenge_method: CodeChallengeMethod.S256,
      };
      expect(allowsAnyLoopbackPort({ app_type: "native" }, code)).toBe(true);
      expect(allowsAnyLoopbackPort({ app_type: "spa" }, code)).toBe(false);
      expect(allowsAnyLoopbackPort({}, code)).toBe(false);
      expect(
        allowsAnyLoopbackPort(
          { app_type: "native" },
          { ...code, code_challenge: undefined },
        ),
      ).toBe(false);
      for (const code_challenge_method of [
        CodeChallengeMethod.Plain,
        undefined, // means plain
      ]) {
        expect(
          allowsAnyLoopbackPort(
            { app_type: "native" },
            { ...code, code_challenge_method },
          ),
        ).toBe(false);
      }
      expect(
        allowsAnyLoopbackPort(
          { app_type: "native" },
          { ...code, response_type: AuthorizationResponseType.TOKEN },
        ),
      ).toBe(false);
    });
  });
});
