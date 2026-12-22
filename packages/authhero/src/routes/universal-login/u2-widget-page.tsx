/**
 * Shared widget page rendering for U2 routes.
 *
 *   ┌─────────────────────────────────────────┐
 *   │ [logo]                     (header bar) │   optional: a template with
 *   ├─────────────────────────────────────────┤   {% authhero:bar position="top" %}
 *   │                                         │
 *   │              ┌──────────┐               │
 *   │              │ [logo]   │               │   <- widget's own header
 *   │              │  widget  │               │      (default logo position)
 *   │              └──────────┘               │
 *   │                                         │
 *   ├─────────────────────────────────────────┤
 *   │ Terms · Privacy   powered by  [◐][Lang] │   footer bar: start/center/end
 *   └─────────────────────────────────────────┘
 *
 * The body is a column: [header bar] `.ah-page` [footer bar]. The bars are in
 * normal flow and full width, with their content aligned to the widget
 * column. Over a background image they are frosted; on a solid background
 * they are transparent with a hairline and a text colour computed from the
 * page background. Layout variants are Liquid templates (see
 * universal-login-template.tsx), not branding fields.
 */

import { raw } from "hono/html";
import {
  sanitizeUrl,
  sanitizeCssColor,
  escapeHtml,
} from "./sanitization-utils";
/**
 * Page chrome lives in the widget package so the demo server renders the
 * exact same CSS and markup this page does. It used to be defined here and
 * hand-mirrored in the demo, which drifted (the phone layout was wrong in one
 * and not the other). Everything below is framework-free: strings in, strings
 * out — this module resolves i18n and hands over finished labels.
 */
import {
  buildBodyLayout,
  buildPageCss,
  renderFooterBar,
  withUiLocales,
  LANGUAGE_MENU_SCRIPT,
  buildDarkVars,
  darkContrastRatio,
  renderFontHead,
  resolveCustomFontUrl,
} from "@authhero/widget/page-chrome";
import { onLoginBasePath } from "../../login-path";
import type {
  ColorsDark,
  LanguageMenuLabels,
  ThemeSwitchLabels,
} from "@authhero/widget/page-chrome";
import type {
  DarkModePreference,
  LogoPosition,
  LanguageOption,
} from "@authhero/widget/page-chrome";
export type {
  DarkModePreference,
  LogoPosition,
  ChipStyle,
  LanguageOption,
} from "@authhero/widget/page-chrome";
import type { Branding, Theme } from "@authhero/adapter-interfaces";
import { withTenantLegalDefaults } from "./legal-links";
import { getCookie } from "hono/cookie";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { resolveDarkPageInputs } from "./dark-theme";
import { isDarkModeToggleEnabled } from "../../helpers/dark-mode";
import { resolvePoweredByLogo } from "../../constants/defaultBranding";
import { buildHash } from "../../build-hash";
import { createTranslation, getLocaleDisplayName } from "../../i18n";
import { resolveLocaleFromContext } from "../../utils/locale";
import {
  applyUniversalLoginTemplate,
  renderUniversalLoginTemplate,
  templateIsFullDocument,
} from "./universal-login-template";
import { buildEmbedPageScript, type EmbedLoginContext } from "./embed";
import { detectEmbeddedBrowser } from "../../utils/embedded-browser";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export { isDarkModeToggleEnabled };

/**
 * Resolve the dark-mode preference for the current request.
 *
 * Priority: per-user `ah-dark-mode` cookie > tenant `branding.dark_mode` >
 * "light" (dark mode is off by default).
 * The cookie lets a user override the tenant default for the rest of their
 * session. While the switch is hidden (see `isDarkModeToggleEnabled`) the
 * cookie is ignored, so the tenant's scheme always applies.
 */
export function resolveDarkMode(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ctx: any,
  branding: Branding | null | undefined,
): DarkModePreference {
  if (isDarkModeToggleEnabled(branding)) {
    const cookie = getCookie(ctx, "ah-dark-mode");
    if (cookie === "dark" || cookie === "light" || cookie === "auto") {
      return cookie;
    }
  }
  const fromBranding = branding?.dark_mode;
  if (
    fromBranding === "dark" ||
    fromBranding === "light" ||
    fromBranding === "auto"
  ) {
    return fromBranding;
  }
  return "light";
}

export type WidgetPageProps = {
  widgetHtml: string;
  screenId: string;
  branding?: {
    colors?: {
      primary?: string;
      page_background?:
        | string
        | { type?: string; start?: string; end?: string; angle_deg?: number };
    };
    logo_url?: string;
    favicon_url?: string;
    favicon_url_dark?: string;
    font?: { url?: string };
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  theme?: any;
  themePageBackground?: {
    background_color?: string;
    background_image_url?: string;
    page_layout?: string;
  };
  clientName: string;
  poweredByLogo?: {
    url: string;
    darkUrl?: string;
    alt: string;
    href?: string;
    height?: number;
  };
  language?: string;
  availableLanguages?: string[];
  termsAndConditionsUrl?: string;
  privacyUrl?: string;
  darkMode?: DarkModePreference;
  /**
   * Whether to render the user-facing dark-mode toggle. Defaults to true;
   * false when the tenant locked the scheme (`branding.dark_mode_toggle`).
   */
  darkModeToggle?: boolean;
  /**
   * Where to render the tenant logo on the page.
   * - "widget" (default): inside the widget card, via the widget's own header.
   * - "chip" (deprecated `logo_placement` value): the widget's internal logo
   *   is suppressed (callers use `derivePageLogoPlacement` to clone the theme
   *   before SSR) and the template places the logo, e.g. in a header bar.
   * - "none": no logo on the page or in the widget.
   *
   * If not provided, defaults to `theme.page_background.logo_placement`,
   * falling back to "widget".
   */
  logoPosition?: LogoPosition;
  /**
   * The current request URL. The language picker's links are built from it
   * so they keep every query parameter (`state` …) and work without JS.
   */
  currentUrl?: string;
  /** Optional inline script injected at page level (e.g. WebAuthn ceremony) */
  extraScript?: string;
  /**
   * When set, replaces the default body content (widget + chips) with a
   * pre-expanded HTML fragment. Used by the universal-login custom-template
   * path: the tenant's template is run through `applyUniversalLoginTemplate`
   * and the resulting body markup is injected here, while the page shell
   * (html/head, dark-mode runtime, background tint, body styling) is still
   * managed by this component.
   */
  customBodyHtml?: string;
  /**
   * Bars a body-fragment template placed with `{% authhero:bar %}` (or
   * `authhero:footer`). They are hoisted out of `.ah-page` so they always
   * span the page edge to edge.
   */
  customTopBarHtml?: string;
  customBottomBarHtml?: string;
  /**
   * Set when the page renders inside an iframe on the application's site
   * (see embed.ts). The page then drops the chips and footer, collapses to
   * the widget's own height on a transparent background so the embedding
   * modal supplies the frame, and runs the resize/relay script.
   */
  embed?: EmbedLoginContext;
  /**
   * Set when the User-Agent is an in-app/embedded browser (Instagram, Facebook,
   * WebViews, ...) that tends to drop sessions. Renders a banner recommending
   * the device's default browser.
   */
  embeddedBrowser?: { name?: string };
};

/** Fixed top banner for embedded-browser users; sits above the page chrome. */
const EMBEDDED_BROWSER_CSS = `
    .ah-embedded-warning { position: fixed; top: 0; left: 0; right: 0; z-index: 1000; box-sizing: border-box; padding: 10px 16px; background: #fff7ed; color: #9a3412; border-bottom: 1px solid #fed7aa; font: 13px/1.4 system-ui, -apple-system, sans-serif; text-align: left; }
    .ah-embedded-warning strong { display: block; font-size: 14px; }
    .ah-embedded-warning p { margin: 2px 0 0; }
    .ah-private-warning.hidden { display: none; }
    .ah-dark-mode .ah-embedded-warning { background: #431407; color: #ffedd5; border-bottom-color: #7c2d12; }
    @media (prefers-color-scheme: dark) { html:not(.ah-light-mode) .ah-embedded-warning { background: #431407; color: #ffedd5; border-bottom-color: #7c2d12; } }
`;

export { detectEmbeddedBrowser } from "../../utils/embedded-browser";

/**
 * Overrides for the embedded (iframe) layout. Appended after the shared page
 * CSS so they win by cascade; `!important` on the backgrounds because the
 * phone breakpoints set them with higher-specificity dark-mode selectors.
 */
const EMBED_PAGE_CSS = `
    html, body { background: transparent !important; }
    body { min-height: 0; display: block; padding: 0; }
    .ah-page { display: block; width: 100%; max-width: none; margin: 0; padding: 0; }
    .widget-container { width: 100%; }
    .ah-bg-tint, .ah-chip, .ah-chip-legal, .ah-bar { display: none; }
    authhero-widget { padding-bottom: 0; }
`;

// ---------------------------------------------------------------------------
// i18n bridge for the shared chrome
//
// The chrome renderers in @authhero/widget/page-chrome take finished strings
// so they don't depend on authhero's i18n stack. These two helpers resolve
// the only labels the chrome needs.
// ---------------------------------------------------------------------------

/**
 * Options for the language picker, in the given order: each language's own
 * name and — when `currentUrl` is known — a link that keeps every query
 * parameter and sets `ui_locales`.
 */
export function buildLanguageOptions(
  availableLanguages?: string[],
  opts: { currentUrl?: string } = {},
): LanguageOption[] | undefined {
  if (!availableLanguages) return undefined;
  return availableLanguages.map((value) => ({
    value,
    label: getLocaleDisplayName(value),
    href: opts.currentUrl
      ? withUiLocales(onLoginBasePath(opts.currentUrl), value)
      : undefined,
  }));
}

/** Every translated label the page chrome needs, in the page's language. */
export function resolveChromeLabels(language?: string): {
  termsLabel: string;
  privacyLabel: string;
  termsLongLabel: string;
  legalLabel: string;
  legalSentence: string;
  theme: ThemeSwitchLabels;
  languageMenu: LanguageMenuLabels;
} {
  const { m } = createTranslation("common", "common", language || "en");
  return {
    termsLabel: m.termsShortText(),
    privacyLabel: m.privacyPolicyText(),
    termsLongLabel: m.termsOfServiceText(),
    legalLabel: m.legalLinksLabel(),
    legalSentence: m.legalSentenceText({
      terms: "{terms}",
      privacy: "{privacy}",
    }),
    theme: {
      group: m.themeLabel(),
      auto: m.themeAutoText(),
      light: m.themeLightText(),
      dark: m.themeDarkText(),
    },
    languageMenu: {
      language: m.languageLabel(),
      close: m.doneText(),
    },
  };
}

// ---------------------------------------------------------------------------
// Widget container style
// ---------------------------------------------------------------------------

/**
 * Build the inline `style` value for the widget container: the per-tenant CSS
 * variables, and nothing else. Custom templates inject the widget into a
 * tenant-controlled body fragment, so these have to be forwarded or
 * primary-color theming is lost on the custom-template path.
 *
 * The responsive width lives in the stylesheet (`.widget-container` in
 * `buildPageCss`) rather than here. It is identical for every tenant, and an
 * inline declaration would outrank the phone breakpoints that override it —
 * which is what forced the whole mobile block to shout with !important.
 */
function buildWidgetContainerStyle(
  branding: WidgetPageProps["branding"],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  theme: any,
): string {
  const cssVariables: string[] = [];
  const primaryColor = sanitizeCssColor(branding?.colors?.primary);
  if (primaryColor) {
    cssVariables.push(`--ah-color-primary: ${primaryColor}`);
  }
  const effectivePrimaryBtn =
    sanitizeCssColor(theme?.colors?.primary_button) || primaryColor;
  if (effectivePrimaryBtn) {
    const BIAS = 1.35;
    const whiteContrast = darkContrastRatio(effectivePrimaryBtn, "#ffffff");
    const blackContrast = darkContrastRatio(effectivePrimaryBtn, "#000000");
    const textOnPrimary =
      blackContrast > whiteContrast * BIAS ? "#000000" : "#ffffff";
    cssVariables.push(`--ah-color-text-on-primary: ${textOnPrimary}`);
  }
  // The card's shadow, for when the page draws the card itself
  // (`{% auth0:widget powered-by="inside" %}`). Its radius comes from
  // `--ah-card-radius`, set on :root by buildPageCss.
  if (theme?.borders?.show_widget_shadow === false) {
    cssVariables.push(`--ah-card-shadow: none`);
  }
  return cssVariables.join("; ");
}

// ---------------------------------------------------------------------------
// Dark-mode runtime
// ---------------------------------------------------------------------------

/**
 * Build the dark-mode CSS-variable set serialized for the client runtime.
 * Mirrors the contrast adjustments `darkModeCssVarRules` applies so the
 * toggled dark theme matches the prefers-dark CSS.
 */
function buildDarkVarsJson(
  effectivePrimary?: string,
  opts: { linkColor?: string; colorsDark?: ColorsDark } = {},
): string {
  return JSON.stringify(buildDarkVars(effectivePrimary, opts));
}

/**
 * Inline JS that puts a fixed scheme on `<html>`, mirroring the class and
 * `data-mode` attribute the default page shell renders server-side.
 */
function buildFixedModeScript(mode: "light" | "dark"): string {
  return `(function(){var h=document.documentElement;h.classList.remove('ah-dark-mode','ah-light-mode');h.classList.add(${JSON.stringify(`ah-${mode}-mode`)});h.setAttribute('data-mode',${JSON.stringify(mode)})})();`;
}

/** Inline JS that applies dark-mode CSS vars to the widget's shadow DOM. */
function buildDarkModeRuntimeScript(darkVarsJson: string): string {
  return `(function(){
try{var p=localStorage.getItem('ah-dark-mode');if(p!==null&&!document.cookie.match(/ah-dark-mode=/)){var v=p==='1'?'dark':'light';document.cookie='ah-dark-mode='+v+';path=/;max-age=31536000;SameSite=Lax';localStorage.removeItem('ah-dark-mode')}}catch(e){}
var dv=${darkVarsJson};var lv=null;
function snap(w){if(lv)return;lv={};for(var k in dv)lv[k]=w.style.getPropertyValue(k)}
function apply(w){snap(w);for(var k in dv)w.style.setProperty(k,dv[k])}
function remove(w){snap(w);for(var k in dv){if(lv[k])w.style.setProperty(k,lv[k]);else w.style.removeProperty(k)}}
window.__ahDarkMode=function(mode){
var w=document.querySelector('authhero-widget');if(!w)return;
if(mode==='dark'){apply(w)}
else if(mode==='light'){remove(w)}
else{if(window.matchMedia&&window.matchMedia('(prefers-color-scheme:dark)').matches){apply(w)}else{remove(w)}}
};
var h=document.documentElement;
var cur=h.classList.contains('ah-dark-mode')?'dark':h.classList.contains('ah-light-mode')?'light':'auto';
window.__ahDarkMode(cur);
if(window.matchMedia){window.matchMedia('(prefers-color-scheme:dark)').addEventListener('change',function(){
var h2=document.documentElement;if(!h2.classList.contains('ah-dark-mode')&&!h2.classList.contains('ah-light-mode')){window.__ahDarkMode('auto')}
})}
})()`;
}

// ---------------------------------------------------------------------------
// Head essentials (Auth0 `{%- auth0:head -%}` compatibility)
// ---------------------------------------------------------------------------

/**
 * The functional `<head>` contents the page shell injects, as an HTML string.
 *
 * This is what the `{%- auth0:head -%}` slot emits when a tenant uploads a
 * full-document (Auth0-style) template. It carries only the essentials the
 * widget needs to render and theme — the page CSS, fonts, favicon, the widget
 * script, and the dark-mode runtime. Unlike the default body-fragment path,
 * a full-document template owns its own layout/CSS, so the curated chip chrome
 * is not forced on it (the `authhero:*` chip slots remain available if wanted).
 */
export function buildHeadEssentials(opts: {
  clientName: string;
  branding?: WidgetPageProps["branding"];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  theme?: any;
  /**
   * The resolved scheme. The tenant's template owns `<html>`, so a fixed
   * "light"/"dark" is applied by a script that sets the mode class before
   * the dark-mode runtime reads it. "auto" (or unset) follows the OS.
   */
  darkMode?: DarkModePreference;
}): string {
  const faviconUrl = sanitizeUrl(opts.branding?.favicon_url);
  const faviconUrlDark = sanitizeUrl(opts.branding?.favicon_url_dark);
  const customFontUrl = resolveCustomFontUrl(opts.theme, opts.branding);
  const fontUrl = sanitizeUrl(customFontUrl);
  const primaryColor = sanitizeCssColor(opts.branding?.colors?.primary);
  const themePrimary = sanitizeCssColor(opts.theme?.colors?.primary_button);
  const widgetBackground =
    sanitizeCssColor(opts.theme?.colors?.widget_background) || "#ffffff";
  // Full-document templates own `<body>`, so the page layout has to come from
  // the stylesheet — otherwise the widget renders top-left on a bare white
  // page ("no styles"). This centers it on the page background, matching what
  // Auth0's own `auth0:head` ships.
  const bodyLayout = buildBodyLayout({
    themePageBackground: opts.theme?.page_background,
    brandingPageBackground: opts.branding?.colors?.page_background,
    fontUrl,
  });
  const dark = resolveDarkPageInputs(
    opts.theme,
    opts.branding,
    opts.theme?.page_background,
  );
  const pageCss = buildPageCss({
    primaryColor,
    themePrimary,
    widgetBackground,
    hasBgImage: dark.hasBgImage,
    bodyLayout,
    colorsDark: dark.colorsDark,
    linkColor: dark.linkColor,
    darkBackground: dark.darkBackground,
    hasDarkLogo: dark.hasDarkLogo,
    barTone: dark.barTone,
    cardRadius: opts.theme?.borders?.widget_corner_radius,
    logoHeight: opts.theme?.widget?.logo_height,
  });
  const darkVarsJson = buildDarkVarsJson(themePrimary || primaryColor, {
    linkColor: dark.linkColor,
    colorsDark: dark.colorsDark,
  });

  return [
    `<meta charset="UTF-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1.0">`,
    `<title>Sign in - ${escapeHtml(opts.clientName)}</title>`,
    faviconUrl ? `<link rel="icon" href="${faviconUrl}">` : "",
    faviconUrl && faviconUrlDark
      ? `<link rel="icon" href="${faviconUrlDark}" media="(prefers-color-scheme: dark)">`
      : "",
    renderFontHead(customFontUrl),
    `<style>${pageCss}</style>`,
    `<script type="module" src="/widget/authhero-widget.esm.js?v=${buildHash}"></script>`,
    opts.darkMode === "dark" || opts.darkMode === "light"
      ? `<script>${buildFixedModeScript(opts.darkMode)}</script>`
      : "",
    `<script>${buildDarkModeRuntimeScript(darkVarsJson)}</script>`,
    `<script>${LANGUAGE_MENU_SCRIPT}</script>`,
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------------------------------------------------------------------------
// WidgetPage component
// ---------------------------------------------------------------------------

export function WidgetPage({
  widgetHtml,
  screenId,
  branding,
  theme,
  themePageBackground,
  clientName,
  poweredByLogo,
  language,
  availableLanguages,
  termsAndConditionsUrl,
  privacyUrl,
  darkMode = "light",
  darkModeToggle = true,
  logoPosition,
  currentUrl,
  extraScript,
  customBodyHtml,
  customTopBarHtml,
  customBottomBarHtml,
  embed,
  embeddedBrowser,
}: WidgetPageProps) {
  const resolvedLogoPosition: LogoPosition =
    logoPosition ?? theme?.page_background?.logo_placement ?? "widget";
  // Primary color is consumed below by the dark-mode runtime as a fallback
  // for `theme.colors.primary_button` and by `buildPageCss`. The widget
  // container's CSS variables are computed by `buildWidgetContainerStyle`.
  const primaryColor = sanitizeCssColor(branding?.colors?.primary);

  const dark = resolveDarkPageInputs(theme, branding, themePageBackground);
  const hasBgImage = dark.hasBgImage;
  const faviconUrl = sanitizeUrl(branding?.favicon_url);
  const faviconUrlDark = sanitizeUrl(branding?.favicon_url_dark);
  const customFontUrl = resolveCustomFontUrl(theme, branding);
  const fontUrl = sanitizeUrl(customFontUrl);
  const widgetBackground =
    sanitizeCssColor(theme?.colors?.widget_background) || "#ffffff";
  // Emitted into the stylesheet by `buildPageCss` below, exactly as on the
  // full-document path — one mechanism, so the phone breakpoints override it
  // by plain cascade instead of having to outrank an inline declaration.
  const bodyLayout = buildBodyLayout({
    themePageBackground,
    brandingPageBackground: branding?.colors?.page_background,
    fontUrl,
  });

  const widgetContainerStyle = buildWidgetContainerStyle(branding, theme);

  // ---- HTML element data attrs ----
  // data-mode drives chip light/dark; data-bg drives chip surface on/off;
  // data-logo-position drives which logo renders.
  const htmlClass =
    darkMode === "dark"
      ? "ah-dark-mode"
      : darkMode === "light"
        ? "ah-light-mode"
        : undefined;
  const htmlDataMode =
    darkMode === "dark" ? "dark" : darkMode === "light" ? "light" : undefined;

  // ---- Dark-mode runtime vars (for client-side toggle) ----
  const darkVarsJson = buildDarkVarsJson(
    sanitizeCssColor(theme?.colors?.primary_button) || primaryColor,
    { linkColor: dark.linkColor, colorsDark: dark.colorsDark },
  );

  const pageCss = buildPageCss({
    primaryColor,
    themePrimary: sanitizeCssColor(theme?.colors?.primary_button),
    widgetBackground,
    hasBgImage,
    bodyLayout,
    colorsDark: dark.colorsDark,
    linkColor: dark.linkColor,
    darkBackground: dark.darkBackground,
    hasDarkLogo: dark.hasDarkLogo,
    barTone: dark.barTone,
    cardRadius: theme?.borders?.widget_corner_radius,
    logoHeight: theme?.widget?.logo_height,
  });

  // Default chrome, the same thing DEFAULT_UNIVERSAL_LOGIN_TEMPLATE renders:
  // a footer bar only. Embedded pages render no chrome: the embedding
  // modal owns the frame, and the links would navigate inside the iframe.
  // A custom template brings its own bars.
  const topBarHtml = !embed && customBodyHtml ? (customTopBarHtml ?? "") : "";
  const defaultFooter = () => {
    // i18n is resolved here, not in the chrome module: the shared renderers
    // take finished labels so they stay free of authhero's i18n stack.
    const labels = resolveChromeLabels(language);
    return renderFooterBar({
      darkMode,
      darkModeToggle,
      language,
      languages: buildLanguageOptions(availableLanguages, { currentUrl }),
      termsAndConditionsUrl,
      termsLabel: labels.termsLabel,
      privacyUrl,
      privacyLabel: labels.privacyLabel,
      legalLabel: labels.legalLabel,
      poweredBy: poweredByLogo,
      themeLabels: labels.theme,
      languageLabels: labels.languageMenu,
    });
  };
  const bottomBarHtml = embed
    ? ""
    : customBodyHtml
      ? (customBottomBarHtml ?? "")
      : defaultFooter();

  const bannerT = embed
    ? undefined
    : createTranslation("common", "common", language || "en").m;
  const embeddedWarning = embeddedBrowser ? bannerT : undefined;
  const showPrivateProbe = !!bannerT && !embeddedBrowser;

  // Without a doctype the page renders in quirks mode, where the flex
  // <body> is clamped to the viewport: a form taller than the screen
  // overflows it (top cut off, no margin) and the cover background is
  // sized to one screen only.
  return (
    <>
      {raw("<!DOCTYPE html>")}
      <html
        lang={language || "en"}
        class={htmlClass}
        data-mode={htmlDataMode}
        data-bg={hasBgImage ? "image" : "none"}
        data-logo-position={resolvedLogoPosition}
        data-embed={embed ? "true" : undefined}
      >
        <head>
          <meta charSet="UTF-8" />
          <meta
            name="viewport"
            content="width=device-width, initial-scale=1.0"
          />
          <title>Sign in - {clientName}</title>
          {faviconUrl && <link rel="icon" href={faviconUrl} />}
          {faviconUrl && faviconUrlDark && (
            <link
              rel="icon"
              href={faviconUrlDark}
              media="(prefers-color-scheme: dark)"
            />
          )}
          {raw(renderFontHead(customFontUrl))}
          <style
            dangerouslySetInnerHTML={{
              __html: embed
                ? pageCss + EMBED_PAGE_CSS
                : embeddedBrowser || showPrivateProbe
                  ? pageCss + EMBEDDED_BROWSER_CSS
                  : pageCss,
            }}
          />
          <script
            type="module"
            src={`/widget/authhero-widget.esm.js?v=${buildHash}`}
          />
        </head>
        <body class="ah-body">
          {hasBgImage && !embed && (
            <div class="ah-bg-tint" aria-hidden="true" />
          )}

          {embeddedWarning && (
            <div class="ah-embedded-warning" role="alert">
              <strong>{embeddedWarning.embeddedBrowserTitle()}</strong>
              <p>
                {embeddedWarning.embeddedBrowserText({
                  browserName: embeddedBrowser?.name || "the app",
                })}
              </p>
            </div>
          )}

          {showPrivateProbe && bannerT && (
            <>
              {/* Revealed by the shared client bundle (detectincognitojs), which
                removes `hidden` from #incognito-warning-container. */}
              <div
                id="incognito-warning-container"
                class="ah-embedded-warning ah-private-warning hidden"
                role="alert"
              >
                <strong>{bannerT.privateBrowsingTitle()}</strong>
                <p>{bannerT.privateBrowsingText()}</p>
              </div>
              <script type="module" src={`/widget/client.js?v=${buildHash}`} />
            </>
          )}

          {topBarHtml && raw(topBarHtml)}

          {customBodyHtml ? (
            /* Custom-template path: tenant-controlled body markup. The
             expanded fragment contains the widget mount and anything else
             the template placed in the column; its bars were hoisted out
             above and below. It goes into the same centred `.ah-page` column
             as the default path, so `page_layout` aligns it within a
             max-width container rather than against the viewport edge. */
            <div
              class="ah-page"
              dangerouslySetInnerHTML={{ __html: customBodyHtml }}
            />
          ) : (
            /* Widget container — the widget's own shadow DOM renders the logo
             in its header for the default "widget" position. It sits in the
             centred `.ah-page` column (v1 parity); `page_layout` aligns it
             inside that column. */
            <div class="ah-page">
              <div
                class="widget-container"
                data-authhero-widget-container
                data-screen={screenId}
                style={widgetContainerStyle}
                dangerouslySetInnerHTML={{ __html: widgetHtml }}
              />
            </div>
          )}

          {bottomBarHtml && raw(bottomBarHtml)}

          {extraScript && (
            <script dangerouslySetInnerHTML={{ __html: extraScript }} />
          )}

          {embed && (
            <script
              dangerouslySetInnerHTML={{ __html: buildEmbedPageScript(embed) }}
            />
          )}

          {/* Dark-mode runtime — applies dark CSS vars to the widget's
            shadow DOM since CSS variables don't pierce shadow boundaries
            via inheritance for dynamically-created custom properties. */}
          <script
            dangerouslySetInnerHTML={{
              __html: buildDarkModeRuntimeScript(darkVarsJson),
            }}
          />
          {[topBarHtml, bottomBarHtml, customBodyHtml ?? ""].some((html) =>
            html.includes("ah-lang-menu"),
          ) && (
            <script
              dangerouslySetInnerHTML={{ __html: LANGUAGE_MENU_SCRIPT }}
            />
          )}
        </body>
      </html>
    </>
  );
}

// ---------------------------------------------------------------------------
// Page-logo placement helper
// ---------------------------------------------------------------------------

/**
 * Reads `theme.page_background.logo_placement` and returns the resolved
 * page-level `logoPosition` plus a theme variant suitable for passing to
 * the widget SSR. When placement is "chip" or "none" we override
 * `theme.widget.logo_position = "none"` so the widget's internal header
 * logo is suppressed — otherwise we'd render a duplicate (chip + widget
 * header) or a logo when the caller asked for none.
 *
 * Callers should pass the returned `theme` to `JSON.stringify` for the
 * widget's `theme` attribute, and forward `logoPosition` to `WidgetPage`.
 */
export function derivePageLogoPlacement<
  T extends
    | {
        page_background?: { logo_placement?: LogoPosition };
        widget?: { logo_position?: string };
      }
    | null
    | undefined,
>(theme: T): { logoPosition: LogoPosition; theme: T } {
  const placement = theme?.page_background?.logo_placement ?? "widget";
  if (placement === "widget" || !theme) {
    return { logoPosition: placement, theme };
  }
  const adjusted = {
    ...theme,
    widget: { ...(theme.widget ?? {}), logo_position: "none" },
  } as T;
  return { logoPosition: placement, theme: adjusted };
}

// ---------------------------------------------------------------------------
// SSR rendering helper (unchanged)
// ---------------------------------------------------------------------------

export async function renderWidgetSSR(params: {
  screenId: string;
  screenJson: string;
  brandingJson?: string;
  themeJson?: string;
  state: string;
  authParamsJson: string;
  /**
   * BCP-47 locale (region included) for locale-dependent field layout, e.g.
   * the segment order of DATE fields. Rendered into the element so the
   * hydrated widget resolves the same layout the server did.
   */
  locale?: string;
  /**
   * Keep the widget a floating card on phones (<=480px) instead of the
   * default full-bleed layout, so a page background image stays visible
   * around it. Set when `theme.page_background.background_image_url` is
   * present — see the mobile block in the widget's own stylesheet.
   */
  floating?: boolean;
}): Promise<string> {
  const {
    screenId,
    screenJson,
    brandingJson,
    themeJson,
    state,
    authParamsJson,
    locale,
    floating,
  } = params;

  try {
    if (typeof (globalThis as any).window === "undefined") {
      (globalThis as any).window = globalThis;
    }
    const { renderToString } = await import("@authhero/widget/hydrate");
    // JSON is delivered as <script type="application/json"> children rather
    // than as HTML attributes. The HTML parser does NOT decode character
    // references inside <script> content, so the JSON round-trips verbatim
    // — including any HTML entities embedded by inner-context escapers
    // (e.g. escapeHtml on the userinfo dump in the try-connection-result
    // screen). The only sequence that could close the script early is a
    // literal "</script" — neutralize it by inserting a backslash.
    const jsonScript = (key: string, json: string): string =>
      `<script type="application/json" data-authhero="${key}">${json.replace(/<\/script/gi, "<\\/script")}</script>`;
    const result = await renderToString(
      `<authhero-widget
        id="widget"
        data-screen="${escapeHtml(screenId)}"
        state="${escapeHtml(state)}"
        auto-submit="true"
        auto-navigate="true"
        ${locale ? `locale="${escapeHtml(locale)}"` : ""}
        ${floating ? "floating" : ""}
      >${jsonScript("screen", screenJson)}${brandingJson ? jsonScript("branding", brandingJson) : ""}${themeJson ? jsonScript("theme", themeJson) : ""}${jsonScript("auth-params", authParamsJson)}</authhero-widget>`,
      {
        fullDocument: false,
        serializeShadowRoot: "declarative-shadow-dom",
      },
    );
    return result.html || "";
  } catch (error) {
    console.error("SSR failed:", error);
    return "";
  }
}

// ---------------------------------------------------------------------------
// Full-page response helper
// ---------------------------------------------------------------------------

export function extractBrandingProps(
  branding: Branding | null | undefined,
): WidgetPageProps["branding"] {
  if (!branding) return undefined;
  return {
    colors: branding.colors,
    logo_url: branding.logo_url,
    favicon_url: branding.favicon_url,
    favicon_url_dark: branding.favicon_url_dark,
    font: branding.font,
  };
}

export async function renderWidgetPageResponse(
  ctx: any,
  opts: {
    screenId: string;
    screenJson: string;
    brandingJson?: string;
    themeJson?: string;
    state: string;
    authParamsJson: string;
    branding: Branding | null | undefined;
    theme: Theme | null | undefined;
    clientName: string;
    poweredByLogo?: WidgetPageProps["poweredByLogo"];
    language?: string;
    /**
     * BCP-47 locale for field layout. Unlike `language` (the translation key,
     * region stripped) this keeps the region: en-GB renders DD/MM/YYYY where
     * en-US renders MM/DD/YYYY. Defaults to the request's locale.
     */
    locale?: string;
    availableLanguages?: string[];
    termsAndConditionsUrl?: string;
    privacyUrl?: string;
    darkMode?: DarkModePreference;
    logoPosition?: LogoPosition;
    extraScript?: string;
    /**
     * Optional tenant-uploaded body template. When provided, the body is
     * built via `applyUniversalLoginTemplate(customTemplateBody, ...)`
     * instead of the default chip layout. The shell (html/head, runtime,
     * bg tint) is unchanged.
     */
    customTemplateBody?: string;
    /**
     * HTTP status for the response. Defaults to 200; pass 400 when
     * re-rendering a screen after a failed submission.
     */
    status?: ContentfulStatusCode;
  },
): Promise<Response> {
  // When placement suppresses the widget's own logo, the SSR'd widget needs
  // a theme with `widget.logo_position = "none"` — re-stringify if the
  // caller didn't already do this transform.
  const { logoPosition: derivedPosition, theme: themeForWidget } =
    derivePageLogoPlacement(opts.theme);
  const themeJsonForSsr =
    themeForWidget !== opts.theme
      ? JSON.stringify(themeForWidget)
      : opts.themeJson;
  // Embedded (iframe) sessions are resolved by initJSXRoute; a tenant's
  // page template is skipped for them since it lays out a whole page.
  const embed: EmbedLoginContext | undefined = ctx.var?.embedLogin;
  const customTemplateBody = embed ? undefined : opts.customTemplateBody;
  // Per-client links win; the tenant's branding defaults fill the gaps.
  const legal = withTenantLegalDefaults(
    {
      termsAndConditionsUrl: opts.termsAndConditionsUrl,
      privacyUrl: opts.privacyUrl,
    },
    opts.branding,
  );
  const darkModeToggle = isDarkModeToggleEnabled(opts.branding);
  const poweredByLogo = resolvePoweredByLogo(opts.poweredByLogo, opts.branding);
  // Path and query of this request: the language picker links back to it
  // with `ui_locales` swapped, keeping `state` and everything else.
  // withUiLocales keeps only the path and query of it.
  const currentUrl: string | undefined =
    typeof ctx?.req?.url === "string" ? ctx.req.url : undefined;
  // Theme wins over branding for the logo, and the dark variant rides along —
  // the same resolution the default layout uses, so the custom-template
  // `authhero:logo` slot shows the same images.
  const darkInputs = resolveDarkPageInputs(opts.theme, opts.branding);
  const widgetHtml = await renderWidgetSSR({
    screenId: opts.screenId,
    screenJson: opts.screenJson,
    brandingJson: opts.brandingJson,
    themeJson: themeJsonForSsr,
    state: opts.state,
    authParamsJson: opts.authParamsJson,
    // Callers that already resolved a locale pass it; everyone else gets one
    // derived from the request, so no page renders without it.
    locale: opts.locale ?? resolveLocaleFromContext(ctx),
    // A page background image stays visible around the card on phones, so
    // the widget must not go full-bleed there — see buildPageCss's mobile
    // block and the widget stylesheet's `[floating]` variant. An embedded
    // page is a card inside the application's modal at any width, so it
    // always floats.
    floating: !!embed || darkInputs.hasBgImage,
  });

  // Shared slot inputs for both the body-fragment and full-document paths.
  const slotOptions = customTemplateBody
    ? {
        widgetHtml,
        screenId: opts.screenId,
        logoUrl: darkInputs.logoUrl,
        logoUrlDark: darkInputs.logoUrlDark,
        clientName: opts.clientName,
        darkMode: opts.darkMode ?? ("light" as DarkModePreference),
        darkModeToggle,
        language: opts.language,
        availableLanguages: opts.availableLanguages,
        poweredBy: poweredByLogo,
        termsAndConditionsUrl: legal.termsAndConditionsUrl,
        privacyUrl: legal.privacyUrl,
        currentUrl,
        // Expose the full branding/theme objects as Liquid variables so
        // templates can reference e.g. `{{ branding.logo_url }}`.
        branding: opts.branding,
        theme: opts.theme,
        // Forward the same per-tenant CSS variables and responsive width
        // clamp the default layout applies, so custom templates don't lose
        // primary-color theming or the responsive widget width.
        widgetContainerStyle: buildWidgetContainerStyle(
          extractBrandingProps(opts.branding),
          opts.theme,
        ),
      }
    : undefined;

  // Full-document (Auth0-style) template: the tenant owns <html>/<head>/<body>.
  // Render it as the whole page, with `{%- auth0:head -%}` injecting the head
  // essentials. Body-fragment templates fall through to the fixed page shell.
  if (
    customTemplateBody &&
    slotOptions &&
    templateIsFullDocument(customTemplateBody)
  ) {
    const rendered = await applyUniversalLoginTemplate(customTemplateBody, {
      ...slotOptions,
      headHtml: buildHeadEssentials({
        clientName: opts.clientName,
        branding: extractBrandingProps(opts.branding),
        theme: opts.theme,
        darkMode: opts.darkMode,
      }),
    });
    const doc = /^\s*<!doctype/i.test(rendered)
      ? rendered
      : `<!DOCTYPE html>${rendered}`;
    return ctx.html(doc, opts.status);
  }

  let customBodyHtml: string | undefined;
  let customTopBarHtml: string | undefined;
  let customBottomBarHtml: string | undefined;
  if (customTemplateBody && slotOptions) {
    const parts = await renderUniversalLoginTemplate(
      customTemplateBody,
      slotOptions,
    );
    customBodyHtml = parts.body;
    customTopBarHtml = parts.topBar;
    customBottomBarHtml = parts.bottomBar;
  }

  return ctx.html(
    <WidgetPage
      widgetHtml={widgetHtml}
      screenId={opts.screenId}
      branding={extractBrandingProps(opts.branding)}
      theme={opts.theme}
      themePageBackground={opts.theme?.page_background}
      clientName={opts.clientName}
      poweredByLogo={poweredByLogo}
      language={opts.language}
      availableLanguages={opts.availableLanguages}
      termsAndConditionsUrl={legal.termsAndConditionsUrl}
      privacyUrl={legal.privacyUrl}
      darkMode={opts.darkMode}
      darkModeToggle={darkModeToggle}
      logoPosition={opts.logoPosition ?? derivedPosition}
      currentUrl={currentUrl}
      extraScript={opts.extraScript}
      customBodyHtml={customBodyHtml}
      customTopBarHtml={customTopBarHtml}
      customBottomBarHtml={customBottomBarHtml}
      embed={embed}
      embeddedBrowser={detectEmbeddedBrowser(ctx.req?.header?.("user-agent"))}
    />,
    opts.status,
  );
}
