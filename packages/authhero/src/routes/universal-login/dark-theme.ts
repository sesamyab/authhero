/**
 * Resolves the dark-scheme inputs of the login page from a tenant's theme and
 * branding.
 *
 * Precedence between the two stores: when a theme exists its values win, and
 * `branding` is only the fallback (logo, page background). The widget already
 * worked this way (`theme.widget.logo_url || branding.logo_url`); the page
 * chrome now does too.
 *
 * Fallback order per value in the dark scheme: explicit tenant dark field
 * (`theme.colors_dark`, `widget.logo_url_dark`, `page_background.*_dark`),
 * then the AuthHero dark default (see `withDefaultDarkValues`). Nothing is
 * derived from the light colours. The logo and a background image fall back
 * to the light ones. All dark fields are an AuthHero extension of the Auth0
 * theme format and optional.
 */
import {
  barToneFor,
  buildThemePageBackground,
  toHex,
} from "@authhero/widget/page-chrome";
import type {
  BarTone,
  BrandingPageBackground,
  ColorsDark,
} from "@authhero/widget/page-chrome";
import { sanitizeCssColor } from "./sanitization-utils";
import {
  DEFAULT_PAGE_BACKGROUND_COLOR_DARK,
  darkColorsWithDefaults,
  withDefaultDarkValues,
} from "../../constants/defaultTheme";

// Values end up inside a <style> block; keep anything that could close a
// declaration or the block out, on top of the generic colour check.
const UNSAFE_CSS_CHARS = /[;{}<>"'\\]/;

function safeColor(value: unknown): string {
  if (typeof value !== "string" || UNSAFE_CSS_CHARS.test(value)) return "";
  return sanitizeCssColor(value);
}

/**
 * Validate the protocol of a logo URL without HTML-escaping it. The chip
 * renderer escapes for the attribute, and escaping here as well turns `&`
 * into `&amp;amp;`, which breaks URLs with several query parameters.
 */
function safeLogoUrl(url: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  try {
    const parsed = new URL(url);
    return ["http:", "https:", "data:"].includes(parsed.protocol) ? url : null;
  } catch {
    return url.startsWith("/") && !url.startsWith("//") ? url : null;
  }
}

/** Page background for the dark scheme when the tenant configured none. */
export const DEFAULT_DARK_PAGE_BACKGROUND = DEFAULT_PAGE_BACKGROUND_COLOR_DARK;

/**
 * The colours the light page background is painted with, following the same
 * order as `buildThemePageBackground`: theme colour, then the branding
 * background (a colour or both gradient stops), then the stock `#f5f5f5`.
 */
function lightBackgroundColors(
  themeColor: unknown,
  brandingBackground: BrandingPageBackground | undefined,
): string[] {
  const color = safeColor(themeColor);
  if (color) return [color];
  if (typeof brandingBackground === "string") {
    return [safeColor(brandingBackground) || "#f5f5f5"];
  }
  if (brandingBackground && typeof brandingBackground === "object") {
    const start = safeColor(brandingBackground.start);
    const end = safeColor(brandingBackground.end);
    if (brandingBackground.type === "linear-gradient" && start && end) {
      return [start, end];
    }
    if (start) return [start];
  }
  return ["#f5f5f5"];
}

/**
 * A dark primary the page cannot resolve (an exotic colour name) has no label
 * it can pick for it, so without a label of the tenant's own it is ignored
 * and the default primary and label stay together.
 */
function resolvableDarkPrimary(
  colorsDark: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const primary = colorsDark?.primary_button;
  if (
    typeof primary === "string" &&
    primary &&
    !colorsDark?.primary_button_label &&
    !toHex(primary)
  ) {
    const { primary_button: _ignored, ...rest } = colorsDark!;
    return rest;
  }
  return colorsDark;
}

export function sanitizeColorsDark(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  colorsDark: any,
): ColorsDark | undefined {
  if (!colorsDark || typeof colorsDark !== "object") return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(colorsDark)) {
    const safe = safeColor(value);
    if (safe) out[key] = safe;
  }
  return Object.keys(out).length ? (out as ColorsDark) : undefined;
}

export type DarkPageInputs = {
  /** Sanitized explicit dark colour overrides. */
  colorsDark?: ColorsDark;
  /** Light brand link colour, so derived dark keeps it. */
  linkColor?: string;
  /**
   * CSS `background` for the dark scheme: the tenant's dark colour/image, or
   * a default dark colour when the light page is a plain light colour.
   * Undefined = same as light.
   */
  darkBackground?: string;
  /** Logo for the light scheme (theme wins over branding). */
  logoUrl: string | null;
  /** Logo for the dark scheme, only when the theme defines one. */
  logoUrlDark: string | null;
  hasDarkLogo: boolean;
  /** Any page background image, light or dark (drives the chip surface). */
  hasBgImage: boolean;
  /**
   * Text tone of the bars on a solid page background, per scheme, from the
   * page background colours (both gradient stops). Not light/dark mode: a
   * dark brand background gets light text in the light scheme too.
   */
  barTone: { light: BarTone; dark: BarTone };
};

export function resolveDarkPageInputs(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  theme: any,
  branding:
    | {
        logo_url?: string;
        colors?: { page_background?: BrandingPageBackground };
      }
    | null
    | undefined,
  themePageBackground?: {
    background_color?: string;
    background_image_url?: string;
    background_color_dark?: string;
    background_image_url_dark?: string;
  },
): DarkPageInputs {
  // Unset dark values come from the AuthHero dark palette.
  theme = withDefaultDarkValues(
    theme && {
      ...theme,
      colors_dark: resolvableDarkPrimary(theme.colors_dark),
    },
  );
  const pb = themePageBackground
    ? withDefaultDarkValues({ page_background: themePageBackground })
        ?.page_background
    : theme?.page_background;
  const logo = theme?.widget?.logo_url || branding?.logo_url;
  const logoUrl = safeLogoUrl(logo);
  const logoUrlDark = logoUrl
    ? safeLogoUrl(theme?.widget?.logo_url_dark)
    : null;

  const darkColor = safeColor(pb?.background_color_dark);
  const darkImage = pb?.background_image_url_dark;
  const lightColors = lightBackgroundColors(
    pb?.background_color,
    branding?.colors?.page_background,
  );
  let darkBackground: string | undefined;
  if (darkColor || darkImage) {
    // Dark colour -> light colour; dark image -> light image. The colour sits
    // under the image, as in the light scheme.
    darkBackground = buildThemePageBackground(
      {
        background_color: darkColor || pb?.background_color,
        background_image_url: darkImage || pb?.background_image_url,
      },
      undefined,
    );
  } else if (!pb?.background_image_url) {
    // Without a dark background of its own the page gets the AuthHero dark
    // one. A page with an image keeps it: the chips get a pill surface there.
    darkBackground = DEFAULT_DARK_PAGE_BACKGROUND;
  }

  const lightTone = barToneFor(lightColors);
  // The default dark background is dark, so its bars take light text.
  const darkTone = darkColor
    ? barToneFor([darkColor])
    : darkBackground === DEFAULT_DARK_PAGE_BACKGROUND
      ? "light"
      : lightTone;

  return {
    barTone: { light: lightTone, dark: darkTone },
    colorsDark: sanitizeColorsDark(
      theme?.colors_dark ?? darkColorsWithDefaults(undefined),
    ),
    linkColor: safeColor(theme?.colors?.links_focused_components) || undefined,
    darkBackground,
    logoUrl,
    logoUrlDark,
    hasDarkLogo: !!logoUrlDark,
    hasBgImage: !!(pb?.background_image_url || darkImage),
  };
}
