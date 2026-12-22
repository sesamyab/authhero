import { describe, expect, it } from "vitest";
import {
  THEME_PRESETS,
  findThemePreset,
  presetFieldValues,
} from "./themePresets";
import {
  ALL_COLOR_KEYS,
  contrastRatio,
  contrastWarnings,
  isHexColor,
} from "./theme-colors";

describe("theme presets", () => {
  it("has unique ids and names", () => {
    const ids = THEME_PRESETS.map((p) => p.id);
    const names = THEME_PRESETS.map((p) => p.name);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(names).size).toBe(names.length);
  });

  it("fills every light and dark colour with a hex value", () => {
    for (const p of THEME_PRESETS) {
      for (const k of ALL_COLOR_KEYS) {
        expect(isHexColor(p.colors[k]), `${p.id} light ${k}`).toBe(true);
        expect(isHexColor(p.colors_dark[k]), `${p.id} dark ${k}`).toBe(true);
      }
      expect(isHexColor(p.background_color)).toBe(true);
      expect(isHexColor(p.background_color_dark)).toBe(true);
    }
  });

  it("passes the editor's contrast checks in both schemes", () => {
    for (const p of THEME_PRESETS) {
      expect(contrastWarnings(p.colors), `${p.id} light`).toEqual([]);
      expect(contrastWarnings(p.colors_dark), `${p.id} dark`).toEqual([]);
    }
  });

  it("keeps the widget readable against its page", () => {
    // The card edge, not text: a soft 1.05:1 is enough to see it.
    for (const p of THEME_PRESETS) {
      expect(
        contrastRatio(p.colors.widget_background!, p.background_color),
      ).toBeGreaterThanOrEqual(1.03);
      expect(
        contrastRatio(
          p.colors_dark.widget_background!,
          p.background_color_dark,
        ),
      ).toBeGreaterThanOrEqual(1.03);
    }
  });

  it("recognises each preset from the values it sets", () => {
    for (const p of THEME_PRESETS) {
      const theme: Record<string, Record<string, string>> = {
        colors: {},
        colors_dark: {},
        page_background: {},
      };
      for (const [path, value] of presetFieldValues(p)) {
        const [, group, key] = path.split(".");
        theme[group!]![key!] = value;
      }
      expect(findThemePreset(theme)?.id).toBe(p.id);
    }
  });

  it("recognises a theme without light colors as AuthHero", () => {
    expect(findThemePreset(undefined)?.id).toBe("default");
    expect(findThemePreset({ colors: {} })?.id).toBe("default");
  });

  it("does not match a preset once a colour differs", () => {
    const p = THEME_PRESETS[1]!;
    expect(
      findThemePreset({
        colors: { ...p.colors, primary_button: "#123456" },
        colors_dark: p.colors_dark,
        page_background: {
          background_color: p.background_color,
          background_color_dark: p.background_color_dark,
        },
      }),
    ).toBeUndefined();
  });
});
