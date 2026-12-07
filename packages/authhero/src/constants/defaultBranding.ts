import { Branding } from "@authhero/adapter-interfaces";
import {
  AUTHHERO_FAVICON_PATH,
  AUTHHERO_FONT_CSS_PATH,
  AUTHHERO_LOGO_PATH,
} from "../routes/universal-login/brand-assets";
import {
  DEFAULT_LIGHT_COLORS,
  DEFAULT_PAGE_BACKGROUND_COLOR,
} from "./defaultTheme";

/**
 * AuthHero branding, served from the package itself (`/u/brand/*`,
 * `/u/fonts/*`, also shipped in `dist/assets/u/`). The URLs are relative to
 * the auth server, so they work on every domain it is served on.
 */
export const DEFAULT_BRANDING: Branding = {
  colors: {
    primary: DEFAULT_LIGHT_COLORS.primary_button,
    page_background: {
      type: "solid",
      start: DEFAULT_PAGE_BACKGROUND_COLOR,
      end: DEFAULT_PAGE_BACKGROUND_COLOR,
      angle_deg: 0,
    },
  },
  logo_url: AUTHHERO_LOGO_PATH,
  favicon_url: AUTHHERO_FAVICON_PATH,
  font: {
    url: AUTHHERO_FONT_CSS_PATH,
  },
};

/**
 * The branding the login pages render with. A tenant that stores neither a
 * theme nor branding gets the full AuthHero look, logo included; a tenant
 * with either keeps exactly what it stores (a stored theme without a logo
 * must not suddenly show the AuthHero logo).
 */
export function brandingOrDefault<B extends Branding>(
  branding: B | null | undefined,
  theme: unknown,
): B | Branding | null {
  if (branding) return branding;
  return theme ? null : DEFAULT_BRANDING;
}
