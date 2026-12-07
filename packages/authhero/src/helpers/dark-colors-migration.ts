import { Branding, DataAdapters, Theme } from "@authhero/adapter-interfaces";
import { DEFAULT_LIGHT_COLORS } from "../constants/defaultTheme";
import { isDarkModeToggleEnabled } from "./dark-mode";

// The widget's page-chrome helpers are ESM only; a dynamic import also loads
// them from the CommonJS login-migration CLI.
const pageChrome = () => import("@authhero/widget/page-chrome");

/**
 * Before dark mode became opt-in, a theme with its own light colours and no
 * `colors_dark` got a dark palette derived from its light colours at render
 * time. The login page no longer derives anything: unset dark colours come
 * from the AuthHero dark palette. `freezeDerivedDarkColors` stores the
 * colours a tenant's dark scheme used to render as its own `colors_dark`, so
 * tenants that show a dark scheme keep looking the same after the upgrade.
 */

export type DarkColorsMigrationData = Pick<DataAdapters, "themes" | "branding">;

/** The `colors_dark` key each dark CSS variable of the widget comes from. */
const VAR_FOR_KEY: Record<string, string> = {
  primary_button: "--ah-color-primary",
  primary_button_label: "--ah-color-text-on-primary",
  secondary_button_border: "--ah-btn-secondary-border",
  secondary_button_label: "--ah-btn-secondary-text",
  body_text: "--ah-color-text",
  header: "--ah-color-text-header",
  input_labels_placeholders: "--ah-color-text-label",
  input_filled_text: "--ah-color-input-text",
  widget_background: "--ah-color-bg",
  input_background: "--ah-color-input-bg",
  widget_border: "--ah-widget-border-color",
  input_border: "--ah-color-border",
  links_focused_components: "--ah-color-link",
  base_focus_color: "--ah-color-focus-ring",
  base_hover_color: "--ah-color-primary-hover",
  error: "--ah-color-error",
  success: "--ah-color-success",
  icons: "--ah-color-icon",
};

/** The dark page background the login page used before the change. */
const LEGACY_DARK_PAGE_BACKGROUND = "#111827";

const sameColor = (a: unknown, b: unknown) =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.toLowerCase() === b.toLowerCase();

function isAuthHeroLightPalette(colors: Theme["colors"] | undefined) {
  return Object.entries(DEFAULT_LIGHT_COLORS).every(
    ([key, value]) =>
      key === "captcha_widget_theme" ||
      sameColor((colors as Record<string, unknown>)?.[key], value),
  );
}

/**
 * The dark colours a theme rendered with under the old derivation: explicit
 * `colors_dark` values, then the derived values, then (for colours the
 * derivation left alone) the light value.
 */
export async function legacyDarkColors(
  theme: Theme,
  branding: Branding | null | undefined,
): Promise<Record<string, string>> {
  const { buildDarkVars } = await pageChrome();
  const light = (theme.colors ?? {}) as Record<string, string | undefined>;
  const vars = buildDarkVars(
    light.primary_button || branding?.colors?.primary,
    {
      linkColor: light.links_focused_components,
      colorsDark: theme.colors_dark,
    },
  );
  const out: Record<string, string> = {};
  for (const [key, cssVar] of Object.entries(VAR_FOR_KEY)) {
    const value = vars[cssVar] || light[key];
    if (value) out[key] = value;
  }
  return out;
}

export interface FreezeDarkColorsResult {
  tenant_id: string;
  status:
    | "frozen"
    | "no-theme"
    | "dark-mode-off"
    | "authhero-palette"
    | "already-set";
  /** The dark values written (or, with dryRun, that would be written). */
  colors_dark?: Record<string, string>;
  background_color_dark?: string;
}

/**
 * Store the dark colours `tenantId`'s theme used to render as its own
 * `colors_dark`, filling only the keys it leaves unset. Skips tenants that
 * have no theme of their own, show no dark scheme after the upgrade (dark
 * mode off and no theme switch) or use the AuthHero light palette.
 *
 * `controlPlaneBranding` is the branding a child tenant inherits: its
 * `dark_mode` and `dark_mode_toggle` apply while the tenant's own are unset.
 */
export async function freezeDerivedDarkColors(
  data: DarkColorsMigrationData,
  tenantId: string,
  {
    dryRun = false,
    controlPlaneBranding,
  }: { dryRun?: boolean; controlPlaneBranding?: Branding | null } = {},
): Promise<FreezeDarkColorsResult> {
  const theme = await data.themes.get(tenantId, "default");
  if (!theme) return { tenant_id: tenantId, status: "no-theme" };

  const own = await data.branding.get(tenantId);
  const branding: Branding = {
    ...own,
    dark_mode: own?.dark_mode ?? controlPlaneBranding?.dark_mode,
    dark_mode_toggle:
      own?.dark_mode_toggle ?? controlPlaneBranding?.dark_mode_toggle,
    colors: own?.colors ?? controlPlaneBranding?.colors,
  };
  const darkShown =
    branding.dark_mode === "dark" ||
    branding.dark_mode === "auto" ||
    isDarkModeToggleEnabled(branding);
  if (!darkShown) return { tenant_id: tenantId, status: "dark-mode-off" };
  if (isAuthHeroLightPalette(theme.colors)) {
    return { tenant_id: tenantId, status: "authhero-palette" };
  }

  const legacy = await legacyDarkColors(theme, branding);
  const stored = (theme.colors_dark ?? {}) as Record<string, unknown>;
  const missing = Object.fromEntries(
    Object.entries(legacy).filter(([key]) => !stored[key]),
  );

  // The old dark page background: #111827 behind a light, image-less page;
  // otherwise the light page stayed as it was.
  const pb = theme.page_background;
  let backgroundColorDark: string | undefined;
  if (pb && !pb.background_color_dark && !pb.background_image_url) {
    const { isLightColor } = await pageChrome();
    const lightBackground = pb.background_color || "#f5f5f5";
    backgroundColorDark = isLightColor(lightBackground)
      ? LEGACY_DARK_PAGE_BACKGROUND
      : lightBackground;
  }

  if (!Object.keys(missing).length && !backgroundColorDark) {
    return { tenant_id: tenantId, status: "already-set" };
  }

  const colorsDark = { ...stored, ...missing } as Theme["colors_dark"];
  if (!dryRun) {
    await data.themes.update(tenantId, "default", {
      colors_dark: colorsDark,
      ...(backgroundColorDark && pb
        ? {
            page_background: {
              ...pb,
              background_color_dark: backgroundColorDark,
            },
          }
        : {}),
    });
  }
  return {
    tenant_id: tenantId,
    status: "frozen",
    colors_dark: missing,
    background_color_dark: backgroundColorDark,
  };
}
