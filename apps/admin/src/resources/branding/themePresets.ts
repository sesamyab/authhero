/**
 * Theme colour presets offered on the Theme tab.
 *
 * Picking one only fills the form: the full light and dark palettes and the
 * page background colours. Nothing is stored about the preset itself, so
 * there is nothing to inherit or keep in step; the user saves the values like
 * any other edit. Fonts, borders, layout and images are left alone.
 *
 * Each preset is written as a small core palette per scheme; the rest of the
 * palette is derived here so every preset fills all keys the same way. Names
 * describe the colours, never a brand.
 */
import {
  ALL_COLOR_KEYS,
  DEFAULT_DARK_COLORS,
  DEFAULT_LIGHT_COLORS,
  DEFAULT_PAGE_BACKGROUND_DARK,
  completeLightColors,
  deriveDependentColors,
  effectiveDarkColors,
  fallbackDarkPageBackground,
  mixHex,
  pickDarkLabelColor,
  pickLabelColor,
  toHex,
  type ThemeColors,
} from "./theme-colors";
import { BUILT_IN_PAGE_BACKGROUND_COLOR } from "./built-in";

/** The colours a preset is written in; everything else is derived. */
interface CorePalette {
  primary: string;
  links: string;
  text: string;
  card: string;
  border: string;
  error: string;
  page: string;
}

export interface ThemePreset {
  id: string;
  name: string;
  /** Every key of `themes.colors` except `captcha_widget_theme`. */
  colors: Record<string, string>;
  /** Every key of `themes.colors_dark`. */
  colors_dark: Record<string, string>;
  background_color: string;
  background_color_dark: string;
}

function lightPalette(c: CorePalette): Record<string, string> {
  const derived = deriveDependentColors({
    primary_button: c.primary,
    body_text: c.text,
    widget_background: c.card,
    widget_border: c.border,
  });
  // The widget border is a soft divider; inputs and secondary buttons need a
  // 3:1 boundary, so theirs is mixed from the text colour instead.
  const control = mixHex(c.text, c.card, 0.5);
  const muted = mixHex(c.text, c.card, 0.35);
  return {
    ...derived,
    primary_button: c.primary,
    primary_button_label: pickLabelColor(c.primary),
    links_focused_components: c.links,
    body_text: c.text,
    widget_background: c.card,
    widget_border: c.border,
    error: c.error,
    success: DEFAULT_LIGHT_COLORS.success!,
    icons: muted,
    input_labels_placeholders: muted,
    input_border: control,
    secondary_button_border: control,
  };
}

function darkPalette(c: CorePalette): Record<string, string> {
  const control = mixHex(c.text, c.card, 0.55);
  const muted = mixHex(c.text, c.card, 0.35);
  return {
    primary_button: c.primary,
    primary_button_label: pickDarkLabelColor(c.primary),
    base_focus_color: c.primary,
    base_hover_color: mixHex(c.primary, "#FFFFFF", 0.2),
    links_focused_components: c.links,
    body_text: c.text,
    header: c.text,
    input_filled_text: c.text,
    secondary_button_label: c.text,
    widget_background: c.card,
    widget_border: c.border,
    input_background: mixHex(c.card, "#FFFFFF", 0.05),
    input_border: control,
    secondary_button_border: control,
    icons: muted,
    input_labels_placeholders: muted,
    error: c.error,
    success: DEFAULT_DARK_COLORS.success!,
  };
}

function preset(
  id: string,
  name: string,
  light: CorePalette,
  dark: CorePalette,
): ThemePreset {
  return {
    id,
    name,
    colors: lightPalette(light),
    colors_dark: darkPalette(dark),
    background_color: light.page,
    background_color_dark: dark.page,
  };
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    // The AuthHero palette as the server renders an unset theme.
    id: "default",
    name: "AuthHero",
    colors: { ...DEFAULT_LIGHT_COLORS },
    colors_dark: { ...DEFAULT_DARK_COLORS },
    background_color: BUILT_IN_PAGE_BACKGROUND_COLOR,
    background_color_dark: DEFAULT_PAGE_BACKGROUND_DARK,
  },
  preset(
    "mono",
    "Mono",
    {
      primary: "#24292F",
      links: "#1F2328",
      text: "#1F2328",
      card: "#FFFFFF",
      border: "#D1D9E0",
      error: "#CF222E",
      page: "#F6F8FA",
    },
    {
      primary: "#F0F6FC",
      links: "#F0F6FC",
      text: "#F0F6FC",
      card: "#151B23",
      border: "#3D444D",
      error: "#F85149",
      page: "#0D1117",
    },
  ),
  preset(
    "indigo",
    "Indigo",
    {
      primary: "#6C47FF",
      links: "#5B3DF5",
      text: "#131316",
      card: "#FFFFFF",
      border: "#E5E5EA",
      error: "#DC2626",
      page: "#F7F7F8",
    },
    {
      primary: "#8B70FF",
      links: "#A794FF",
      text: "#F5F5F7",
      card: "#1A1A1F",
      border: "#2F2F37",
      error: "#F87171",
      page: "#0F0F12",
    },
  ),
  preset(
    "sunset",
    "Sunset",
    {
      primary: "#F6821F",
      links: "#C2410C",
      text: "#1D1D1D",
      card: "#FFFFFF",
      border: "#E5E1DC",
      error: "#B91C1C",
      page: "#FBF7F3",
    },
    {
      primary: "#F6821F",
      links: "#FBAD41",
      text: "#F5F5F4",
      card: "#1B1714",
      border: "#3A322C",
      error: "#F87171",
      page: "#0E0B09",
    },
  ),
  preset(
    "midnight",
    "Midnight",
    {
      primary: "#2B3A8C",
      links: "#3B4CCA",
      text: "#0B1028",
      card: "#FFFFFF",
      border: "#DDE1EE",
      error: "#DC2626",
      page: "#EEF0F7",
    },
    {
      primary: "#8C9EFF",
      links: "#A9B6FF",
      text: "#EEF0FA",
      card: "#12162B",
      border: "#2A3150",
      error: "#F87171",
      page: "#070914",
    },
  ),
  preset(
    "ocean",
    "Ocean",
    {
      primary: "#1D4ED8",
      links: "#1D4ED8",
      text: "#0F172A",
      card: "#FFFFFF",
      border: "#E2E8F0",
      error: "#DC2626",
      page: "#EFF6FF",
    },
    {
      primary: "#60A5FA",
      links: "#93C5FD",
      text: "#F1F5F9",
      card: "#0F172A",
      border: "#334155",
      error: "#F87171",
      page: "#020617",
    },
  ),
  preset(
    "forest",
    "Forest",
    {
      primary: "#15803D",
      links: "#166534",
      text: "#0F1F17",
      card: "#FFFFFF",
      border: "#DCE7DF",
      error: "#B91C1C",
      page: "#F0F5F1",
    },
    {
      primary: "#4ADE80",
      links: "#86EFAC",
      text: "#ECFDF5",
      card: "#0F1A14",
      border: "#2A3B31",
      error: "#F87171",
      page: "#07100B",
    },
  ),
];

/** The form fields a preset sets, as `[path, value]` pairs. */
export function presetFieldValues(p: ThemePreset): [string, string][] {
  return [
    ...Object.entries(p.colors).map(
      ([k, v]) => [`themes.colors.${k}`, v] as [string, string],
    ),
    ...Object.entries(p.colors_dark).map(
      ([k, v]) => [`themes.colors_dark.${k}`, v] as [string, string],
    ),
    ["themes.page_background.background_color", p.background_color],
    ["themes.page_background.background_color_dark", p.background_color_dark],
  ];
}

const same = (a: string | undefined, b: string | undefined) =>
  !!a && !!b && (toHex(a) ?? a.toLowerCase()) === (toHex(b) ?? b.toLowerCase());

interface ThemeColorValues {
  colors?: ThemeColors;
  colors_dark?: ThemeColors;
  page_background?: {
    background_color?: string;
    background_color_dark?: string;
    background_image_url?: string;
    background_image_url_dark?: string;
  };
}

/**
 * The preset the theme's colours currently match, as the login page renders
 * them (empty fields resolve to their defaults), or undefined.
 */
export function findThemePreset(
  theme: ThemeColorValues | undefined,
): ThemePreset | undefined {
  // No light colours at all: the server renders the built-in palette, which
  // completing an empty palette would not reproduce (its control borders are
  // not derived from the widget border).
  const ownLight = Object.values(theme?.colors ?? {}).some(Boolean);
  const light = ownLight
    ? completeLightColors(theme?.colors)
    : { ...DEFAULT_LIGHT_COLORS };
  const dark = effectiveDarkColors(theme?.colors_dark);
  const pb = theme?.page_background;
  const page = pb?.background_color || BUILT_IN_PAGE_BACKGROUND_COLOR;
  const pageDark =
    pb?.background_color_dark || fallbackDarkPageBackground(pb) || "";
  return THEME_PRESETS.find(
    (p) =>
      ALL_COLOR_KEYS.every((k) => same(light[k], p.colors[k])) &&
      ALL_COLOR_KEYS.every((k) => same(dark[k], p.colors_dark[k])) &&
      same(page, p.background_color) &&
      same(pageDark, p.background_color_dark),
  );
}
