/** Shared types for the login page chrome. */

/** Page-level dark-mode preference: follow the OS, or an explicit override. */
export type DarkModePreference = "auto" | "light" | "dark";

/**
 * Where the tenant logo renders.
 *
 * @deprecated `logo_placement` is kept for back-compat only. Templates place
 * the logo with `{% authhero:logo %}` inside an `authhero:bar` instead. The
 * default template still reads "chip" and renders the logo at the start of a
 * header bar.
 */
export type LogoPosition = "widget" | "chip" | "none";

/**
 * How a legacy corner chip renders its surface.
 * - "auto" (default): pill when there's a background image, plain text on a
 *   solid background — driven by the page-level `data-bg` attribute.
 * - "plain": always text-only, regardless of background.
 * - "pill": always a translucent pill, regardless of background.
 *
 * Templates choose this per slot via `{%- authhero:legal style="plain" -%}`.
 */
export type ChipStyle = "auto" | "plain" | "pill";

/** Which edge of the page a bar sits on. */
export type BarPosition = "top" | "bottom";

/**
 * How a bar renders.
 * - "bar" (default): full width, frosted over a background image, a hairline
 *   on a solid background.
 * - "band": full width, a faint tinted band with everything centred.
 * - "plain": full width, centred, no surface and no line.
 * - "under": as wide as the card, directly under it.
 */
export type BarVariant = "bar" | "band" | "plain" | "under";

/** The three zones of a bar. */
export type BarZone = "start" | "center" | "end";

/**
 * The text colour a bar needs on a solid page background: "dark" text on a
 * light page, "light" text on a dark one. Computed from `page_background`.
 */
export type BarTone = "light" | "dark";

/**
 * One entry in the language picker. Labels are already localized by the
 * caller — this module does no i18n of its own.
 */
export type LanguageOption = {
  /** Locale code, e.g. "sv". */
  value: string;
  /** The language's own name, e.g. "Svenska". */
  label: string;
  /** The language's name in the page language, e.g. "Swedish". */
  description?: string;
  /**
   * Link that switches to this language. Built server-side from the current
   * URL so it keeps every query parameter (`state` …) and sets `ui_locales`,
   * which is what makes the picker work without JavaScript.
   */
  href?: string;
};
