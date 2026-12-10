import { Branding, Theme } from "@authhero/adapter-interfaces";
import {
  AUTHHERO_FAVICON_PATH,
  AUTHHERO_FONT_CSS_PATH,
  AUTHHERO_LOGO_PATH,
  AUTHHERO_POWERED_BY_DARK_PATH,
  AUTHHERO_POWERED_BY_PATH,
} from "../routes/brand-assets";
import {
  DEFAULT_LIGHT_COLORS,
  DEFAULT_PAGE_BACKGROUND_COLOR,
} from "./defaultTheme";

/**
 * AuthHero branding, served from the package itself (`/assets/brand/*`,
 * `/assets/fonts/*`, also shipped in `dist/assets/assets/`). The URLs are relative to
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
  powered_by_logo_url: AUTHHERO_POWERED_BY_PATH,
  font: {
    url: AUTHHERO_FONT_CSS_PATH,
  },
};

/**
 * The built-in AuthHero assets fill what a tenant leaves unset, field by
 * field: its own branding, then what it inherits from its control plane (the
 * adapters merge that in), then these. A tenant that sets only a primary
 * colour keeps the AuthHero logo, favicon, font and powered-by mark, and
 * follows them when they change. The theme's logo and font win over the
 * branding's, so the built-in ones only fill in when neither is set.
 *
 * `enabled: false` (`init({ builtInBranding: false })`) turns this off for
 * deployments whose tenants should show only what they store.
 */
export function withBuiltInBranding(
  branding: Branding | null | undefined,
  theme: Pick<Theme, "widget" | "fonts"> | null | undefined,
  enabled = true,
): Branding | null {
  if (!enabled) return branding ?? null;
  const out: Branding = { ...branding };
  if (!out.logo_url && !theme?.widget?.logo_url) {
    out.logo_url = DEFAULT_BRANDING.logo_url;
  }
  if (!out.favicon_url) out.favicon_url = DEFAULT_BRANDING.favicon_url;
  if (!out.powered_by_logo_url) {
    out.powered_by_logo_url = DEFAULT_BRANDING.powered_by_logo_url;
  }
  if (!out.font?.url && !theme?.fonts?.font_url) {
    out.font = { ...out.font, url: DEFAULT_BRANDING.font!.url };
  }
  return out;
}

/**
 * The favicon a login page shows. A tenant's own favicon (and its dark
 * variant) only shows on its custom domain; the shared auth domain belongs
 * to the deployment, so it shows the built-in AuthHero favicon, or none
 * when the built-in assets are off.
 */
export function withDomainFavicon<B extends Branding>(
  branding: B | null,
  customDomain: string | undefined,
  builtIn = true,
): B | null {
  if (!branding || customDomain) return branding;
  return {
    ...branding,
    favicon_url: builtIn ? DEFAULT_BRANDING.favicon_url : undefined,
    favicon_url_dark: undefined,
  };
}

/** False when the deployment turned the built-in AuthHero assets off. */
export function builtInBrandingEnabled(
  env: { builtInBranding?: boolean } | undefined,
): boolean {
  return env?.builtInBranding !== false;
}

export type PoweredByLogo = {
  url: string;
  darkUrl?: string;
  alt: string;
  href?: string;
  height?: number;
};

/**
 * The powered-by mark of the login page footer: the deployment's
 * `poweredByLogo` (set in code) wins, then the branding's
 * `powered_by_logo_url` with its `powered_by_logo_url_dark` and
 * `powered_by_logo_link_url` (the built-in defaults carry the AuthHero mark,
 * with a dark variant and a link). Only an http(s) link is used.
 */
export function resolvePoweredByLogo(
  configured: PoweredByLogo | undefined,
  branding: Branding | null | undefined,
): PoweredByLogo | undefined {
  if (configured) return configured;
  const url = branding?.powered_by_logo_url;
  if (!url) return undefined;
  const darkUrl = branding?.powered_by_logo_url_dark || undefined;
  const href = httpUrl(branding?.powered_by_logo_link_url);
  if (url === AUTHHERO_POWERED_BY_PATH) {
    return {
      url,
      darkUrl: darkUrl ?? AUTHHERO_POWERED_BY_DARK_PATH,
      alt: "Powered by AuthHero",
      href: href ?? "https://www.authhero.net",
      height: 20,
    };
  }
  return { url, darkUrl, alt: "Powered by", href };
}

/**
 * The URL as parsed when it is an absolute http(s) URL, else undefined. The
 * parsed form, so `https:example.com` links to `https://example.com/` and not
 * to a path relative to the login page.
 */
function httpUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
