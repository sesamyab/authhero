import { getInheritance, getOwn } from "./inheritance";

/**
 * The AuthHero branding the login page uses for a tenant that stores no
 * branding or theme and inherits none (`DEFAULT_BRANDING` in
 * packages/authhero/src/constants/defaultBranding.ts; keep in step). The
 * paths are on the auth server.
 */
export const BUILT_IN_ASSETS = {
  favicon_url: "/assets/brand/authhero-favicon.svg",
  logo_url: "/assets/brand/authhero-logo.svg",
  powered_by_logo_url: "/assets/brand/authhero-powered-by.svg",
  font_url: "/assets/fonts/familjen-grotesk.css",
} as const;

export const BUILT_IN_PRIMARY_COLOR = "#18181B";
export const BUILT_IN_PAGE_BACKGROUND_COLOR = "#F5F5F4";

/**
 * True when the login page renders `record`'s tenant with the built-in
 * AuthHero branding: it stores neither branding nor a theme and inherits
 * neither. False when that is unknown (a server without
 * `/branding/inherited`).
 */
export function usesBuiltInBranding(record: unknown): boolean {
  const own = getOwn(record);
  if (!own || own.branding || own.theme) return false;
  const inherited = getInheritance(record)?.inherited;
  return !inherited?.branding && !inherited?.theme;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isUnset = (v: unknown) => v === undefined || v === null || v === "";

/**
 * Fills the built-in values into a branding PATCH for a tenant on the
 * built-in look. Its first save stores a branding row, after which the login
 * page no longer falls back to the built-in branding; storing what the form
 * showed for the fields left empty keeps the page looking as it did.
 */
export function withBuiltInBranding(data: Obj): Obj {
  const out: Obj = { ...data };
  for (const key of [
    "favicon_url",
    "logo_url",
    "powered_by_logo_url",
  ] as const) {
    if (isUnset(out[key])) out[key] = BUILT_IN_ASSETS[key];
  }
  const font = isObj(out.font) ? out.font : {};
  if (isUnset(font.url)) out.font = { ...font, url: BUILT_IN_ASSETS.font_url };

  const colors = isObj(out.colors) ? { ...out.colors } : {};
  if (isUnset(colors.primary)) colors.primary = BUILT_IN_PRIMARY_COLOR;
  const background = isObj(colors.page_background)
    ? colors.page_background
    : {};
  if (isUnset(background.start)) {
    colors.page_background = {
      type: "solid",
      end: BUILT_IN_PAGE_BACKGROUND_COLOR,
      angle_deg: 0,
      ...Object.fromEntries(
        Object.entries(background).filter(([, v]) => !isUnset(v)),
      ),
      start: BUILT_IN_PAGE_BACKGROUND_COLOR,
    };
  }
  out.colors = colors;
  return out;
}
