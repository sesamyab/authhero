import { describe, expect, it } from "vitest";
import { INHERITANCE_KEY, OWN_KEY } from "./inheritance";
import { usesBuiltInBranding } from "./built-in";

const own = (branding: boolean, theme: boolean) => ({
  branding,
  theme,
  universal_login_template: false,
});

describe("usesBuiltInBranding", () => {
  it("is true for a tenant that stores and inherits nothing", () => {
    expect(usesBuiltInBranding({ [OWN_KEY]: own(false, false) })).toBe(true);
  });

  it("is false once the tenant stores branding or a theme", () => {
    expect(usesBuiltInBranding({ [OWN_KEY]: own(true, false) })).toBe(false);
    expect(usesBuiltInBranding({ [OWN_KEY]: own(false, true) })).toBe(false);
  });

  it("is false when the tenant inherits branding, or when it is unknown", () => {
    expect(
      usesBuiltInBranding({
        [OWN_KEY]: own(false, false),
        [INHERITANCE_KEY]: {
          control_plane_tenant_id: "main",
          inherited: { branding: { logo_url: "x" }, theme: null },
          own: own(false, false),
        },
      }),
    ).toBe(false);
    expect(usesBuiltInBranding({})).toBe(false);
  });
});
