import { describe, expect, it } from "vitest";
import {
  BUILT_IN_KEY,
  INHERITANCE_KEY,
  OWN_KEY,
  applyBrandingInheritance,
  brandingAfterSave,
  mergeInherited,
  stripInheritedBranding,
} from "./inheritance";
import { transformBranding } from "./transform";

const inheritance = (ownBranding: boolean, ownTheme = false) => ({
  control_plane_tenant_id: "main",
  inherited: {
    branding: {
      colors: { primary: "#000000" },
      logo_url: "https://cp.example/logo.svg",
      dark_mode: "auto",
    },
    theme: { displayName: "Control plane" },
    universal_login_template: null,
  },
  own: {
    branding: ownBranding,
    theme: ownTheme,
    universal_login_template: false,
  },
});

describe("mergeInherited", () => {
  it("lets set values win and inherits unset ones", () => {
    expect(
      mergeInherited(
        { a: "p", b: "p", n: { x: 1, y: 2 } },
        { a: "c", b: "", n: { y: 3 } },
      ),
    ).toEqual({ a: "c", b: "p", n: { x: 1, y: 3 } });
  });
});

describe("applyBrandingInheritance", () => {
  it("leaves a tenant that inherits nothing unchanged", () => {
    const record = { id: "branding", logo_url: "x" };
    expect(applyBrandingInheritance(record, null)).toBe(record);
    // Only notes which of branding and theme the tenant stores.
    expect(
      applyBrandingInheritance(record, {
        ...inheritance(true),
        control_plane_tenant_id: null,
      }),
    ).toEqual({
      ...record,
      [OWN_KEY]: inheritance(true).own,
      [BUILT_IN_KEY]: true,
    });
  });

  it("ignores the built-in defaults returned for a tenant without a row", () => {
    const record = applyBrandingInheritance(
      { id: "branding", logo_url: "https://default/logo.svg", themes: null },
      inheritance(false),
    );
    expect(record.logo_url).toBe("https://cp.example/logo.svg");
    expect(record.colors).toEqual({ primary: "#000000" });
  });

  it("shows the tenant's own values over the inherited ones", () => {
    const record = applyBrandingInheritance(
      { id: "branding", colors: { primary: "#ff0000" }, themes: null },
      inheritance(true),
    );
    expect(record.colors).toEqual({ primary: "#ff0000" });
    expect(record.logo_url).toBe("https://cp.example/logo.svg");
  });
});

describe("applyBrandingInheritance dark favicon", () => {
  const withFavicons = {
    ...inheritance(true),
    inherited: {
      ...inheritance(true).inherited,
      branding: { favicon_url: "cp.ico", favicon_url_dark: "cp-dark.ico" },
    },
  };

  it("inherits the dark favicon while the tenant has no favicon", () => {
    const record = applyBrandingInheritance(
      { id: "branding", themes: null },
      withFavicons,
    );
    expect(record.favicon_url_dark).toBe("cp-dark.ico");
  });

  it("drops the inherited dark favicon next to the tenant's own", () => {
    const record = applyBrandingInheritance(
      { id: "branding", favicon_url: "own.ico", themes: null },
      withFavicons,
    );
    expect(record.favicon_url).toBe("own.ico");
    expect(record.favicon_url_dark).toBeUndefined();
  });
});

describe("applyBrandingInheritance dark powered-by logo", () => {
  const withPoweredBy = {
    ...inheritance(true),
    inherited: {
      ...inheritance(true).inherited,
      branding: {
        powered_by_logo_url: "cp.svg",
        powered_by_logo_url_dark: "cp-dark.svg",
      },
    },
  };

  it("inherits the dark logo while the tenant has no powered-by logo", () => {
    const record = applyBrandingInheritance(
      { id: "branding", themes: null },
      withPoweredBy,
    );
    expect(record.powered_by_logo_url_dark).toBe("cp-dark.svg");
  });

  it("drops the inherited dark logo next to the tenant's own", () => {
    const record = applyBrandingInheritance(
      { id: "branding", powered_by_logo_url: "own.svg", themes: null },
      withPoweredBy,
    );
    expect(record.powered_by_logo_url).toBe("own.svg");
    expect(record.powered_by_logo_url_dark).toBeUndefined();
  });

  it("inherits the link with the logo, and drops it next to the tenant's own logo", () => {
    const withLink = {
      ...withPoweredBy,
      inherited: {
        ...withPoweredBy.inherited,
        branding: {
          ...withPoweredBy.inherited.branding,
          powered_by_logo_link_url: "https://cp.example",
        },
      },
    };
    expect(
      applyBrandingInheritance({ id: "branding", themes: null }, withLink)
        .powered_by_logo_link_url,
    ).toBe("https://cp.example");
    expect(
      applyBrandingInheritance(
        { id: "branding", powered_by_logo_url: "own.svg", themes: null },
        withLink,
      ).powered_by_logo_link_url,
    ).toBeUndefined();
  });
});

describe("stripInheritedBranding", () => {
  it("leaves out values that still equal the inherited ones", () => {
    const previous = applyBrandingInheritance(
      { id: "branding", colors: { primary: "#ff0000" }, themes: null },
      inheritance(true),
    );
    const { [INHERITANCE_KEY]: _, ...form } = previous;
    expect(stripInheritedBranding(form, previous)).toEqual({
      id: "branding",
      colors: { primary: "#ff0000" },
      themes: null,
    });
  });

  it("clears an enum or boolean override with null", () => {
    const base = inheritance(true);
    const previous = applyBrandingInheritance(
      {
        id: "branding",
        dark_mode: "dark",
        dark_mode_toggle: false,
        themes: null,
      },
      {
        ...base,
        inherited: {
          ...base.inherited,
          branding: { dark_mode: "auto", dark_mode_toggle: true },
        },
      },
    );
    const data = { ...previous, dark_mode: "auto", dark_mode_toggle: true };
    const result = stripInheritedBranding(data, previous);
    expect(result.dark_mode).toBeNull();
    expect(result.dark_mode_toggle).toBeNull();
  });

  it("clears an override that was reset to the inherited value", () => {
    const previous = applyBrandingInheritance(
      {
        id: "branding",
        logo_url: "https://own/logo.svg",
        themes: null,
      },
      inheritance(true),
    );
    const data = { ...previous, logo_url: "https://cp.example/logo.svg" };
    expect(stripInheritedBranding(data, previous).logo_url).toBe("");
  });
});

describe("transformBranding with inheritance", () => {
  it("does not save an untouched inherited theme", () => {
    const previous = applyBrandingInheritance(
      { id: "branding", themes: { displayName: "Control plane" } },
      inheritance(false),
    );
    const result = transformBranding(
      { ...previous },
      { previousData: previous },
    );
    expect(result.themes).toBeUndefined();
    expect(result.logo_url).toBeUndefined();
    expect(result).not.toHaveProperty(INHERITANCE_KEY);
  });

  it("saves a changed theme", () => {
    const previous = applyBrandingInheritance(
      { id: "branding", themes: { displayName: "Control plane" } },
      inheritance(false),
    );
    const result = transformBranding(
      { ...previous, themes: { displayName: "Mine" } },
      { previousData: previous },
    );
    expect(result.themes).toMatchObject({ displayName: "Mine" });
  });

  it("saves Always light over an inherited dark scheme", () => {
    const previous = applyBrandingInheritance(
      { id: "branding" },
      inheritance(false),
    );
    // What the color scheme select writes for "Always light".
    const result = transformBranding(
      { ...previous, dark_mode: "light", dark_mode_toggle: false },
      { previousData: previous },
    );
    expect(result.dark_mode).toBe("light");
    expect(result.dark_mode_toggle).toBe(false);
  });

  it("keeps Always light when the control plane is light with a switch", () => {
    const previous = applyBrandingInheritance(
      { id: "branding", dark_mode: "dark", dark_mode_toggle: true },
      {
        ...inheritance(true),
        inherited: {
          ...inheritance(true).inherited,
          branding: { dark_mode: "light", dark_mode_toggle: true },
        },
      },
    );
    const result = transformBranding(
      { ...previous, dark_mode: "light", dark_mode_toggle: false },
      { previousData: previous },
    );
    // Not dropped as inherited: it belongs with the tenant's locked switch.
    expect(result.dark_mode).toBe("light");
    expect(result.dark_mode_toggle).toBe(false);
  });
});

describe("theme switch defaults to on", () => {
  it("keeps following the control plane's scheme when the tenant stores the switch on", () => {
    // main stores `auto` without a switch value, which means on.
    const previous = applyBrandingInheritance(
      { id: "branding", dark_mode_toggle: true },
      inheritance(true),
    );
    const result = transformBranding(
      { ...previous, logo_url: "https://child.example/logo.svg" },
      { previousData: previous },
    );
    expect(result.logo_url).toBe("https://child.example/logo.svg");
    expect(result.dark_mode).toBeUndefined();
    expect(result.dark_mode_toggle ?? null).toBeNull();
  });
});

describe("brandingAfterSave", () => {
  it("makes the saved values the tenant's own, so Reset can clear them", () => {
    const previous = applyBrandingInheritance(
      { id: "branding" },
      inheritance(false),
    );
    const after = brandingAfterSave(previous, {
      colors: { primary: "#222222" },
    });
    expect(after).toMatchObject({
      colors: { primary: "#222222" },
      // Still inherited from the control plane.
      logo_url: "https://cp.example/logo.svg",
      [INHERITANCE_KEY]: { own_branding: { colors: { primary: "#222222" } } },
      [OWN_KEY]: { branding: true },
    });

    // Reset back to the inherited primary clears the override.
    const result = transformBranding(
      { ...after, colors: { primary: "#000000" } },
      { previousData: after },
    );
    expect(result.colors).toMatchObject({ primary: "" });
  });

  it("keeps branding inherited when the save sent no branding", () => {
    const previous = applyBrandingInheritance(
      { id: "branding" },
      inheritance(false),
    );
    const after = brandingAfterSave(
      previous,
      {},
      { displayName: "Saved" },
      { brandingSaved: false },
    );
    expect(after).toMatchObject({
      logo_url: "https://cp.example/logo.svg",
      themes: { displayName: "Saved" },
      [OWN_KEY]: { branding: false, theme: true },
    });
  });
});

describe("Color scheme Reset", () => {
  it("clears both the scheme and the theme switch", () => {
    const previous = applyBrandingInheritance(
      { id: "branding", dark_mode: "dark", dark_mode_toggle: false },
      inheritance(true),
    );
    // What the Reset pill writes: the inherited scheme, and null for a
    // switch the control plane doesn't set.
    const result = transformBranding(
      { ...previous, dark_mode: "auto", dark_mode_toggle: null },
      { previousData: previous },
    );
    expect(result.dark_mode).toBeNull();
    expect(result.dark_mode_toggle).toBeNull();
  });
});
