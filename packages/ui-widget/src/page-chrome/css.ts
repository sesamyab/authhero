/**
 * Page CSS and body layout for the login page.
 *
 * The single source of truth for the chrome around the widget card: the
 * page column, the header and footer bars, the language picker and theme
 * switch, the legacy corner chips, background tint, view transitions and the
 * responsive rules. Both the authhero login page and the widget demo server
 * render from this, so a change can't show up in one and not the other.
 */
import { buildDarkVars, darkModeCssVarRules, isLightColor } from "./colors";
import type { BarTone } from "./types";
import type { ColorsDark } from "./colors";
import { buildThemePageBackground } from "./html";
import type { BrandingPageBackground, ThemePageBackground } from "./html";
import { CUSTOM_FONT_STACK } from "./font";

/** Layout values for the page `<body>` — emitted into the stylesheet by
 *  `buildPageCss` on both render paths. */
export type BodyLayout = {
  background: string;
  fontFamily: string;
  justifyContent: string;
  padding: string;
};

/**
 * Resolve the page-body layout (centering, background, font) from the theme
 * and branding, so an Auth0-style template centers on the page background just
 * like the default chrome does.
 *
 * `justifyContent` positions the card inside the centred `.ah-page` column
 * (and, for full-document templates without that column, directly in
 * `<body>`). On a wide screen "left" means the left edge of a 1295px column,
 * like v1 (`/u`). As the window narrows the card slides with the column to a
 * minimum margin and then shrinks; there is no breakpoint where it jumps.
 */
export function buildBodyLayout(opts: {
  themePageBackground?: ThemePageBackground;
  brandingPageBackground?: BrandingPageBackground;
  fontUrl?: string | null;
}): BodyLayout {
  const pageLayout = opts.themePageBackground?.page_layout || "center";
  const justifyContent =
    pageLayout === "left"
      ? "flex-start"
      : pageLayout === "right"
        ? "flex-end"
        : "center";
  const padding = "20px";
  return {
    background: buildThemePageBackground(
      opts.themePageBackground,
      opts.brandingPageBackground,
    ),
    fontFamily: opts.fontUrl
      ? CUSTOM_FONT_STACK
      : "system-ui, -apple-system, sans-serif",
    justifyContent,
    padding,
  };
}

/**
 * Which powered-by image a bar on a solid page background shows: the one
 * drawn for the bar's tone, the same tone its text uses. Unset (`initial`),
 * the image follows the color scheme.
 */
const TRUST_ON_DARK = `--ah-trust-light: none; --ah-trust-dark: block;`;
const TRUST_ON_LIGHT = `--ah-trust-light: block; --ah-trust-dark: none;`;
const TRUST_BY_SCHEME = `--ah-trust-light: initial; --ah-trust-dark: initial;`;

/** Bar colour tokens for one text tone on a solid page background. */
function barToneVars(tone: BarTone): string {
  return tone === "light"
    ? `--ah-bar-line: rgba(255,255,255,0.14);
      --ah-bar-fg: rgba(255,255,255,0.72);
      --ah-bar-fg-strong: #ffffff;
      --ah-bar-ctl: rgba(255,255,255,0.08);
      --ah-bar-ctl-hover: rgba(255,255,255,0.16);
      ${TRUST_ON_DARK}`
    : `--ah-bar-line: rgba(20,22,27,0.10);
      --ah-bar-fg: rgba(20,22,27,0.64);
      --ah-bar-fg-strong: #14161b;
      --ah-bar-ctl: rgba(20,22,27,0.06);
      --ah-bar-ctl-hover: rgba(20,22,27,0.12);
      ${TRUST_ON_LIGHT}`;
}

/** Bar tokens taken from the card colour: for pages painted in it (flat,
 *  the full-bleed phone layout). */
const CARD_BAR_VARS = `--ah-bar-bg: transparent;
      --ah-bar-line: color-mix(in srgb, var(--ah-card-fg) 12%, transparent);
      --ah-bar-fg: color-mix(in srgb, var(--ah-card-fg) 64%, transparent);
      --ah-bar-fg-strong: var(--ah-card-fg);
      --ah-bar-ctl: color-mix(in srgb, var(--ah-card-fg) 7%, transparent);
      --ah-bar-ctl-hover: color-mix(in srgb, var(--ah-card-fg) 13%, transparent);
      ${TRUST_BY_SCHEME}`;

/** `name: Npx;` for a finite number >= 0, capped at `max`; "" otherwise. */
function pxVar(name: string, value: unknown, max = Infinity): string {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? `${name}: ${Math.min(value, max)}px;`
    : "";
}

export function buildPageCss(opts: {
  primaryColor?: string;
  themePrimary?: string;
  widgetBackground: string;
  /**
   * Whether `theme.page_background.background_image_url` is set. Drives the
   * phone layout: with an image the card floats on the background, without
   * one it goes full-bleed. See the MOBILE block below.
   */
  hasBgImage?: boolean;
  /**
   * Page-body layout (centering, background, font). Both render paths pass it:
   * expressing the layout one way, in this stylesheet, is what lets the phone
   * breakpoints below override it by plain cascade. Omit it only when the
   * caller styles `<body>` itself.
   */
  bodyLayout?: BodyLayout;
  /** Explicit dark overrides (`theme.colors_dark`). */
  colorsDark?: ColorsDark;
  /** Light brand link colour, kept (contrast-adjusted) in the derived dark palette. */
  linkColor?: string;
  /**
   * CSS `background` value for the page in the dark scheme: the tenant's dark
   * background colour or image, or a default dark colour the caller picks for
   * a plain light page. Absent: the page background is the same in both
   * schemes.
   */
  darkBackground?: string;
  /** A dark logo variant exists: swap the widget and chip logo in dark. */
  hasDarkLogo?: boolean;
  /**
   * Text tone of the bars on a solid page background, per scheme, computed
   * from `page_background` (see `barToneFor`). Defaults to dark text in light
   * and light text in dark.
   */
  barTone?: { light: BarTone; dark: BarTone };
  /**
   * `theme.borders.widget_corner_radius` in px. The row under the card and
   * the language menu follow it, so square cards get square chrome.
   */
  cardRadius?: number;
  /** `theme.widget.logo_height` in px; a logo in a bar uses it, up to 30px. */
  logoHeight?: number;
}): string {
  const {
    primaryColor,
    themePrimary,
    widgetBackground,
    bodyLayout,
    hasBgImage,
    colorsDark,
    linkColor,
    darkBackground,
    hasDarkLogo,
  } = opts;
  const cardRadius = pxVar("--ah-card-radius", opts.cardRadius);
  const barLogoHeight = pxVar("--ah-bar-logo-h", opts.logoHeight, 30);
  const barTone = opts.barTone ?? { light: "dark", dark: "light" };
  const darkVarOpts = { colorsDark, linkColor };
  const darkCardBackground =
    buildDarkVars(themePrimary || primaryColor, darkVarOpts)["--ah-color-bg"] ||
    "#1f2937";
  const cardFg = (bg: string) => (isLightColor(bg) ? "#14161b" : "#eceef3");
  // The dark scheme applies under an explicit toggle (`html.ah-dark-mode`) or,
  // unless the user chose light, under the OS preference. Everything dark that
  // is not a CSS variable (page background, logo swap, social icons) is
  // emitted once per selector set from this helper so both stay in step.
  const darkScheme = (rules: (scope: string) => string): string =>
    `${rules("html.ah-dark-mode")}
    @media (prefers-color-scheme: dark) { ${rules("html:not(.ah-light-mode)")} }`;
  const darkPageRules = `
    /* ============= COLOR SCHEME =============
       Form controls, scrollbars and autofill follow the page scheme. */
    html { color-scheme: light dark; }
    html.ah-dark-mode { color-scheme: dark; }
    html.ah-light-mode { color-scheme: light; }
    ${darkBackground ? darkScheme((h) => `${h} body { background: ${darkBackground}; }`) : ""}
    ${
      hasDarkLogo
        ? `.ah-chip-logo .ah-logo-img--dark, .ah-bar-logo .ah-logo-img--dark { display: none; }
    ${darkScheme(
      (
        h,
      ) => `${h} .ah-chip-logo .ah-logo-img--light, ${h} .ah-bar-logo .ah-logo-img--light { display: none; }
    ${h} .ah-chip-logo .ah-logo-img--dark, ${h} .ah-bar-logo .ah-logo-img--dark { display: block; }
    ${h} authhero-widget { --ah-logo-light-display: none; --ah-logo-dark-display: block; }`,
    )}`
        : ""
    }
    /* Powered-by logo: light/dark pair is only emitted when a dark variant
       is configured, so these rules are inert otherwise. */
    /* Two classes, so it beats container rules like \`.ah-powered img\`. */
    /* On a solid page background a bar sets --ah-trust-* from its tone
       (barToneVars), so a dark page in light mode shows the dark image. */
    .ah-trust-img.ah-trust-img--light { display: var(--ah-trust-light, block); }
    .ah-trust-img.ah-trust-img--dark { display: var(--ah-trust-dark, none); }
    ${darkScheme(
      (
        h,
      ) => `${h} .ah-trust-img.ah-trust-img--light { display: var(--ah-trust-light, none); }
    ${h} .ah-trust-img.ah-trust-img--dark { display: var(--ah-trust-dark, block); }`,
    )}
    /* Card colour in the dark scheme, for pages painted in it. */
    ${darkScheme(
      (
        h,
      ) => `${h} { --ah-card-bg: ${darkCardBackground}; --ah-card-fg: ${cardFg(darkCardBackground)}; }
    ${h}[data-bg="none"] { ${barToneVars(barTone.dark)} }`,
    )}
    /* Provider icons are images, so they cannot use currentColor. The ones
       drawn in black (Apple, GitHub) vanish on the dark card; invert them,
       unless the tenant set a light card for dark, where black reads fine. */
    ${
      isLightColor(colorsDark?.widget_background)
        ? ""
        : darkScheme(
            (h) => `${h} authhero-widget::part(social-icon-apple),
    ${h} authhero-widget::part(social-icon-github) { filter: invert(1); }`,
          )
    }`;
  const bodyRule = bodyLayout
    ? `
    body {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: ${bodyLayout.justifyContent};
      background: ${bodyLayout.background};
      font-family: ${bodyLayout.fontFamily};
      padding: ${bodyLayout.padding};
    }
    .ah-page { align-items: ${bodyLayout.justifyContent}; }`
    : "";
  return `
    * { box-sizing: border-box; margin: 0; padding: 0; }

    /* ============= PAGE LAYOUT =============
       The default page and body-fragment templates render
         <body class="ah-body"> [header bar] .ah-page [footer bar] </body>
       as a column filling the viewport. The bars are in normal flow, never
       fixed, so they can't cover the card.

       .ah-page is a centred column, max 1295px wide plus a margin on either
       side (v1 parity). \`page_layout\` aligns the card inside it, so "left"
       on a 2560px screen is the column's left edge. The margin is
       padding-inline, so while the window narrows the card slides with the
       column to the minimum margin, then the card itself shrinks
       (clamp(320px, 100%, 400px)). No breakpoint moves it. */
    :root {
      --ah-page-max-width: 1295px;
      --ah-page-margin: clamp(16px, 4vw, 40px);
      --ah-page-pad-y: 32px;
      --ah-card-width: clamp(320px, 100%, 400px);
      --ah-card-bg: ${widgetBackground};
      --ah-card-fg: ${cardFg(widgetBackground)};
      ${cardRadius}
      ${barLogoHeight}
    }
    .ah-page {
      position: relative;
      z-index: 1;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      gap: 12px;
      width: 100%;
      max-width: calc(var(--ah-page-max-width) + 2 * var(--ah-page-margin));
      margin: 0 auto;
    }
    ${bodyRule}
    body.ah-body {
      min-height: 100vh;
      min-height: 100dvh;
      flex-direction: column;
      align-items: stretch;
      justify-content: flex-start;
      padding: 0;
    }
    .ah-body > .ah-page {
      flex: 1 0 auto;
      padding: var(--ah-page-pad-y) var(--ah-page-margin);
    }
    /* A full-document template that places bars in its own <body>: same
       column, with the content between the bars centred vertically. */
    body:not(.ah-body):has(> .ah-bar) {
      flex-direction: column;
      justify-content: flex-start;
      padding: 0;
    }
    body:not(.ah-body):has(> .ah-bar)::before,
    body:not(.ah-body):has(> .ah-bar)::after { content: ""; flex: 1 0 24px; }
    body:not(.ah-body):has(> .ah-bar)::after { order: 1; }
    body:not(.ah-body) > .ah-bar { align-self: stretch; }
    body:not(.ah-body) > .ah-bar--top { order: -1; }
    body:not(.ah-body) > .ah-bar--bottom:not(.ah-bar--under) { order: 2; }
    /* Short windows: tighter vertical spacing so a laptop doesn't scroll. */
    @media (max-height: 800px) {
      :root { --ah-page-pad-y: 16px; }
    }

    /* ============= STEP TRANSITIONS =============
       Cross-document view transitions morph the widget's box between
       login steps (e.g. when the next step is taller) and cross-fade the
       form content, à la Stripe's dashboard login. This is opt-in per
       same-origin navigation and a no-op (instant nav) on browsers that
       don't support it yet. The widget is lifted into its own named group
       so only it animates its size; the rest of the page (background +
       bars) cross-fades via the default \`root\` group, which is invisible
       since those are unchanged between steps. */
    @view-transition { navigation: auto; }

    /* Resize-forward (Stripe-style): the widget box morphs its height from
       the old step to the new one — that resize is the main motion. Content
       keeps its natural height (height: auto) so the snapshot isn't stretched
       to the morphing box, and does a quick, clean cross-fade underneath. */
    ::view-transition-group(ah-widget) {
      animation-duration: 420ms;
      animation-timing-function: cubic-bezier(0.4, 0, 0.2, 1);
    }
    ::view-transition-old(ah-widget),
    ::view-transition-new(ah-widget) {
      height: auto;
    }
    ::view-transition-old(ah-widget) {
      animation: 140ms ease both ah-widget-out;
    }
    ::view-transition-new(ah-widget) {
      animation: 240ms ease 110ms both ah-widget-in;
    }
    @keyframes ah-widget-out { to { opacity: 0; } }
    @keyframes ah-widget-in { from { opacity: 0; } }

    @media (prefers-reduced-motion: reduce) {
      ::view-transition-group(*),
      ::view-transition-old(*),
      ::view-transition-new(*) { animation: none !important; }
    }

    /* ============= CHROME TOKENS =============
       Surface tokens flip based on:
         - data-mode (light/dark) — controls fg/bg pair
         - data-bg (image/none)   — toggles whether chrome has a surface
       On a solid background the bar text colour comes from the page
       background itself (barTone), not from light/dark mode. */
    :root {
      /* Pill surface values live in their own *-pill vars so they survive the
         data-bg="none" reset below; the base tokens reference them, and the
         .ah-chip--pill modifier re-points the base tokens back at them to
         force a pill even on a solid background. */
      --ah-chip-bg-pill:       rgba(15,17,21,0.55);
      --ah-chip-bg-hover-pill: rgba(15,17,21,0.75);
      --ah-chip-border-pill:   rgba(255,255,255,0.12);
      --ah-chip-logo-bg-pill:  rgba(15,17,21,0.4);
      --ah-chip-bg:        var(--ah-chip-bg-pill);
      --ah-chip-bg-hover:  var(--ah-chip-bg-hover-pill);
      --ah-chip-border:    var(--ah-chip-border-pill);
      --ah-chip-fg:        rgba(255,255,255,0.85);
      --ah-chip-fg-dim:    rgba(255,255,255,0.6);
      --ah-chip-fg-mid:    rgba(255,255,255,0.7);
      --ah-chip-fg-strong: rgba(255,255,255,0.95);
      --ah-chip-active-bg: rgba(255,255,255,0.14);
      --ah-chip-logo-bg:   var(--ah-chip-logo-bg-pill);
      --ah-legal-fg:       rgba(255,255,255,0.55);
      --ah-legal-fg-hover: rgba(255,255,255,0.95);
      --ah-legal-sep:      rgba(255,255,255,0.25);
      /* Bars over a background image: a frosted surface. */
      --ah-bar-bg-frost:   rgba(16,18,24,0.66);
      --ah-bar-bg:         var(--ah-bar-bg-frost);
      --ah-bar-line:       rgba(255,255,255,0.10);
      --ah-bar-fg:         rgba(255,255,255,0.72);
      --ah-bar-fg-strong:  #ffffff;
      --ah-bar-ctl:        rgba(255,255,255,0.08);
      --ah-bar-ctl-hover:  rgba(255,255,255,0.16);
      --ah-bg-tint: radial-gradient(
        ellipse at center,
        rgba(15,23,48,0.30) 0%,
        rgba(15,23,48,0.55) 70%,
        rgba(10,15,30,0.78) 100%);
    }

    /* Light page mode — flip to dark text on translucent white surfaces.
       The :root block above seeds dark tokens; data-mode="light" overrides
       them when the toggle is explicit, and the prefers-color-scheme block
       below mirrors them when the user is in auto mode (no data-mode set). */
    html[data-mode="light"] {
      --ah-chip-bg-pill:       rgba(255,255,255,0.7);
      --ah-chip-bg-hover-pill: rgba(255,255,255,0.92);
      --ah-chip-border-pill:   rgba(15,17,21,0.08);
      --ah-chip-logo-bg-pill:  rgba(255,255,255,0.75);
      --ah-chip-fg:        #0f1115;
      --ah-chip-fg-dim:    rgba(15,17,21,0.55);
      --ah-chip-fg-mid:    rgba(15,17,21,0.65);
      --ah-chip-fg-strong: rgba(15,17,21,0.95);
      --ah-chip-active-bg: rgba(15,17,21,0.08);
      --ah-legal-fg:       rgba(15,17,21,0.5);
      --ah-legal-fg-hover: rgba(15,17,21,0.9);
      --ah-legal-sep:      rgba(15,17,21,0.2);
      --ah-bar-bg-frost:   rgba(255,255,255,0.72);
      --ah-bar-line:       rgba(20,22,27,0.08);
      --ah-bar-fg:         rgba(20,22,27,0.68);
      --ah-bar-fg-strong:  #14161b;
      --ah-bar-ctl:        rgba(20,22,27,0.06);
      --ah-bar-ctl-hover:  rgba(20,22,27,0.12);
      --ah-bg-tint: transparent;
    }

    @media (prefers-color-scheme: light) {
      html:not([data-mode]) {
        --ah-chip-bg-pill:       rgba(255,255,255,0.7);
        --ah-chip-bg-hover-pill: rgba(255,255,255,0.92);
        --ah-chip-border-pill:   rgba(15,17,21,0.08);
        --ah-chip-logo-bg-pill:  rgba(255,255,255,0.75);
        --ah-chip-fg:        #0f1115;
        --ah-chip-fg-dim:    rgba(15,17,21,0.55);
        --ah-chip-fg-mid:    rgba(15,17,21,0.65);
        --ah-chip-fg-strong: rgba(15,17,21,0.95);
        --ah-chip-active-bg: rgba(15,17,21,0.08);
        --ah-legal-fg:       rgba(15,17,21,0.5);
        --ah-legal-fg-hover: rgba(15,17,21,0.9);
        --ah-legal-sep:      rgba(15,17,21,0.2);
        --ah-bar-bg-frost:   rgba(255,255,255,0.72);
        --ah-bar-line:       rgba(20,22,27,0.08);
        --ah-bar-fg:         rgba(20,22,27,0.68);
        --ah-bar-fg-strong:  #14161b;
        --ah-bar-ctl:        rgba(20,22,27,0.06);
        --ah-bar-ctl-hover:  rgba(20,22,27,0.12);
        --ah-bg-tint: transparent;
      }
    }

    /* No background image — chips become text-only and bars transparent
       with a hairline, in a text colour that suits the page background. */
    html[data-bg="none"] {
      --ah-chip-bg:        transparent;
      --ah-chip-bg-hover:  transparent;
      --ah-chip-border:    transparent;
      --ah-chip-logo-bg:   transparent;
      --ah-bar-bg:         transparent;
      --ah-bg-tint:        transparent;
      ${barToneVars(barTone.light)}
    }

    /* ============= BACKGROUND TINT =============
       Only renders when bg image is present. The token is transparent
       in data-bg=none mode so the element stays in the DOM but invisible. */
    .ah-bg-tint {
      position: fixed; inset: 0; z-index: 0; pointer-events: none;
      background: var(--ah-bg-tint);
      transition: background 300ms ease;
    }
    .widget-container {
      position: relative;
      z-index: 1;
      /* Static for every tenant and every request, so it belongs here rather
         than in the container's inline style — that inline style carries only
         the per-tenant CSS variables, which leaves the media queries below
         free to override the width by plain cascade. */
      width: var(--ah-card-width);
      /* Names this box as its own view-transition group so its size morphs
         smoothly across step navigations (see STEP TRANSITIONS above). */
      view-transition-name: ah-widget;
    }

    /* ============= CARD VARIANTS =============
       Set by attributes on {% auth0:widget %}.

       surface="none": no card. The form sits straight on a page painted in
       the card colour. */
    .widget-container[data-surface="none"] authhero-widget::part(container) {
      background: transparent;
      box-shadow: none;
      border-color: transparent;
    }
    html:has(.widget-container[data-surface="none"]) body { background: var(--ah-card-bg); }
    html:has(.widget-container[data-surface="none"]) .ah-bg-tint { display: none; }
    html:has(.widget-container[data-surface="none"]) { ${CARD_BAR_VARS} }

    /* powered-by="inside": the trust mark in a tinted strip at the bottom of
       the card. The outer container takes over the card's radius and shadow
       so the widget and the strip read as one card. */
    .widget-container[data-powered-by="inside"] {
      background: var(--ah-card-bg);
      border-radius: var(--ah-card-radius, 5px);
      box-shadow: var(--ah-card-shadow, 0 4px 22px 0 rgba(0, 0, 0, 0.11));
      overflow: hidden;
    }
    .widget-container[data-powered-by="inside"] authhero-widget::part(container) {
      border-radius: 0;
      box-shadow: none;
    }
    .widget-container[data-surface="none"][data-powered-by="inside"] { background: transparent; box-shadow: none; }
    .ah-card-foot {
      /* On the card, not the page: the image follows the color scheme. */
      ${TRUST_BY_SCHEME}
      display: flex;
      justify-content: center;
      padding: 12px 16px;
      background: color-mix(in srgb, var(--ah-card-fg) 4%, var(--ah-card-bg));
      border-top: 1px solid color-mix(in srgb, var(--ah-card-fg) 8%, transparent);
      color: color-mix(in srgb, var(--ah-card-fg) 60%, transparent);
    }
    .ah-card-foot img { display: block; max-height: 16px; width: auto; }

    /* ============= IN-FLOW WIDGET STACK =============
       Legacy wrapper (used by the previous default template) that places
       in-flow content directly above/below the widget card, sharing its
       width. Empty regions collapse so they add no spacing. */
    .ah-widget-stack {
      position: relative;
      z-index: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 16px;
      width: var(--ah-card-width);
    }
    .ah-widget-stack .widget-container { width: 100%; }
    .ah-above-widget, .ah-below-widget {
      width: 100%;
      text-align: center;
      color: var(--ah-chip-fg);
      font-size: 13px;
      line-height: 1.5;
    }
    .ah-above-widget:empty, .ah-below-widget:empty { display: none; }
    .ah-above-widget a, .ah-below-widget a { color: var(--ah-color-link, #2563eb); }

    /* Legal links as a sentence under the card ({% authhero:legal variant="sentence" %}). */
    .ah-legal--sentence {
      position: relative;
      z-index: 1;
      width: var(--ah-card-width);
      text-align: center;
      font-size: 13px;
      line-height: 1.6;
      color: var(--ah-bar-fg);
      text-wrap: balance;
    }
    .ah-legal--sentence a { color: inherit; text-decoration: underline; text-underline-offset: 3px; }
    .ah-legal--sentence a:hover { color: var(--ah-bar-fg-strong); }
    html[data-bg="image"]:not(:has(.widget-container[data-surface="none"])) .ah-legal--sentence {
      color: #fff;
      text-shadow: 0 1px 2px rgba(0,0,0,0.45);
    }

    /* The "widget" logo position is rendered by the widget's own shadow DOM
       (see authhero-widget.tsx). The page only renders a logo chip when the
       template asks for one. */
    html[data-logo-position="widget"] .ah-chip-logo,
    html[data-logo-position="none"] .ah-chip-logo { display: none; }

    /* ============= BARS =============
       Header and footer. Full width, content aligned to the widget column:
       .ah-bar__inner has the same max-width and margin as .ah-page. Three
       zones; each element has a default zone so template order doesn't
       matter. */
    .ah-bar {
      position: relative;
      z-index: 2;
      color: var(--ah-bar-fg);
      font-size: 13px;
      line-height: 1.4;
      transition: background 200ms ease, color 200ms ease, border-color 200ms ease;
    }
    .ah-bar--bar {
      background: var(--ah-bar-bg);
    }
    .ah-bar--bottom.ah-bar--bar { border-top: 1px solid var(--ah-bar-line); }
    .ah-bar--top.ah-bar--bar { border-bottom: 1px solid var(--ah-bar-line); }
    html[data-bg="image"] .ah-bar--bar,
    html[data-bg="image"] .ah-bar--plain,
    html[data-bg="image"] .ah-bar--under {
      -webkit-backdrop-filter: blur(14px) saturate(1.4);
      backdrop-filter: blur(14px) saturate(1.4);
    }
    .ah-bar--band { background: color-mix(in srgb, var(--ah-bar-fg-strong) 5%, transparent); }
    html[data-bg="image"] .ah-bar--band { background: var(--ah-bar-bg); }
    .ah-bar--plain { font-size: 12px; }
    html[data-bg="image"] .ah-bar--plain { background: var(--ah-bar-bg); }
    .ah-bar__inner {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
      grid-template-areas: "start center end";
      align-items: center;
      gap: 10px 24px;
      width: 100%;
      max-width: calc(var(--ah-page-max-width) + 2 * var(--ah-page-margin));
      margin: 0 auto;
      padding: 14px var(--ah-page-margin);
    }
    .ah-bar--top .ah-bar__inner { min-height: 58px; padding-block: 12px; }
    .ah-bar__zone { display: flex; align-items: center; gap: 8px 16px; min-width: 0; }
    .ah-bar__zone--start { grid-area: start; justify-self: start; }
    .ah-bar__zone--center { grid-area: center; justify-content: center; }
    .ah-bar__zone--end { grid-area: end; justify-self: end; justify-content: flex-end; }
    .ah-bar__zone:empty { display: none; }
    @media (max-height: 800px) {
      .ah-bar__inner { padding-block: 10px; }
      .ah-bar--top .ah-bar__inner { min-height: 0; }
    }
    /* Band and plain footers: everything centred on one wrapping row. A
       plain header keeps its zones, so the logo stays on the left. */
    .ah-bar--band .ah-bar__inner,
    .ah-bar--bottom.ah-bar--plain .ah-bar__inner {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 10px 32px;
    }
    .ah-bar--band .ah-bar__zone--center,
    .ah-bar--bottom.ah-bar--plain .ah-bar__zone--center { order: 1; }
    .ah-bar--band .ah-bar__zone--end,
    .ah-bar--bottom.ah-bar--plain .ah-bar__zone--end { order: 2; }
    /* Under: as wide as the card, directly under it. Controls first, links
       after them, powered by on its own row. */
    .ah-bar--under {
      width: var(--ah-card-width);
      border-radius: var(--ah-card-radius, 12px);
    }
    html[data-bg="image"] .ah-bar--under { background: var(--ah-bar-bg); border: 1px solid var(--ah-bar-line); }
    .ah-bar--under .ah-bar__inner {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 8px 16px;
      max-width: none;
      padding: 6px 2px;
    }
    html[data-bg="image"] .ah-bar--under .ah-bar__inner { padding: 8px 12px; }
    .ah-bar--under .ah-bar__zone--end { order: -1; }
    .ah-bar--under .ah-bar__zone--center { order: 1; flex-basis: 100%; }

    /* A logo in a bar replaces the widget's own logo, so it never shows
       twice. */
    body:has(.ah-bar .ah-bar-logo) authhero-widget::part(logo-wrapper) { display: none; }
    .ah-bar a { color: inherit; text-decoration: none; }
    .ah-bar a:hover { color: var(--ah-bar-fg-strong); text-decoration: underline; text-underline-offset: 3px; }
    .ah-bar :focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
    .ah-legal--links { display: flex; flex-wrap: wrap; gap: 6px 24px; }
    .ah-legal--links a + a::before {
      content: "·"; display: none; margin: 0 10px; opacity: 0.55;
    }
    .ah-bar--under .ah-legal--links { gap: 4px 0; }
    .ah-bar--under .ah-legal--links a + a::before { display: inline-block; }
    .ah-powered { display: inline-flex; align-items: center; gap: 8px; white-space: nowrap; }
    .ah-powered a { display: inline-flex; align-items: center; }
    .ah-powered img { display: block; max-height: 18px; width: auto; opacity: 0.9; }
    .ah-bar-logo { display: inline-flex; align-items: center; gap: 10px; color: var(--ah-bar-fg-strong); }
    .ah-bar-logo img { display: block; height: var(--ah-bar-logo-h, auto); max-height: 30px; width: auto; }
    .ah-bar-logo .ah-logo-text {
      font-weight: 600;
      font-size: 17px;
      letter-spacing: -0.01em;
    }
    /* Plain top bar over an image: a small frosted plate behind the logo
       only, the way the legacy logo chip looked. */
    html[data-bg="image"] .ah-bar--top.ah-bar--plain { background: transparent; backdrop-filter: none; -webkit-backdrop-filter: none; }
    html[data-bg="image"] .ah-bar--top.ah-bar--plain .ah-bar-logo {
      background: var(--ah-bar-bg-frost);
      border: 1px solid var(--ah-bar-line);
      border-radius: 10px;
      padding: 7px 12px;
      -webkit-backdrop-filter: blur(14px) saturate(1.4);
      backdrop-filter: blur(14px) saturate(1.4);
    }

    /* Theme switch: three states in one small control. */
    .ah-theme { display: inline-flex; background: var(--ah-bar-ctl); border-radius: 999px; padding: 2px; }
    .ah-theme button {
      border: 0; background: transparent; color: var(--ah-bar-fg);
      width: 28px; height: 26px; border-radius: 999px;
      display: grid; place-items: center; cursor: pointer;
    }
    .ah-theme button:hover { color: var(--ah-bar-fg-strong); }
    .ah-theme button[aria-pressed="true"] {
      background: var(--ah-card-bg); color: var(--ah-card-fg);
      box-shadow: 0 1px 2px rgba(0,0,0,0.15);
    }

    /* Language picker: a button and a popover of links. */
    .ah-lang-menu { position: relative; display: inline-flex; }
    .ah-lang-btn {
      font: inherit; font-size: 13px;
      display: inline-flex; align-items: center; gap: 6px;
      height: 30px; padding: 0 10px 0 9px;
      border-radius: 999px; border: 0;
      background: var(--ah-bar-ctl); color: var(--ah-bar-fg-strong);
      cursor: pointer; white-space: nowrap;
    }
    .ah-lang-btn:hover { background: var(--ah-bar-ctl-hover); }
    .ah-lang-btn svg { flex: none; }
    .ah-lang-chev { opacity: 0.7; transition: transform 150ms; }
    .ah-lang-btn[aria-expanded="true"] .ah-lang-chev { transform: rotate(180deg); }
    .ah-lang-pop {
      /* Without anchor positioning or the script, a centred dialog. */
      position: fixed;
      inset: 0;
      margin: auto;
      height: fit-content;
      width: 200px;
      max-width: calc(100vw - 16px);
      max-height: min(360px, calc(100vh - 16px));
      overflow: auto;
      overscroll-behavior: contain;
      padding: 4px;
      font-size: 14px;
      background: var(--ah-card-bg);
      color: var(--ah-card-fg);
      border: 1px solid color-mix(in srgb, var(--ah-card-fg) 14%, transparent);
      border-radius: min(var(--ah-card-radius, 12px), 16px);
      box-shadow: 0 16px 48px rgba(0,0,0,0.28);
    }
    /* Hidden unless open. Written as two rules so a browser without the
       Popover API (Chrome < 114), which drops any rule using
       :popover-open, keeps the menu hidden instead of showing it over
       the login form. */
    .ah-lang-pop { display: none; }
    .ah-lang-pop:popover-open { display: block; }
    @supports (anchor-name: --a) {
      .ah-lang-pop {
        inset: auto;
        margin: 8px 0;
        height: auto;
        position-area: top span-left;
        position-try-fallbacks: flip-block, flip-inline;
      }
      .ah-bar--top .ah-lang-pop { position-area: bottom span-left; }
      .ah-bar__zone--start .ah-lang-pop { position-area: top span-right; }
      .ah-bar--top .ah-bar__zone--start .ah-lang-pop { position-area: bottom span-right; }
    }
    .ah-lang-head { display: none; }
    .ah-lang-list { list-style: none; margin: 0; padding: 0; }
    .ah-lang-opt {
      display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 0 10px;
      padding: 6px 10px; border-radius: 6px;
      color: inherit; text-decoration: none;
    }
    .ah-lang-opt:hover, .ah-lang-opt:focus-visible {
      background: color-mix(in srgb, var(--ah-card-fg) 7%, transparent);
      outline: none;
    }
    .ah-lang-name { font-weight: 500; }
    .ah-lang-check {
      grid-column: 2;
      color: var(--ah-color-link, currentColor); visibility: hidden;
    }
    .ah-lang-opt[aria-current] .ah-lang-check { visibility: visible; }
    .ah-lang-pop::backdrop { background: transparent; }

    /* ============= FOOTER: MID WIDTHS =============
       Too tight for three columns, so powered by drops to its own centred
       row. */
    @media (min-width: 641px) and (max-width: 900px) {
      .ah-bar--bottom.ah-bar--bar .ah-bar__inner {
        grid-template-columns: minmax(0, 1fr) auto;
        grid-template-areas: "start end" "center center";
      }
      .ah-bar--bottom.ah-bar--bar .ah-bar__inner:has(> .ah-bar__zone--center:empty) {
        grid-template-areas: "start end";
      }
    }

    /* ============= PHONE WIDTHS =============
       The footer stacks centred: links, then theme and language, then
       powered by. The only line is the one above the footer. The header
       stays on one row. The language popover becomes a bottom sheet. */
    @media (max-width: 640px) {
      .ah-bar--bottom .ah-bar__inner,
      .ah-bar--under .ah-bar__inner {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 14px;
        padding: 16px 16px max(20px, env(safe-area-inset-bottom, 20px));
      }
      .ah-bar--bottom .ah-bar__zone { justify-self: auto; justify-content: center; }
      .ah-bar--bottom .ah-bar__zone--start { order: 1; }
      .ah-bar--bottom .ah-bar__zone--end { order: 2; }
      .ah-bar--bottom .ah-bar__zone--center { order: 3; flex-basis: auto; }
      .ah-bar--bottom .ah-legal--links { justify-content: center; gap: 6px 0; }
      .ah-bar--bottom .ah-legal--links a + a::before { display: inline-block; }
      .ah-bar--under { border-radius: 0; border: 0; border-top: 1px solid var(--ah-bar-line); }
      .ah-bar--top .ah-bar__inner { padding: 10px var(--ah-page-margin); gap: 10px; min-height: 0; }
      .ah-bar--top .ah-lang-current { display: none; }
      .ah-lang-menu { position: static; }
      .ah-lang-pop,
      .ah-bar--top .ah-lang-pop,
      .ah-bar__zone--start .ah-lang-pop,
      .ah-bar--top .ah-bar__zone--start .ah-lang-pop {
        position-area: none;
        inset: auto 0 0 0;
        margin: 0;
        width: 100%;
        max-width: none;
        height: auto;
        max-height: 75vh;
        border: 0;
        border-radius: 16px 16px 0 0;
        padding: 8px 12px max(20px, env(safe-area-inset-bottom, 20px));
        font-size: 16px;
      }
      .ah-lang-pop::backdrop { background: rgba(0,0,0,0.4); }
      .ah-lang-head {
        display: flex; align-items: center; justify-content: space-between;
        padding: 14px 4px 10px; position: relative;
      }
      .ah-lang-head::before {
        content: ""; position: absolute; top: 2px; left: 50%;
        width: 36px; height: 4px; margin-left: -18px; border-radius: 4px;
        background: color-mix(in srgb, var(--ah-card-fg) 20%, transparent);
      }
      .ah-lang-head b { font-size: 16px; }
      .ah-lang-head button {
        font: inherit; border: 0; background: transparent; cursor: pointer;
        color: var(--ah-color-link, currentColor); font-weight: 600;
      }
      .ah-lang-opt { padding: 12px 10px; }
    }
    @media (prefers-reduced-motion: reduce) { .ah-lang-chev { transition: none; } }

    /* ============= LEGACY CORNER CHIPS =============
       Rendered by the authhero:* tags outside a bar, so existing custom
       templates keep working. Self-contained pills positioned at page
       corners; surface comes from the chrome tokens above. The chips follow
       the column's edges once the viewport outgrows it. */
    html:has(.ah-page) {
      --ah-page-gutter: max(0px, calc((100vw - var(--ah-page-max-width)) / 2));
    }
    .ah-chip {
      position: fixed;
      z-index: 10;
      background: var(--ah-chip-bg);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border: 1px solid var(--ah-chip-border);
      color: var(--ah-chip-fg);
      border-radius: 9999px;
      font-size: 12px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      transition: background 200ms ease, color 200ms ease, border-color 200ms ease;
    }

    .ah-chip-logo {
      top: 24px; left: calc(var(--ah-page-gutter, 0px) + 24px);
      padding: 6px 14px 6px 8px;
      background: var(--ah-chip-logo-bg);
    }
    .ah-chip-logo img { display: block; max-height: 20px; width: auto; }
    .ah-chip-logo .ah-logo-text {
      font-family: 'Inter Tight', 'Inter', system-ui, sans-serif;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      font-size: 12px;
    }

    .ah-chip-settings {
      top: 24px; right: calc(var(--ah-page-gutter, 0px) + 24px);
      padding: 4px;
      gap: 0;
    }
    .ah-chip-settings button,
    .ah-chip-settings .ah-lang {
      background: 0; border: 0; padding: 6px 10px; cursor: pointer;
      color: var(--ah-chip-fg-dim);
      font-size: 12px; font-weight: 500;
      border-radius: 9999px;
      display: inline-flex; align-items: center; gap: 5px;
      transition: 140ms;
    }
    .ah-chip-settings button:hover,
    .ah-chip-settings .ah-lang:hover { color: var(--ah-chip-fg-strong); }
    .ah-chip-settings .ah-lang select {
      appearance: none; -webkit-appearance: none;
      background: transparent; color: inherit; border: 0;
      font: inherit; cursor: pointer; padding: 0;
      outline: 0;
    }

    .ah-chip-trust {
      bottom: 24px; left: calc(var(--ah-page-gutter, 0px) + 24px);
      padding: 7px 14px 7px 10px;
      color: var(--ah-chip-fg-mid);
    }
    .ah-chip-trust img { display: block; max-height: 18px; width: auto; opacity: 0.85; }
    .ah-chip-trust:hover { color: var(--ah-chip-fg-strong); }
    .ah-chip-trust a { color: inherit; text-decoration: none; display: inline-flex; align-items: center; gap: 6px; }

    /* Legal — chip when there's a bg image, plain text on solid bg */
    .ah-chip-legal {
      position: fixed;
      bottom: 24px; right: calc(var(--ah-page-gutter, 0px) + 24px);
      z-index: 10;
      background: var(--ah-chip-bg);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border: 1px solid var(--ah-chip-border);
      border-radius: 9999px;
      padding: 7px 14px;
      color: var(--ah-legal-fg);
      font-size: 11px;
      letter-spacing: 0.04em;
      display: inline-flex; align-items: center; gap: 10px;
      transition: background 200ms ease, color 200ms ease, border-color 200ms ease;
    }
    html[data-bg="none"] .ah-chip-legal { padding: 4px 0; bottom: 28px; right: calc(var(--ah-page-gutter, 0px) + 28px); }
    .ah-chip-legal a {
      color: inherit; text-decoration: none;
      transition: color 140ms;
    }
    .ah-chip-legal a:hover { color: var(--ah-legal-fg-hover); }
    .ah-chip-legal .ah-sep { color: var(--ah-legal-sep); }

    /* Per-slot chip style overrides: {%- authhero:legal style="plain" -%}.
       These modifiers re-point the surface tokens directly on the element,
       so they win over the inherited data-bg values. */
    .ah-chip--pill {
      --ah-chip-bg:        var(--ah-chip-bg-pill);
      --ah-chip-bg-hover:  var(--ah-chip-bg-hover-pill);
      --ah-chip-border:    var(--ah-chip-border-pill);
      --ah-chip-logo-bg:   var(--ah-chip-logo-bg-pill);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
    }
    .ah-chip-legal.ah-chip--pill { padding: 7px 14px; bottom: 24px; right: calc(var(--ah-page-gutter, 0px) + 24px); }

    .ah-chip--plain {
      --ah-chip-bg:        transparent;
      --ah-chip-bg-hover:  transparent;
      --ah-chip-border:    transparent;
      --ah-chip-logo-bg:   transparent;
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
    }
    .ah-chip-legal.ah-chip--plain { padding: 4px 0; bottom: 28px; right: calc(var(--ah-page-gutter, 0px) + 28px); }

    /* ============= EXPLICIT DARK MODE FOR WIDGET =============
       The page-level dark/light is controlled by data-mode (above).
       The widget itself has its own --ah-color-* vars set via JS.
       html.ah-dark-mode is the legacy class kept for the widget toggle. */
    ${darkModeCssVarRules("html.ah-dark-mode authhero-widget", themePrimary || primaryColor, darkVarOpts)}
    @media (prefers-color-scheme: dark) {
      ${darkModeCssVarRules("html:not(.ah-light-mode) authhero-widget", themePrimary || primaryColor, darkVarOpts)}
    }
    ${darkPageRules}

    /* ============= LEGACY BODY BREAKPOINTS =============
       Only full-document templates without the page shell use these: the
       .ah-body column above has no width breakpoints. */
    @media (max-width: 767px) {
      body { justify-content: center; padding: 20px; }
    }
    @media (max-width: 480px) {
      /* Column, so stretch runs horizontally and every in-flow wrapper
         inherits the body's width (a row flex item is content-sized, which
         makes a template wrapper's percentage widths cyclic). */
      body { flex-direction: column; align-items: stretch; }
      .ah-widget-stack { width: 100%; }
      /* Corner chips have nowhere to float on a phone: the card fills the
         screen, so a fixed pill would cover the form. */
      .ah-chip, .ah-chip-legal { display: none; }
    }
${
  hasBgImage
    ? `
    /* Phone, WITH a page background image — the card floats.

       The image is the tenant's branding; going full-bleed here would hide
       it entirely on the device most sign-ins come from. So the body keeps
       its background (no override), the tint overlay stays for legibility,
       and the card keeps its margin so the image reads around it. The
       widget's own stylesheet is told to match via the \`floating\`
       attribute (see renderWidgetSSR). */
    @media (max-width: 480px) {
      .ah-bg-tint { display: block; }
    }`
    : `
    /* Phone, NO page background image — the card fills the screen.

       With only a flat colour behind it there is nothing to show around the
       card, so it goes edge-to-edge and the page background collapses into
       the widget's own colour. Matches the widget stylesheet's default
       (non-\`floating\`) mobile layout. The bars sit on that colour too, so
       their text follows the card rather than the page background. */
    @media (max-width: 480px) {
      body { background: ${widgetBackground}; padding: 0; }
      html.ah-dark-mode body { background: #111827; }
      /* The page shell: match the card in every scheme (--ah-card-bg follows
         it), so the footer text, which follows the card, stays readable. */
      html[data-bg="none"] body { background: var(--ah-card-bg); }
      .ah-bg-tint { display: none; }
      html[data-bg="none"]:has(.ah-body) { ${CARD_BAR_VARS} }
      .ah-body > .ah-page { padding: 0; justify-content: flex-start; align-items: stretch; }
      .widget-container { width: 100%; }
      /* The widget claims 100vh in this layout; the footer now follows it
         in the flow, so let the card end where its content ends. A
         light-DOM rule on the host beats the :host rule in its shadow tree. */
      .ah-body authhero-widget { min-height: 0; }
      .ah-bar--under, .ah-legal--sentence { width: 100%; }
      .ah-legal--sentence { padding: 0 16px 16px; }
    }`
}
  `;
}
