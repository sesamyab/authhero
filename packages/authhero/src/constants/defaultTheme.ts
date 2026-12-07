import { Theme } from "@authhero/adapter-interfaces";
import {
  AUTHHERO_FONT_CSS_PATH,
  AUTHHERO_LOGO_PATH,
} from "../routes/brand-assets";

export { AUTHHERO_FONT_CSS_PATH, AUTHHERO_LOGO_PATH };

/**
 * The AuthHero palette (same as the admin UI, docs and website): ink
 * (#18181B) text and primary buttons on white in light mode, saffron
 * (#FFC93C) buttons, links and focus on zinc surfaces in dark mode.
 */
export const DEFAULT_LIGHT_COLORS: Theme["colors"] = {
  base_focus_color: "#18181B",
  base_hover_color: "#3F3F46",
  body_text: "#18181B",
  captcha_widget_theme: "auto",
  error: "#DC2626",
  header: "#18181B",
  icons: "#71717A",
  input_background: "#FFFFFF",
  input_border: "#8A8A93",
  input_filled_text: "#18181B",
  input_labels_placeholders: "#71717A",
  links_focused_components: "#18181B",
  primary_button: "#18181B",
  primary_button_label: "#FFFFFF",
  secondary_button_border: "#8A8A93",
  secondary_button_label: "#18181B",
  success: "#16A34A",
  widget_background: "#FFFFFF",
  widget_border: "#E4E4E7",
};

/** The designed AuthHero dark palette (`theme.colors_dark`). */
export const DEFAULT_DARK_COLORS: NonNullable<Theme["colors_dark"]> = {
  base_focus_color: "#FFC93C",
  base_hover_color: "#FFD666",
  body_text: "#FAFAFA",
  error: "#F87171",
  header: "#FAFAFA",
  icons: "#A1A1AA",
  input_background: "#27272A",
  input_border: "#71717A",
  input_filled_text: "#FAFAFA",
  input_labels_placeholders: "#A1A1AA",
  links_focused_components: "#FFC93C",
  primary_button: "#FFC93C",
  primary_button_label: "#18181B",
  secondary_button_border: "#71717A",
  secondary_button_label: "#FAFAFA",
  success: "#4ADE80",
  widget_background: "#1C1C1F",
  widget_border: "#3F3F46",
};

export const DEFAULT_PAGE_BACKGROUND_COLOR = "#F5F5F4";
export const DEFAULT_PAGE_BACKGROUND_COLOR_DARK = "#111113";

export const DEFAULT_THEME: Theme = {
  themeId: "default",
  borders: {
    button_border_radius: 8,
    button_border_weight: 1,
    buttons_style: "rounded",
    input_border_radius: 8,
    input_border_weight: 1,
    inputs_style: "rounded",
    show_widget_shadow: true,
    widget_border_weight: 1,
    widget_corner_radius: 16,
  },
  colors: DEFAULT_LIGHT_COLORS,
  colors_dark: DEFAULT_DARK_COLORS,
  displayName: "Default Theme",
  fonts: {
    body_text: {
      bold: false,
      size: 100,
    },
    buttons_text: {
      bold: true,
      size: 100,
    },
    // Empty on purpose: the built-in font comes from `withBuiltInBranding`
    // (as `branding.font.url`), so a tenant's own branding font wins over it
    // and `builtInBranding: false` leaves it out. A theme font would win over
    // both.
    font_url: "",
    input_labels: {
      bold: false,
      size: 100,
    },
    links: {
      bold: true,
      size: 100,
    },
    links_style: "normal",
    reference_text_size: 16,
    subtitle: {
      bold: false,
      size: 100,
    },
    title: {
      bold: true,
      size: 150,
    },
  },
  page_background: {
    background_color: DEFAULT_PAGE_BACKGROUND_COLOR,
    background_color_dark: DEFAULT_PAGE_BACKGROUND_COLOR_DARK,
    background_image_url: "",
    page_layout: "center",
  },
  widget: {
    logo_url: "",
    header_text_alignment: "center",
    logo_height: 36,
    logo_position: "center",
    social_buttons_layout: "bottom",
  },
};

/**
 * The dark colours the login page renders: the tenant's own `colors_dark`
 * values over the AuthHero dark palette. Nothing is derived from the light
 * colours; a tenant that turns dark mode on picks its own dark values.
 *
 * A dark primary set by the tenant carries its hover and focus colours with
 * it while those are unset, and its label is left out so the page picks a
 * readable one, instead of keeping the saffron defaults next to it.
 */
export function darkColorsWithDefaults(
  own: Record<string, unknown> | null | undefined,
): Record<string, string> {
  const set: Record<string, string> = {};
  for (const [key, value] of Object.entries(own ?? {})) {
    if (typeof value === "string" && value) set[key] = value;
  }
  const result: Record<string, string> = {
    ...(DEFAULT_DARK_COLORS as Record<string, string>),
    ...set,
  };
  if (set.primary_button) {
    result.base_hover_color = set.base_hover_color ?? set.primary_button;
    result.base_focus_color = set.base_focus_color ?? set.primary_button;
    if (!set.primary_button_label) delete result.primary_button_label;
  }
  return result;
}

/**
 * A theme with every dark value filled in: `colors_dark` from
 * `darkColorsWithDefaults`, and the AuthHero dark page background unless the
 * theme sets its own dark background or uses a background image (the light
 * image then stays in dark, and a dark image sits on the light colour).
 */
export function withDefaultDarkValues<
  T extends {
    colors_dark?: Record<string, unknown>;
    page_background?: Record<string, unknown>;
  },
>(theme: T | null | undefined): T | null | undefined {
  if (!theme) return theme;
  let result: T = {
    ...theme,
    colors_dark: darkColorsWithDefaults(theme.colors_dark),
  };
  const pb = theme.page_background;
  if (
    pb &&
    !pb.background_color_dark &&
    !pb.background_image_url &&
    !pb.background_image_url_dark
  ) {
    result = {
      ...result,
      page_background: {
        ...pb,
        background_color_dark: DEFAULT_PAGE_BACKGROUND_COLOR_DARK,
      },
    };
  }
  return result;
}
