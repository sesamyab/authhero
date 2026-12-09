import { BUILT_IN_KEY, getInheritance, getOwn, getPath } from "./inheritance";

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The built-in AuthHero assets that fill unset branding fields
 * (`DEFAULT_BRANDING` in packages/authhero/src/constants/defaultBranding.ts;
 * keep in step). The paths are on the auth server.
 */
export const BUILT_IN_ASSETS = {
  favicon_url: "/assets/brand/authhero-favicon.svg",
  logo_url: "/assets/brand/authhero-logo.svg",
  powered_by_logo_url: "/assets/brand/authhero-powered-by.svg",
  powered_by_logo_url_dark: "/assets/brand/authhero-powered-by-dark.svg",
  font_url: "/assets/fonts/familjen-grotesk.css",
} as const;

/** The built-in theme's primary and page background colours. */
export const BUILT_IN_PRIMARY_COLOR = "#18181B";
export const BUILT_IN_PAGE_BACKGROUND_COLOR = "#F5F5F4";

/**
 * True when the login page fills `record`'s empty logo, favicon, font and
 * powered-by fields with the built-in AuthHero assets. The form shows the
 * inherited values, so an empty field is unset at every layer above them.
 * False when that is unknown (a server without `/branding/inherited`).
 */
export function builtInAssetsApply(record: unknown): boolean {
  return !!getOwn(record) && isObj(record) && record[BUILT_IN_KEY] === true;
}

/**
 * True when the login page renders `record`'s tenant with the built-in theme
 * (it stores and inherits none), whose colours then apply to empty colour
 * fields.
 */
export function usesBuiltInTheme(record: unknown): boolean {
  const own = getOwn(record);
  if (!own || own.theme) return false;
  return !getInheritance(record)?.inherited.theme;
}

/**
 * True when the built-in colour applies to the empty branding colour at
 * `path` of `record`: the built-in theme is used and the control plane's
 * branding doesn't set that colour (the form then shows the inherited one,
 * which is also what the login page uses).
 */
export function usesBuiltInColor(record: unknown, path: string): boolean {
  if (!usesBuiltInTheme(record)) return false;
  const branding = getInheritance(record)?.inherited.branding;
  const isSet = (v: unknown) => v !== undefined && v !== null && v !== "";
  // A colour object may also be stored as a plain string (Auth0 allows
  // `colors.page_background: "#fff"`), which sets every colour under it.
  const parts = path.split(".");
  for (let i = 1; i < parts.length; i++) {
    const parent = getPath(branding, parts.slice(0, i).join("."));
    if (typeof parent === "string" && isSet(parent)) return false;
  }
  return !isSet(getPath(branding, path));
}
