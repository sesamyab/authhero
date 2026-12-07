import { describe, expect, it } from "vitest";
import { INHERITANCE_KEY, OWN_KEY } from "./inheritance";
import { usesBuiltInBranding } from "./built-in";
import { transformBranding } from "./transform";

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

describe("transformBranding on the built-in look", () => {
  const previous = { id: "branding", [OWN_KEY]: own(false, false) };

  it("stores what the form showed for the fields left empty", () => {
    const result = transformBranding(
      { ...previous, colors: { primary: "#123456" } },
      { previousData: previous },
    );
    const { id: _id, ...branding } = result;
    expect(branding).toEqual({
      colors: {
        primary: "#123456",
        page_background: {
          type: "solid",
          start: "#F5F5F4",
          end: "#F5F5F4",
          angle_deg: 0,
        },
      },
      favicon_url: "/assets/brand/authhero-favicon.svg",
      logo_url: "/assets/brand/authhero-logo.svg",
      powered_by_logo_url: "/assets/brand/authhero-powered-by.svg",
      font: { url: "/assets/fonts/familjen-grotesk.css" },
    });
  });

  it("keeps the tenant's own values and leaves other tenants alone", () => {
    const result = transformBranding(
      { ...previous, logo_url: "/mine.svg" },
      { previousData: previous },
    );
    expect(result.logo_url).toBe("/mine.svg");
    const stored = { id: "branding", [OWN_KEY]: own(true, false) };
    expect(
      transformBranding({ ...stored, logo_url: "" }, { previousData: stored })
        .powered_by_logo_url,
    ).toBeUndefined();
  });
});
