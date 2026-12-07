import { describe, expect, it } from "vitest";
import type { Branding, Theme } from "@authhero/adapter-interfaces";
import {
  freezeDerivedDarkColors,
  legacyDarkColors,
  type DarkColorsMigrationData,
} from "../../src/helpers/dark-colors-migration";
import { DEFAULT_THEME } from "../../src/constants/defaultTheme";

const { colors_dark: _unused, ...defaultWithoutDark } = DEFAULT_THEME;

/** A tenant's own theme with the old purple light palette and no dark values. */
const purple: Theme = {
  ...defaultWithoutDark,
  themeId: "default",
  colors: {
    ...DEFAULT_THEME.colors,
    primary_button: "#7D68F4",
    links_focused_components: "#7D68F4",
    base_focus_color: "#7D68F4",
    base_hover_color: "#A091F2",
    widget_border: "#C9CACE",
  },
  page_background: {
    background_color: "#F8F9FB",
    background_image_url: "",
    page_layout: "center",
  },
} as Theme;

function fakeData(
  themes: Record<string, Theme>,
  branding: Record<string, Branding>,
) {
  const updates: { tenantId: string; theme: Partial<Theme> }[] = [];
  const data = {
    themes: {
      get: async (tenantId: string) => themes[tenantId] ?? null,
      update: async (tenantId: string, _id: string, theme: Partial<Theme>) => {
        updates.push({ tenantId, theme });
        return true;
      },
    },
    branding: {
      get: async (tenantId: string) => branding[tenantId] ?? null,
    },
  } as unknown as DarkColorsMigrationData;
  return { data, updates };
}

describe("legacyDarkColors", () => {
  it("reproduces the derived palette: stock dark surfaces, lightened brand link", async () => {
    const colors = await legacyDarkColors(purple, null);
    expect(colors.widget_background).toBe("#1f2937");
    expect(colors.body_text).toBe("#f9fafb");
    expect(colors.links_focused_components.toLowerCase()).toBe("#9786f6");
    // The derivation left the widget border alone, so the light one stood.
    expect(colors.widget_border).toBe("#C9CACE");
  });

  it("keeps explicit dark values", async () => {
    const colors = await legacyDarkColors(
      { ...purple, colors_dark: { widget_background: "#000000" } } as Theme,
      null,
    );
    expect(colors.widget_background).toBe("#000000");
  });
});

describe("freezeDerivedDarkColors", () => {
  it("stores the derived colours for a tenant with dark mode on", async () => {
    const { data, updates } = fakeData(
      { t1: purple },
      { t1: { dark_mode: "auto" } },
    );
    const result = await freezeDerivedDarkColors(data, "t1");
    expect(result.status).toBe("frozen");
    expect(updates).toHaveLength(1);
    expect(updates[0]!.theme.colors_dark?.widget_background).toBe("#1f2937");
    expect(updates[0]!.theme.page_background?.background_color_dark).toBe(
      "#111827",
    );
  });

  it("fills only the dark keys the theme leaves unset", async () => {
    const { data, updates } = fakeData(
      {
        t1: {
          ...purple,
          colors_dark: { primary_button: "#22d3ee" },
        } as Theme,
      },
      { t1: { dark_mode: "dark" } },
    );
    await freezeDerivedDarkColors(data, "t1");
    expect(updates[0]!.theme.colors_dark?.primary_button).toBe("#22d3ee");
  });

  it("writes nothing on a dry run", async () => {
    const { data, updates } = fakeData(
      { t1: purple },
      { t1: { dark_mode: "auto" } },
    );
    const result = await freezeDerivedDarkColors(data, "t1", { dryRun: true });
    expect(result.status).toBe("frozen");
    expect(result.colors_dark?.widget_background).toBe("#1f2937");
    expect(updates).toHaveLength(0);
  });

  it("skips tenants that show no dark scheme after the upgrade", async () => {
    const { data, updates } = fakeData(
      { off: purple, locked: purple, legacyTrue: purple },
      {
        locked: { dark_mode: "light", dark_mode_toggle: false },
        legacyTrue: { dark_mode_toggle: true },
      },
    );
    for (const id of ["off", "locked", "legacyTrue"]) {
      expect((await freezeDerivedDarkColors(data, id)).status).toBe(
        "dark-mode-off",
      );
    }
    expect(updates).toHaveLength(0);
  });

  it("uses the control plane's dark mode setting for a child without its own", async () => {
    const { data } = fakeData({ child: purple }, {});
    const result = await freezeDerivedDarkColors(data, "child", {
      dryRun: true,
      controlPlaneBranding: { dark_mode: "auto" },
    });
    expect(result.status).toBe("frozen");
  });

  it("skips tenants without a theme or on the AuthHero palette, and is idempotent", async () => {
    const frozen = {
      ...purple,
      colors_dark: await legacyDarkColors(purple, null),
      page_background: {
        ...purple.page_background,
        background_color_dark: "#111827",
      },
    } as Theme;
    const { data } = fakeData(
      { authhero: DEFAULT_THEME as Theme, done: frozen },
      {
        none: { dark_mode: "auto" },
        authhero: { dark_mode: "auto" },
        done: { dark_mode: "auto" },
      },
    );
    expect((await freezeDerivedDarkColors(data, "none")).status).toBe(
      "no-theme",
    );
    expect((await freezeDerivedDarkColors(data, "authhero")).status).toBe(
      "authhero-palette",
    );
    expect((await freezeDerivedDarkColors(data, "done")).status).toBe(
      "already-set",
    );
  });
});
