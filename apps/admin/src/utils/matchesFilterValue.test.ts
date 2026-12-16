import { describe, expect, it } from "vitest";
import { matchesFilterValue } from "@/auth0DataProvider";

describe("matchesFilterValue", () => {
  it("matches a plain value", () => {
    expect(matchesFilterValue("samlp", "samlp")).toBe(true);
    expect(matchesFilterValue("oidc", "samlp")).toBe(false);
  });

  it("matches an array by any element, objects by their id", () => {
    const triggers = [{ id: "post-login" }, { id: "pre-user-registration" }];
    expect(matchesFilterValue(triggers, "post-login")).toBe(true);
    expect(matchesFilterValue(triggers, "credentials-exchange")).toBe(false);
    expect(matchesFilterValue(["a", "b"], "b")).toBe(true);
  });

  it("never matches a missing value", () => {
    expect(matchesFilterValue(undefined, "spa")).toBe(false);
    expect(matchesFilterValue(null, "spa")).toBe(false);
  });
});
