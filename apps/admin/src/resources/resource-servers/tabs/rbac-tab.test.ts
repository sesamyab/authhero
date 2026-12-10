import { describe, it, expect } from "vitest";
import {
  formatGroupsClaim,
  parseGroupsClaim,
  parsePermissionCap,
} from "./rbac-tab";

describe("resource server RBAC options", () => {
  it("maps the groups claim option to three select states and back", () => {
    expect(formatGroupsClaim(undefined)).toBe("tenant");
    expect(formatGroupsClaim(null)).toBe("tenant");
    expect(formatGroupsClaim(true)).toBe("on");
    expect(formatGroupsClaim(false)).toBe("off");

    expect(parseGroupsClaim("on")).toBe(true);
    expect(parseGroupsClaim("off")).toBe(false);
    // null, so the API's options merge clears a value set before.
    expect(parseGroupsClaim("tenant")).toBeNull();
    expect(parseGroupsClaim("")).toBeNull();
  });

  it("treats an empty permission cap as no cap, not zero", () => {
    expect(parsePermissionCap("")).toBeNull();
    expect(parsePermissionCap("  ")).toBeNull();
    expect(parsePermissionCap("0")).toBe(0);
    expect(parsePermissionCap("50")).toBe(50);
  });
});
