/**
 * Page chrome — the furniture around the widget card.
 *
 * Every renderer returns an HTML string rather than a JSX node. The authhero
 * page embeds these strings directly, and its Liquid custom-template pipeline
 * substitutes them into `{%- authhero:* -%}` slots. Strings also let the
 * widget's demo server render the identical chrome without pulling in a JSX
 * runtime.
 *
 * i18n is deliberately NOT resolved here — callers pass already-translated
 * labels (`termsLabel`, language display names, theme labels). That keeps
 * this module free of authhero's i18n stack so the demo can use it too.
 *
 * Two generations of chrome live here:
 *  - Bars (current): an optional header bar and a footer bar in normal
 *    document flow, each with `start` / `center` / `end` zones aligned to the
 *    widget column. See `renderBar`, `renderFooterBar`, `renderHeaderBar`.
 *  - Corner chips (legacy): fixed-position pills. Still rendered by the
 *    `authhero:*` template tags outside a bar so existing custom templates
 *    keep working.
 */
import { escapeHtml, sanitizeUrl } from "./html";
import type {
  DarkModePreference,
  ChipStyle,
  LanguageOption,
  BarPosition,
  BarVariant,
} from "./types";

/**
 * Applies a dark-mode preference to the page: the `<html>` class and
 * `data-mode`, every control marked `data-ah-dm` (the legacy cycling toggle
 * swaps icons, the 3-state switch updates `aria-pressed`), the `ah-dark-mode`
 * cookie, and the widget's shadow-DOM variables via `window.__ahDarkMode`.
 * Shared by both controls so they stay in sync wherever they render.
 */
const DARK_MODE_APPLY = `function(next){var h=document.documentElement;h.classList.remove('ah-dark-mode','ah-light-mode');if(next==='dark'){h.classList.add('ah-dark-mode');h.setAttribute('data-mode','dark')}else if(next==='light'){h.classList.add('ah-light-mode');h.setAttribute('data-mode','light')}else{h.removeAttribute('data-mode')}Array.prototype.forEach.call(document.querySelectorAll('[data-ah-dm]'),function(b){var s=b.querySelector('.icon-sun');if(s){s.style.display=next==='light'?'block':'none';b.querySelector('.icon-moon').style.display=next==='dark'?'block':'none';b.querySelector('.icon-auto').style.display=next==='auto'?'block':'none'}Array.prototype.forEach.call(b.querySelectorAll('[data-ah-theme]'),function(o){o.setAttribute('aria-pressed',o.getAttribute('data-ah-theme')===next?'true':'false')})});document.cookie='ah-dark-mode='+next+';path=/;max-age=31536000;SameSite=Lax';if(window.__ahDarkMode){window.__ahDarkMode(next)}}`;

const DARK_MODE_TOGGLE_ONCLICK = `(function(){var h=document.documentElement;var cur=h.classList.contains('ah-dark-mode')?'dark':h.classList.contains('ah-light-mode')?'light':'auto';(${DARK_MODE_APPLY})(cur==='auto'?'dark':cur==='dark'?'light':'auto')})()`;

/** Delegated from the switch's group, so the handler is emitted once. */
const THEME_SWITCH_ONCLICK = `var b=event.target.closest&&event.target.closest('[data-ah-theme]');if(b)(${DARK_MODE_APPLY})(b.getAttribute('data-ah-theme'))`;

const LANGUAGE_PICKER_ONCHANGE = `var p=new URLSearchParams(window.location.search);p.set('ui_locales',this.value);window.location.search=p.toString()`;

/** Modifier class that forces a chip's surface on/off (empty for "auto"). */
function chipVariantClass(variant?: ChipStyle): string {
  if (variant === "plain") return " ah-chip--plain";
  if (variant === "pill") return " ah-chip--pill";
  return "";
}

/** `style="display:none"` unless this icon matches the active mode. */
function iconDisplay(active: boolean): string {
  return active ? "" : ' style="display:none"';
}

const SVG_ATTRS =
  'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"';

function globeSvg(size: number): string {
  return `<svg width="${size}" height="${size}" ${SVG_ATTRS}><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`;
}

/**
 * Dark-mode toggle: cycles auto -> dark -> light and swaps which of the three
 * icons is visible. `data-ah-dm` lets the inline handler find every instance
 * on the page, so the chip and the footer copy stay in sync when either is
 * clicked.
 */
export function renderDarkModeToggle(opts: {
  darkMode: DarkModePreference;
  size?: number;
}): string {
  const s = opts.size ?? 13;
  const { darkMode } = opts;
  return (
    `<button type="button" data-ah-dm aria-label="Toggle dark mode" onclick="${escapeHtml(DARK_MODE_TOGGLE_ONCLICK)}">` +
    `<svg class="icon-auto" width="${s}" height="${s}" ${SVG_ATTRS}${iconDisplay(darkMode === "auto")}><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18" fill="currentColor"/></svg>` +
    `<svg class="icon-sun" width="${s}" height="${s}" ${SVG_ATTRS}${iconDisplay(darkMode === "light")}><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/></svg>` +
    `<svg class="icon-moon" width="${s}" height="${s}" ${SVG_ATTRS}${iconDisplay(darkMode === "dark")}><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>` +
    `</button>`
  );
}

/**
 * Language picker. Returns "" for fewer than two languages — a select with a
 * single option is chrome that does nothing.
 */
export function renderLanguagePicker(opts: {
  language?: string;
  languages: LanguageOption[];
  size?: number;
}): string {
  const { language, languages } = opts;
  if (!languages || languages.length < 2) return "";
  const options = languages
    .map(
      (l) =>
        `<option value="${escapeHtml(l.value)}"${l.value === language ? " selected" : ""}>${escapeHtml(l.label)}</option>`,
    )
    .join("");
  return (
    `<div class="ah-lang">${globeSvg(opts.size ?? 13)}` +
    `<select aria-label="Language" onchange="${escapeHtml(LANGUAGE_PICKER_ONCHANGE)}">${options}</select>` +
    `</div>`
  );
}

/** The logo image(s), or the application name when there is no logo. */
function logoInner(opts: {
  logoUrl?: string | null;
  logoUrlDark?: string | null;
  clientName: string;
}): string {
  const safe = opts.logoUrl ? sanitizeUrl(opts.logoUrl) : "";
  const safeDark = opts.logoUrlDark ? sanitizeUrl(opts.logoUrlDark) : "";
  const alt = escapeHtml(opts.clientName);
  if (!safe) return `<span class="ah-logo-text">${alt}</span>`;
  return safeDark
    ? `<img class="ah-logo-img ah-logo-img--light" src="${safe}" alt="${alt}"><img class="ah-logo-img ah-logo-img--dark" src="${safeDark}" alt="${alt}">`
    : `<img src="${safe}" alt="${alt}">`;
}

/**
 * Top-left logo chip. Only rendered when the caller opts into the chip variant.
 *
 * @deprecated Corner chips are replaced by bars: use `renderBar` /
 * `renderFooterBar` (or `{% authhero:bar %}` in a template). Will be removed
 * in the next major version.
 */
export function renderLogoChip(opts: {
  logoUrl?: string | null;
  /** Dark-scheme logo. Both images are emitted; page CSS shows one per scheme. */
  logoUrlDark?: string | null;
  clientName: string;
  variant?: ChipStyle;
}): string {
  return `<div class="ah-chip ah-chip-logo${chipVariantClass(opts.variant)}" data-ah-slot="top-left">${logoInner(opts)}</div>`;
}

/**
 * Top-right settings chip: dark-mode toggle plus the language picker.
 * `darkModeToggle: false` (tenant locked the scheme) drops the toggle; the
 * chip is omitted entirely when that leaves it empty.
 *
 * @deprecated Corner chips are replaced by bars: use `renderBar` /
 * `renderFooterBar` (or `{% authhero:bar %}` in a template). Will be removed
 * in the next major version.
 */
export function renderSettingsChip(opts: {
  darkMode: DarkModePreference;
  darkModeToggle?: boolean;
  language?: string;
  languages?: LanguageOption[];
  variant?: ChipStyle;
}): string {
  const picker = opts.languages
    ? renderLanguagePicker({
        language: opts.language,
        languages: opts.languages,
      })
    : "";
  const toggle =
    opts.darkModeToggle === false
      ? ""
      : renderDarkModeToggle({ darkMode: opts.darkMode });
  if (!toggle && !picker) return "";
  return (
    `<div class="ah-chip ah-chip-settings${chipVariantClass(opts.variant)}" data-ah-slot="top-right">` +
    toggle +
    picker +
    `</div>`
  );
}

/** Bottom-left "powered by" trust mark. */
/** "Powered by" logo as passed by callers. */
export interface PoweredByLogo {
  url: string;
  /** Dark-scheme variant. Both images are emitted; page CSS shows one per scheme. */
  darkUrl?: string;
  href?: string;
  alt?: string;
  height?: number;
}

/**
 * The trust-mark image(s), optionally wrapped in a link. Returns "" when the
 * light URL doesn't survive sanitizing. An unsafe `darkUrl` is dropped and
 * the light image is used for both schemes.
 */
function poweredByInner(opts: PoweredByLogo, defaultHeight: number): string {
  const safeUrl = sanitizeUrl(opts.url);
  if (!safeUrl) return "";
  const safeDark = opts.darkUrl ? sanitizeUrl(opts.darkUrl) : "";
  const alt = escapeHtml(opts.alt || "");
  const height = opts.height || defaultHeight;
  const img = safeDark
    ? `<img class="ah-trust-img ah-trust-img--light" src="${safeUrl}" alt="${alt}" height="${height}">` +
      `<img class="ah-trust-img ah-trust-img--dark" src="${safeDark}" alt="${alt}" height="${height}">`
    : `<img src="${safeUrl}" alt="${alt}" height="${height}">`;
  const safeHref = opts.href ? sanitizeUrl(opts.href) : "";
  return safeHref
    ? `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${img}</a>`
    : img;
}

/**
 * Bottom-left powered-by chip.
 *
 * @deprecated Corner chips are replaced by bars: use `renderBar` /
 * `renderFooterBar` (or `{% authhero:bar %}` in a template). Will be removed
 * in the next major version.
 */
export function renderPoweredByChip(
  opts: PoweredByLogo & { variant?: ChipStyle },
): string {
  const inner = poweredByInner(opts, 18);
  if (!inner) return "";
  return `<div class="ah-chip ah-chip-trust${chipVariantClass(opts.variant)}" data-ah-slot="bottom-left">${inner}</div>`;
}

/**
 * Bottom-right terms/privacy links. Labels arrive already translated. With
 * only `termsAndConditionsUrl` this is the single link it always was; a
 * `privacyUrl` adds a second, separate link next to it.
 *
 * @deprecated Corner chips are replaced by bars: use `renderBar` /
 * `renderFooterBar` (or `{% authhero:bar %}` in a template). Will be removed
 * in the next major version.
 */
export function renderLegalChip(opts: {
  termsAndConditionsUrl?: string;
  termsLabel: string;
  privacyUrl?: string;
  privacyLabel?: string;
  variant?: ChipStyle;
}): string {
  const links = legalLinks(
    opts,
    (href, label) =>
      `<a href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`,
  );
  if (!links.length) return "";
  return (
    `<div class="ah-chip-legal${chipVariantClass(opts.variant)}" data-ah-slot="bottom-right">` +
    links.join(`<span class="ah-sep" aria-hidden="true">·</span>`) +
    `</div>`
  );
}

type LegalOpts = {
  termsAndConditionsUrl?: string;
  termsLabel: string;
  privacyUrl?: string;
  privacyLabel?: string;
};

/** The terms and privacy links, rendered; "" for a URL that fails sanitising. */
function legalAnchors(
  opts: LegalOpts,
  render: (href: string, label: string) => string,
): { terms: string; privacy: string } {
  const termsHref = opts.termsAndConditionsUrl
    ? sanitizeUrl(opts.termsAndConditionsUrl)
    : "";
  const privacyHref = opts.privacyUrl ? sanitizeUrl(opts.privacyUrl) : "";
  return {
    terms: termsHref ? render(termsHref, opts.termsLabel) : "",
    privacy: privacyHref
      ? render(privacyHref, opts.privacyLabel || "Privacy")
      : "",
  };
}

/** The terms and privacy links that survive sanitising, in display order. */
function legalLinks(
  opts: LegalOpts,
  render: (href: string, label: string) => string,
): string[] {
  const { terms, privacy } = legalAnchors(opts, render);
  return [terms, privacy].filter(Boolean);
}

// ---------------------------------------------------------------------------
// Bars
// ---------------------------------------------------------------------------

const ICON_AUTO = `<svg width="14" height="14" ${SVG_ATTRS} aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/></svg>`;
const ICON_LIGHT = `<svg width="14" height="14" ${SVG_ATTRS} aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`;
const ICON_DARK = `<svg width="14" height="14" ${SVG_ATTRS} aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>`;
const ICON_CHEVRON = `<svg class="ah-lang-chev" width="12" height="12" ${SVG_ATTRS} aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>`;
const ICON_CHECK = `<svg class="ah-lang-check" width="16" height="16" ${SVG_ATTRS} aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;

/** Labels for the 3-state theme switch, already translated. */
export type ThemeSwitchLabels = {
  group: string;
  auto: string;
  light: string;
  dark: string;
};

const DEFAULT_THEME_LABELS: ThemeSwitchLabels = {
  group: "Theme",
  auto: "Auto",
  light: "Light",
  dark: "Dark",
};

/**
 * Theme switch: three buttons (auto, light, dark) with `aria-pressed`. Sets
 * the chosen mode directly rather than cycling. Shares `DARK_MODE_APPLY` with
 * the legacy toggle, so the `ah-dark-mode` cookie and the `data-ah-dm` sync
 * are unchanged.
 */
export function renderThemeSwitch(opts: {
  darkMode: DarkModePreference;
  labels?: Partial<ThemeSwitchLabels>;
}): string {
  const labels = { ...DEFAULT_THEME_LABELS, ...opts.labels };
  const button = (mode: DarkModePreference, label: string, icon: string) =>
    `<button type="button" data-ah-theme="${mode}" aria-pressed="${opts.darkMode === mode}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${icon}</button>`;
  return (
    `<div class="ah-theme" role="group" data-ah-dm aria-label="${escapeHtml(labels.group)}" onclick="${escapeHtml(THEME_SWITCH_ONCLICK)}">` +
    button("auto", labels.auto, ICON_AUTO) +
    button("light", labels.light, ICON_LIGHT) +
    button("dark", labels.dark, ICON_DARK) +
    `</div>`
  );
}

/** Labels for the language picker, already translated. */
export type LanguageMenuLabels = {
  /** Heading and accessible name, e.g. "Language". */
  language: string;
  /** Closes the bottom sheet on phones. */
  close: string;
};

const DEFAULT_LANGUAGE_LABELS: LanguageMenuLabels = {
  language: "Language",
  close: "Done",
};

/**
 * Set `ui_locales` on a URL, keeping every other query parameter (`state`
 * …). Returns a path-relative URL (`/path?query`) so it never points at
 * another host. Used to build the language picker's links server-side.
 */
export function withUiLocales(url: string, locale: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url, "http://localhost");
  } catch {
    return `?ui_locales=${encodeURIComponent(locale)}`;
  }
  parsed.searchParams.set("ui_locales", locale);
  return `${parsed.pathname}${parsed.search}`;
}

/**
 * Language picker: a `<button popovertarget>` and a popover listing one
 * `<a href hreflang>` per language. The links do the switching, so it works
 * with JavaScript disabled; `LANGUAGE_MENU_SCRIPT` only adds keyboard
 * navigation and focus handling. The current language is marked
 * with `aria-current` and a check mark. On phones CSS turns the popover into
 * a bottom sheet. Returns "" for fewer than two languages.
 *
 * `id` must be unique on the page when more than one picker renders.
 */
export function renderLanguageMenu(opts: {
  language?: string;
  languages: LanguageOption[];
  labels?: Partial<LanguageMenuLabels>;
  id?: string;
}): string {
  const { language, languages } = opts;
  if (!languages || languages.length < 2) return "";
  const labels = { ...DEFAULT_LANGUAGE_LABELS, ...opts.labels };
  const id = `ah-lang-${(opts.id || "menu").replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const current = languages.find((l) => l.value === language) ?? languages[0]!;
  const items = languages
    .map((l) => {
      const href = l.href
        ? sanitizeUrl(l.href)
        : `?ui_locales=${encodeURIComponent(l.value)}`;
      const isCurrent = l.value === current.value;
      return (
        `<li><a class="ah-lang-opt" href="${href}" hreflang="${escapeHtml(l.value)}" lang="${escapeHtml(l.value)}"${isCurrent ? ' aria-current="true"' : ""}>` +
        `<span class="ah-lang-name">${escapeHtml(l.label)}</span>${ICON_CHECK}</a></li>`
      );
    })
    .join("");
  return (
    `<div class="ah-lang-menu">` +
    `<button type="button" class="ah-lang-btn" popovertarget="${id}" aria-haspopup="dialog" aria-expanded="false" aria-label="${escapeHtml(`${labels.language}: ${current.label}`)}" style="anchor-name:--${id}">` +
    `${globeSvg(14)}<span class="ah-lang-current">${escapeHtml(current.label)}</span>${ICON_CHEVRON}</button>` +
    `<div class="ah-lang-pop" id="${id}" popover role="dialog" aria-label="${escapeHtml(labels.language)}" style="position-anchor:--${id}">` +
    `<div class="ah-lang-head"><b>${escapeHtml(labels.language)}</b><button type="button" popovertarget="${id}" popovertargetaction="hide">${escapeHtml(labels.close)}</button></div>` +
    `<ul class="ah-lang-list">${items}</ul>` +
    `</div></div>`
  );
}

/**
 * Optional enhancement for `renderLanguageMenu`: arrow keys, Home/End,
 * focus on open, `aria-expanded`, and
 * anchoring the popover to its button where CSS anchor positioning is
 * missing. Esc and outside clicks are handled natively by the popover. Safe
 * to emit more than once; it installs itself once per page.
 */
export const LANGUAGE_MENU_SCRIPT = `(function(){if(window.__ahLangMenu)return;window.__ahLangMenu=1;var anchored=!!(window.CSS&&CSS.supports&&CSS.supports('anchor-name: --a'));function links(p){return Array.prototype.slice.call(p.querySelectorAll('.ah-lang-opt'))}function place(p,b){var sheet=window.matchMedia&&matchMedia('(max-width: 640px)').matches;if(anchored||sheet){p.style.top=p.style.left=p.style.inset=p.style.margin='';return}var r=b.getBoundingClientRect(),w=p.offsetWidth,h=p.offsetHeight,below=!!b.closest('.ah-bar--top');var top=below?r.bottom+8:r.top-h-8;if(top<8||top+h>innerHeight-8)top=below?r.top-h-8:r.bottom+8;top=Math.max(8,Math.min(top,innerHeight-h-8));var left=b.closest('.ah-bar__zone--start')?r.left:r.right-w;left=Math.max(8,Math.min(left,innerWidth-w-8));p.style.inset='auto';p.style.margin='0';p.style.top=top+'px';p.style.left=left+'px'}document.addEventListener('toggle',function(e){var p=e.target;if(!p||!p.classList||!p.classList.contains('ah-lang-pop'))return;var b=document.querySelector('.ah-lang-btn[popovertarget="'+p.id+'"]');if(b)b.setAttribute('aria-expanded',e.newState==='open'?'true':'false');if(e.newState!=='open')return;if(b)place(p,b);var c=p.querySelector('.ah-lang-opt[aria-current]')||links(p)[0];if(c)c.focus()},true);document.addEventListener('keydown',function(e){var t=e.target;if(!t||!t.closest)return;if(t.classList&&t.classList.contains('ah-lang-btn')&&(e.key==='ArrowDown'||e.key==='ArrowUp')){var pp=document.getElementById(t.getAttribute('popovertarget'));if(pp&&pp.showPopover){e.preventDefault();try{pp.showPopover()}catch(x){}}return}var p=t.closest('.ah-lang-pop');if(!p)return;var l=links(p),i=l.indexOf(t),n=-1;if(e.key==='ArrowDown')n=i<0?0:(i+1)%l.length;else if(e.key==='ArrowUp')n=i<0?l.length-1:(i-1+l.length)%l.length;else if(e.key==='Home'&&i>-1)n=0;else if(e.key==='End'&&i>-1)n=l.length-1;if(n>-1&&l[n]){e.preventDefault();l[n].focus()}})})();`;

/**
 * Terms and privacy links for a bar or the card area.
 * - "links" (default): separate links, no surface of their own.
 * - "sentence": one line of text under the card, e.g. "By continuing, you
 *   agree to the Terms and Privacy Policy." `sentence` is the translated
 *   text with `{terms}` and `{privacy}` placeholders; the link labels come
 *   from `termsLabel` / `privacyLabel`. Falls back to "links" without it.
 */
export function renderLegalLinks(opts: {
  termsAndConditionsUrl?: string;
  termsLabel: string;
  privacyUrl?: string;
  privacyLabel?: string;
  variant?: "links" | "sentence";
  sentence?: string;
  /** Accessible name of the links group. */
  label?: string;
}): string {
  const link = (href: string, label: string) =>
    `<a href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
  if (opts.variant === "sentence" && opts.sentence) {
    const { terms, privacy } = legalAnchors(opts, link);
    if (!terms && !privacy) return "";
    // With only one of the two links, drop the other placeholder and the
    // word joining them rather than render a dangling "and".
    const escaped = escapeHtml(opts.sentence);
    const html = (
      terms && privacy
        ? escaped
        : escaped.replace(
            terms ? /\s*\S*\s*\{privacy\}/ : /\{terms\}\s*\S*\s*/,
            "",
          )
    ).replace(/\{(terms|privacy)\}/g, (_, key: string) =>
      key === "terms" ? terms : privacy,
    );
    return `<p class="ah-legal ah-legal--sentence" data-ah-slot="legal">${html}</p>`;
  }
  const links = legalLinks(opts, link);
  if (!links.length) return "";
  return `<nav class="ah-legal ah-legal--links" aria-label="${escapeHtml(opts.label || "Legal")}">${links.join("")}</nav>`;
}

/** The "powered by" trust mark for a bar, or for inside the card. */
export function renderPoweredBy(opts: PoweredByLogo): string {
  const inner = poweredByInner(opts, 18);
  return inner ? `<span class="ah-powered">${inner}</span>` : "";
}

/** The tenant logo for a bar: image(s), or the client name as text. */
export function renderBarLogo(opts: {
  logoUrl?: string | null;
  logoUrlDark?: string | null;
  clientName: string;
}): string {
  return `<span class="ah-bar-logo">${logoInner(opts)}</span>`;
}

/** A bar variant from free text (a Liquid attribute, a form value); "bar" otherwise. */
export function parseBarVariant(value: string | undefined): BarVariant {
  const v = value?.toLowerCase();
  return v === "band" || v === "plain" || v === "under" ? v : "bar";
}

/**
 * A bar: `<header>` at the top or `<footer>` at the bottom, with three zones
 * aligned to the widget column. Zones are always emitted (empty ones
 * collapse in CSS) so the grid keeps its shape. Returns "" when every zone
 * is empty.
 */
export function renderBar(opts: {
  position: BarPosition;
  variant?: BarVariant;
  start?: string;
  center?: string;
  end?: string;
}): string {
  const start = opts.start ?? "";
  const center = opts.center ?? "";
  const end = opts.end ?? "";
  if (!start && !center && !end) return "";
  const tag = opts.position === "top" ? "header" : "footer";
  const variant = opts.variant ?? "bar";
  const zone = (name: string, html: string) =>
    `<div class="ah-bar__zone ah-bar__zone--${name}">${html}</div>`;
  return (
    `<${tag} class="ah-bar ah-bar--${opts.position} ah-bar--${variant}" data-ah-slot="${opts.position === "top" ? "header" : "footer"}">` +
    `<div class="ah-bar__inner">${zone("start", start)}${zone("center", center)}${zone("end", end)}</div>` +
    `</${tag}>`
  );
}

/** Theme switch plus language picker, as a group for the `end` zone. */
export function renderBarControls(opts: {
  darkMode: DarkModePreference;
  /** false hides the theme switch (tenant locked the scheme). */
  darkModeToggle?: boolean;
  language?: string;
  languages?: LanguageOption[];
  themeLabels?: Partial<ThemeSwitchLabels>;
  languageLabels?: Partial<LanguageMenuLabels>;
  languageMenuId?: string;
}): string {
  const theme =
    opts.darkModeToggle === false
      ? ""
      : renderThemeSwitch({
          darkMode: opts.darkMode,
          labels: opts.themeLabels,
        });
  const picker = opts.languages
    ? renderLanguageMenu({
        language: opts.language,
        languages: opts.languages,
        labels: opts.languageLabels,
        id: opts.languageMenuId,
      })
    : "";
  return theme + picker;
}

/**
 * The default footer: terms and privacy at the start, powered by in the
 * centre, theme and language at the end. Returns "" when there is nothing
 * to show.
 */
export function renderFooterBar(opts: {
  darkMode: DarkModePreference;
  /** false hides the theme switch (tenant locked the scheme). */
  darkModeToggle?: boolean;
  language?: string;
  languages?: LanguageOption[];
  termsAndConditionsUrl?: string;
  termsLabel: string;
  privacyUrl?: string;
  privacyLabel?: string;
  legalLabel?: string;
  poweredBy?: PoweredByLogo;
  variant?: BarVariant;
  themeLabels?: Partial<ThemeSwitchLabels>;
  languageLabels?: Partial<LanguageMenuLabels>;
}): string {
  return renderBar({
    position: "bottom",
    variant: opts.variant,
    start: renderLegalLinks({
      termsAndConditionsUrl: opts.termsAndConditionsUrl,
      termsLabel: opts.termsLabel,
      privacyUrl: opts.privacyUrl,
      privacyLabel: opts.privacyLabel,
      label: opts.legalLabel,
    }),
    center: opts.poweredBy ? renderPoweredBy(opts.poweredBy) : "",
    end: renderBarControls({
      darkMode: opts.darkMode,
      darkModeToggle: opts.darkModeToggle,
      language: opts.language,
      languages: opts.languages,
      themeLabels: opts.themeLabels,
      languageLabels: opts.languageLabels,
      languageMenuId: "footer",
    }),
  });
}

/**
 * A header bar with the logo at the start. This is what a legacy
 * `logo_placement: "chip"` renders as. Controls are only included when
 * `controls` is set.
 */
export function renderHeaderBar(opts: {
  logoUrl?: string | null;
  logoUrlDark?: string | null;
  clientName: string;
  variant?: BarVariant;
  controls?: string;
}): string {
  return renderBar({
    position: "top",
    variant: opts.variant,
    start: renderBarLogo(opts),
    end: opts.controls ?? "",
  });
}

/**
 * @deprecated The phone-only footer is gone: the footer is now one bar at
 * every width. Kept as an alias so existing imports keep working.
 */
export function renderMobileFooter(
  opts: Parameters<typeof renderFooterBar>[0],
): string {
  return renderFooterBar(opts);
}
