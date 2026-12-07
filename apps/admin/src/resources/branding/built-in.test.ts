import { describe, expect, it } from "vitest";
import {
  BUILT_IN_KEY,
  INHERITANCE_KEY,
  OWN_KEY,
  applyBrandingInheritance,
} from "./inheritance";
import {
  builtInAssetsApply,
  usesBuiltInColor,
  usesBuiltInTheme,
} from "./built-in";
import { transformBranding } from "./transform";

const own = (branding: boolean, theme: boolean) => ({
  branding,
  theme,
  universal_login_template: false,
});

const response = (
  ownFlags: ReturnType<typeof own>,
  extra: Record<string, unknown> = {},
) => ({
  control_plane_tenant_id: null,
  inherited: { branding: null, theme: null, universal_login_template: null },
  own: ownFlags,
  ...extra,
});

describe("builtInAssetsApply", () => {
  it("is true unless the deployment turned the built-in assets off", () => {
    const record = { id: "branding" };
    expect(
      builtInAssetsApply(
        applyBrandingInheritance(record, response(own(true, true))),
      ),
    ).toBe(true);
    expect(
      builtInAssetsApply(
        applyBrandingInheritance(
          record,
          response(own(false, false), { built_in_branding: false }),
        ),
      ),
    ).toBe(false);
  });

  it("is false when unknown", () => {
    expect(builtInAssetsApply({ id: "branding" })).toBe(false);
  });
});

describe("usesBuiltInTheme", () => {
  it("is true only while the tenant stores and inherits no theme", () => {
    expect(usesBuiltInTheme({ [OWN_KEY]: own(true, false) })).toBe(true);
    expect(usesBuiltInTheme({ [OWN_KEY]: own(false, true) })).toBe(false);
    expect(
      usesBuiltInTheme({
        [OWN_KEY]: own(false, false),
        [INHERITANCE_KEY]: {
          control_plane_tenant_id: "main",
          inherited: { branding: null, theme: { displayName: "cp" } },
          own: own(false, false),
        },
      }),
    ).toBe(false);
    expect(usesBuiltInTheme({})).toBe(false);
  });
});

describe("transformBranding with the built-in assets", () => {
  it("saves only what the user set, never the built-in values", () => {
    const previous = {
      id: "branding",
      [OWN_KEY]: own(false, false),
      [BUILT_IN_KEY]: true,
    };
    const result = transformBranding(
      { ...previous, colors: { primary: "#123456" } },
      { previousData: previous },
    );
    const { id: _id, ...branding } = result;
    expect(branding).toEqual({ colors: { primary: "#123456" } });
  });
});

describe("usesBuiltInColor", () => {
  it("is false for a colour the control plane's branding sets", () => {
    const record = applyBrandingInheritance(
      { id: "branding", colors: {} },
      {
        control_plane_tenant_id: "main",
        inherited: {
          branding: { colors: { primary: "#0055FF" } },
          theme: null,
          universal_login_template: null,
        },
        own: own(false, false),
      },
    );
    expect(usesBuiltInColor(record, "colors.primary")).toBe(false);
    expect(usesBuiltInColor(record, "colors.page_background.start")).toBe(true);
  });

  it("is false under a colour the control plane stores as a string", () => {
    const record = applyBrandingInheritance(
      { id: "branding", colors: {} },
      {
        control_plane_tenant_id: "main",
        inherited: {
          branding: { colors: { page_background: "#0B1F3A" } },
          theme: null,
          universal_login_template: null,
        },
        own: own(false, false),
      },
    );
    expect(usesBuiltInColor(record, "colors.page_background.start")).toBe(
      false,
    );
    expect(usesBuiltInColor(record, "colors.primary")).toBe(true);
  });

  it("is false while a theme is stored", () => {
    const record = applyBrandingInheritance(
      { id: "branding" },
      response(own(true, true)),
    );
    expect(usesBuiltInColor(record, "colors.primary")).toBe(false);
  });
});
