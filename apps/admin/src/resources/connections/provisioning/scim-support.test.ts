import { describe, expect, it } from "vitest";
import {
  ALL_SCIM_SCOPES,
  isTokenExpired,
  scimEndpointUrl,
  supportsScim,
  validUntilFor,
} from "./scim-support";

const NOW = new Date(2026, 5, 15, 12, 0, 0);

describe("supportsScim", () => {
  it("covers the enterprise strategies only", () => {
    for (const strategy of ["samlp", "oidc", "okta", "waad"]) {
      expect(supportsScim(strategy)).toBe(true);
    }
    for (const strategy of [
      "Username-Password-Authentication",
      "google-oauth2",
      "email",
      "adfs",
      undefined,
    ]) {
      expect(supportsScim(strategy)).toBe(false);
    }
  });
});

describe("scimEndpointUrl", () => {
  it("joins the base and encodes the connection id", () => {
    expect(scimEndpointUrl("https://login.example.com/", "con 1")).toBe(
      "https://login.example.com/scim/v2/connections/con%201",
    );
  });
});

describe("validUntilFor", () => {
  it("adds the chosen number of days", () => {
    expect(validUntilFor("30", "", NOW)).toBe(
      new Date(NOW.getTime() + 30 * 86_400_000).toISOString(),
    );
  });

  it("sends nothing for a token that never expires", () => {
    expect(validUntilFor("never", "", NOW)).toBeUndefined();
  });

  it("ends a custom date at the end of that local day", () => {
    expect(validUntilFor("custom", "2026-07-01", NOW)).toBe(
      new Date(2026, 6, 1, 23, 59, 59).toISOString(),
    );
  });

  it("refuses a missing or past custom date", () => {
    expect(validUntilFor("custom", "", NOW)).toBeNull();
    expect(validUntilFor("custom", "2026-01-01", NOW)).toBeNull();
    expect(validUntilFor("custom", "not-a-date", NOW)).toBeNull();
  });
});

describe("isTokenExpired", () => {
  it("treats no expiry as valid and an unreadable one as expired", () => {
    expect(isTokenExpired({}, NOW)).toBe(false);
    expect(isTokenExpired({ valid_until: "2027-01-01T00:00:00Z" }, NOW)).toBe(
      false,
    );
    expect(isTokenExpired({ valid_until: "2026-01-01T00:00:00Z" }, NOW)).toBe(
      true,
    );
    expect(isTokenExpired({ valid_until: "garbage" }, NOW)).toBe(true);
  });
});

it("lists every scope the server checks", () => {
  expect(ALL_SCIM_SCOPES).toHaveLength(10);
  expect(ALL_SCIM_SCOPES).toContain("get:users");
  expect(ALL_SCIM_SCOPES).toContain("delete:groups");
});
