import { describe, it, expect } from "vitest";
import {
  buildScopeClaims,
  buildRequestedClaims,
  getStandardClaim,
} from "../../src/helpers/scope-claims";
import type { User } from "@authhero/adapter-interfaces";

const baseUser: User = {
  user_id: "email|123",
  email: "test@example.com",
  email_verified: true,
  name: "Test User",
  given_name: "Test",
  family_name: "User",
  nickname: "Tester",
  phone_number: "+10000000000",
  phone_verified: false,
  provider: "email",
  connection: "email",
  is_social: false,
  tenant_id: "tenantId",
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-02T00:00:00.000Z",
};

describe("scope-claims helper", () => {
  describe("getStandardClaim", () => {
    it("returns the user's email when requested", () => {
      expect(getStandardClaim(baseUser, "email")).toBe("test@example.com");
    });

    it("returns undefined for unknown claim names", () => {
      expect(getStandardClaim(baseUser, "not_a_real_claim")).toBeUndefined();
    });

    it("converts updated_at to a unix timestamp", () => {
      const ts = getStandardClaim(baseUser, "updated_at");
      // 2026-01-02T00:00:00Z → 1767312000
      expect(typeof ts).toBe("number");
      expect(ts).toBe(
        Math.floor(new Date(baseUser.updated_at!).getTime() / 1000),
      );
    });

    it("returns phone_verified under the OIDC name phone_number_verified", () => {
      expect(getStandardClaim(baseUser, "phone_number_verified")).toBe(false);
    });
  });

  describe("buildScopeClaims", () => {
    it("emits email claims for the email scope", () => {
      const claims = buildScopeClaims(baseUser, ["openid", "email"]);
      expect(claims).toEqual({
        email: "test@example.com",
        email_verified: true,
      });
    });

    it("ignores unknown scopes", () => {
      const claims = buildScopeClaims(baseUser, ["openid", "unrecognized"]);
      expect(claims).toEqual({});
    });
  });

  describe("buildRequestedClaims (OIDC Core 5.5)", () => {
    it("emits requested standard claims regardless of scope", () => {
      const claims = buildRequestedClaims(baseUser, ["name"]);
      expect(claims).toEqual({ name: "Test User" });
    });

    it("skips claim names the user does not have", () => {
      // Switch off the address field — user has no address
      const claims = buildRequestedClaims(baseUser, ["address"]);
      expect(claims).toEqual({});
    });

    it("silently drops unknown claim names", () => {
      const claims = buildRequestedClaims(baseUser, [
        "name",
        "not_a_standard_claim",
      ]);
      expect(claims).toEqual({ name: "Test User" });
    });
  });
  describe("linked identities", () => {
    // An imported, unverified primary with a linked passwordless identity and
    // a linked database identity, as `ensure-username` creates it.
    const clusterUser: User = {
      ...baseUser,
      user_id: "smy|primary",
      provider: "smy",
      connection: "smy",
      email: "person@example.com",
      email_verified: false,
      username: undefined,
      preferred_username: undefined,
      identities: [
        {
          provider: "smy",
          connection: "smy",
          user_id: "primary",
          isSocial: false,
          email: "person@example.com",
          email_verified: false,
        },
        {
          provider: "auth2",
          connection: "Username-Password-Authentication",
          user_id: "db",
          isSocial: false,
          email: "person@example.com",
          email_verified: false,
          username: "person",
        },
        {
          provider: "email",
          connection: "email",
          user_id: "otp",
          isSocial: false,
          email: "Person@Example.com",
          email_verified: true,
        },
      ],
    };

    it("reports the primary's address verified when a linked identity verified it", () => {
      expect(getStandardClaim(clusterUser, "email_verified")).toBe(true);
      expect(buildScopeClaims(clusterUser, ["email"])).toEqual({
        email: "person@example.com",
        email_verified: true,
      });
    });

    it("reads linked verification from profileData (drizzle shape)", () => {
      const user: User = {
        ...clusterUser,
        identities: [
          {
            provider: "email",
            connection: "email",
            user_id: "otp",
            isSocial: false,
            profileData: {
              email: "person@example.com",
              email_verified: true,
            },
          },
        ],
      };
      expect(getStandardClaim(user, "email_verified")).toBe(true);
    });

    it("never lets a verified OTHER address vouch for the primary's", () => {
      const user: User = {
        ...clusterUser,
        identities: [
          {
            provider: "email",
            connection: "email",
            user_id: "otp",
            isSocial: false,
            email: "someone-else@example.com",
            email_verified: true,
          },
        ],
      };
      expect(getStandardClaim(user, "email_verified")).toBe(false);
    });

    it("ignores the primary's own (possibly stale) identity entry", () => {
      // A login-time profile sync can flip the primary's email_verified to
      // false while `identities` still holds the earlier `true`.
      const user: User = {
        ...clusterUser,
        user_id: "email|primary",
        provider: "email",
        connection: "email",
        email_verified: false,
        identities: [
          {
            provider: "email",
            connection: "email",
            user_id: "primary",
            isSocial: false,
            email: "person@example.com",
            email_verified: true,
          },
        ],
      };
      expect(getStandardClaim(user, "email_verified")).toBe(false);
    });

    it("does not let a social identity vouch for the primary's address", () => {
      const user: User = {
        ...clusterUser,
        identities: [
          {
            provider: "google-oauth2",
            connection: "google-oauth2",
            user_id: "social",
            isSocial: true,
            email: "person@example.com",
            email_verified: true,
          },
        ],
      };
      expect(getStandardClaim(user, "email_verified")).toBe(false);
    });

    it("counts a verified linked database identity", () => {
      const user: User = {
        ...clusterUser,
        identities: [
          {
            provider: "auth2",
            connection: "Username-Password-Authentication",
            user_id: "db",
            isSocial: false,
            email: "person@example.com",
            email_verified: true,
          },
        ],
      };
      expect(getStandardClaim(user, "email_verified")).toBe(true);
    });

    it("falls back to a linked database identity's username for preferred_username", () => {
      expect(getStandardClaim(clusterUser, "preferred_username")).toBe(
        "person",
      );
    });

    it("prefers the primary's own preferred_username and username", () => {
      expect(
        getStandardClaim(
          { ...clusterUser, preferred_username: "own" },
          "preferred_username",
        ),
      ).toBe("own");
      expect(
        getStandardClaim(
          { ...clusterUser, username: "primary-name" },
          "preferred_username",
        ),
      ).toBe("primary-name");
    });

    it("ignores usernames on non-database identities", () => {
      const user: User = {
        ...clusterUser,
        identities: [
          {
            provider: "sms",
            connection: "sms",
            user_id: "phone",
            isSocial: false,
            username: "+46700000000",
          },
        ],
      };
      expect(getStandardClaim(user, "preferred_username")).toBeUndefined();
    });
  });
});
