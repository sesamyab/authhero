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
