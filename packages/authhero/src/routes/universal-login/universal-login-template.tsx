/**
 * Universal Login Template — Liquid-based slot rendering.
 *
 * Tenants customise the page by uploading a template. It is rendered with
 * Liquid (the same engine used for email templates), so it supports
 * variables (`{{ branding.logo_url }}`), control flow (`{% if … %}`), and the
 * slot tags below. Two shapes are accepted:
 *
 *  - A body fragment: wrapped in AuthHero's fixed page shell (`<head>`,
 *    dark-mode runtime, background tint, `.ah-page` column).
 *  - A full HTML document (Auth0-style): rendered as the whole page, with
 *    `{%- auth0:head -%}` injecting the head essentials.
 *
 * Our own templates are components only — no HTML, no `<style>`, no
 * hardcoded text — and the look comes from attributes. Free HTML and
 * `<style>` remain allowed for Auth0 compatibility.
 *
 * Tags:
 *   `{% auth0:widget %}`                 — the widget (required). Attributes:
 *        `surface="card|none"`             — "none" drops the card; the form
 *                                            sits on a page in the card colour
 *        `powered-by="inside"`             — trust mark in a strip at the
 *                                            bottom of the card
 *   `{% auth0:head %}`                   — head essentials (full documents)
 *   `{% authhero:bar position="top|bottom" variant="bar|band|plain|under" %}`
 *   `…{% endauthhero:bar %}`             — a header or footer bar with
 *                                            `start` / `center` / `end` zones
 *   `{% auth0:footer %}` / `{% authhero:footer %}`
 *                                         — the default footer bar
 *   `{% authhero:logo %}`                — logo
 *   `{% authhero:legal variant="links|sentence" %}` — terms and privacy
 *   `{% authhero:powered-by %}`          — trust mark
 *   `{% authhero:dark-mode-toggle %}`    — theme switch (auto/light/dark)
 *   `{% authhero:language-picker %}`     — language picker
 *   `{% authhero:settings %}`            — deprecated: theme + language chip
 *
 * Inside a bar the element tags render bar items, each in a default zone
 * (logo and legal → start, powered-by → center, theme and language → end)
 * that `zone="start|center|end"` overrides, so order in the template doesn't
 * matter. Outside a bar they render the deprecated fixed corner chips (with
 * an optional `style="auto|plain|pill"`), so existing templates keep working
 * until the chips are removed in the next major version;
 * `authhero:legal variant="sentence"` renders a line under the card.
 *
 * In body fragments, bars (except `variant="under"`) are hoisted out of
 * `.ah-page` so they span the page edge to edge. In full documents they
 * render in place.
 *
 * Template variables exposed to Liquid:
 *   `branding`           — the tenant Branding object (logo_url, colors, …)
 *   `theme`              — the resolved Theme object
 *   `client.name`        — the application name
 *   `prompt.screen.name` — the current screen id (Auth0-compatible)
 *   `locale`             — the active language code
 *   `page.*`             — has_background_image, dark_mode,
 *                          dark_mode_toggle, logo_position, layout
 */

import {
  Liquid,
  type TagToken,
  type Context,
  type TopLevelToken,
  type Template,
} from "liquidjs";
import type { Branding, Theme } from "@authhero/adapter-interfaces";
import {
  renderLogoChip,
  renderSettingsChip,
  renderDarkModeToggle,
  renderLanguagePicker,
  renderPoweredByChip,
  renderLegalChip,
  renderBar,
  parseBarVariant,
  renderBarControls,
  renderBarLogo,
  renderFooterBar,
  renderLanguageMenu,
  renderLegalLinks,
  renderPoweredBy,
  renderThemeSwitch,
} from "@authhero/widget/page-chrome";
import type {
  BarPosition,
  BarVariant,
  BarZone,
  DarkModePreference,
  ChipStyle,
} from "@authhero/widget/page-chrome";
import { buildLanguageOptions, resolveChromeLabels } from "./u2-widget-page";

/**
 * Exact default-form widget token. Kept as a convenience export. Use
 * {@link templateMountsWidget} for validation — it accepts every valid Liquid
 * spelling of the widget tag, not just this one.
 */
export const REQUIRED_SLOT = "{%- auth0:widget -%}";

/** Matches the widget mount tag in any valid Liquid spelling (with/without
 *  whitespace-trim dashes, surrounding spaces and attributes). */
const WIDGET_TAG_RE = /\{%-?\s*auth0\s*:\s*widget(?:\s[^%]*)?-?%\}/;

/**
 * Canonical default template: the widget and a footer bar. The theme switch
 * renders nothing while `branding.dark_mode_toggle: false`
 * locks the scheme. Tenants who want another layout pick a preset in
 * admin or PUT their own via `PUT /api/v2/branding/templates/universal-login`.
 */
export const DEFAULT_UNIVERSAL_LOGIN_TEMPLATE = `{% auth0:widget %}
{% authhero:bar position="bottom" %}
  {% authhero:legal %}
  {% authhero:powered-by %}
  {% authhero:dark-mode-toggle %}
  {% authhero:language-picker %}
{% endauthhero:bar %}
`;

export type TemplateSlotOptions = {
  widgetHtml: string;
  logoUrl?: string | null;
  /** Dark-scheme logo; page CSS swaps it in under the dark scheme. */
  logoUrlDark?: string | null;
  clientName: string;
  darkMode: DarkModePreference;
  /**
   * Whether the theme switch renders. Defaults to true; false when the
   * tenant locked the scheme (`branding.dark_mode_toggle`).
   */
  darkModeToggle?: boolean;
  language?: string;
  availableLanguages?: string[];
  /**
   * Path and query of the current request. The language picker's links are
   * built from it (all params kept, `ui_locales` set).
   */
  currentUrl?: string;
  poweredBy?: {
    url: string;
    darkUrl?: string;
    href?: string;
    alt?: string;
    height?: number;
  };
  termsAndConditionsUrl?: string;
  privacyUrl?: string;
  /** Full branding/theme objects, exposed to the template as Liquid variables. */
  branding?: Branding | null;
  theme?: Theme | null;
  /**
   * HTML emitted by the `{%- auth0:head -%}` slot. Only set on the
   * full-document (Auth0-compatible) render path; in the body-fragment path
   * the slot renders empty because the shell owns the `<head>`.
   */
  headHtml?: string;
};

// Render-scope keys. Tags read per-request state from here so the engine can
// be shared across requests without re-registration.
const SLOTS_KEY = "__authheroSlots";
const BAR_KEY = "__authheroBar";
const COLLECTOR_KEY = "__authheroCollector";

/** Per-render state: hoisted bars, unique ids. */
type Collector = {
  /** Hoist bars out of the fragment (body-fragment path only). */
  hoist: boolean;
  topBar: string;
  bottomBar: string;
  ids: number;
};

/** The bar currently being rendered; element tags add their items to it. */
type BarScope = {
  position: BarPosition;
  items: { zone: BarZone; html: string }[];
};

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

// ---------------------------------------------------------------------------
// Tag arguments
// ---------------------------------------------------------------------------

/** `name="value"` / `name='value'` / `name=value` pairs from a tag's args. */
function parseAttributes(rest: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rest))) {
    attrs[m[1]!.toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? "").trim();
  }
  return attrs;
}

/** Parse an optional `style="pill|plain|auto"` argument from a slot tag. */
function parseSlotStyle(attrs: Record<string, string>): ChipStyle | undefined {
  const value = attrs.style?.toLowerCase();
  if (value === "auto" || value === "plain" || value === "pill") {
    return value;
  }
  return undefined;
}

function parseZone(value: string | undefined): BarZone | undefined {
  const v = value?.toLowerCase();
  return v === "start" || v === "center" || v === "end" ? v : undefined;
}

/** Split `:slot rest…` into the slot key and its attributes. */
function parseSlotArgs(args: string): {
  slot: string;
  attrs: Record<string, string>;
} {
  const raw = String(args || "")
    .replace(/^:/, "")
    .trim();
  const [slot, ...rest] = raw.split(/\s+/);
  return { slot: slot ?? "", attrs: parseAttributes(rest.join(" ")) };
}

// ---------------------------------------------------------------------------
// Liquid engine + slot tags
// ---------------------------------------------------------------------------

// Built on first use (see getEngine below): the Liquid constructor plus tag
// registration is a measurable share of module-evaluation time, and only
// tenants with a custom login template ever reach it.
let engineInstance: Liquid | undefined;

/** Slots that take a body and need an `{% end<namespace>:<slot> %}`. */
const BLOCK_SLOTS = new Set(["bar"]);

/** What a slot factory gets: its attributes and, in a bar, the bar. */
type SlotCall = {
  attrs: Record<string, string>;
  bar?: BarScope;
  collector?: Collector;
};

type SlotFactory = (call: SlotCall) => string;

/**
 * Register a namespaced slot tag (`auth0` / `authhero`). The tag name is the
 * Liquid token before the colon; the first word after it (e.g. `:widget`) is
 * the slot key, and the rest are `name="value"` attributes. The rendered
 * HTML comes from per-request fragment factories in the render scope, so
 * unknown/omitted slots render empty. `bar` is a block tag.
 */
function registerSlotTag(engine: Liquid, namespace: "auth0" | "authhero") {
  engine.registerTag(namespace, {
    parse(token: TagToken, remainTokens: TopLevelToken[]) {
      const { slot, attrs } = parseSlotArgs(token.args);
      this.slot = slot;
      this.attrs = attrs;
      this.templates = [] as Template[];
      if (namespace !== "authhero" || !BLOCK_SLOTS.has(slot)) return;
      // Block tag: collect the body up to the matching end tag.
      let closed = false;
      const stream = this.liquid.parser
        .parseStream(remainTokens)
        .on("template", (tpl: Template) => {
          this.templates.push(tpl);
        })
        .on(`tag:end${namespace}`, (end: TagToken) => {
          const endSlot = parseSlotArgs(end.args).slot;
          if (endSlot !== slot) {
            throw new Error(
              `{% end${namespace}:${endSlot} %} does not close {% ${namespace}:${slot} %}`,
            );
          }
          closed = true;
          stream.stop();
        })
        .on("end", () => {
          throw new Error(`{% ${namespace}:${slot} %} is not closed`);
        });
      stream.start();
      if (!closed) {
        throw new Error(`{% ${namespace}:${slot} %} is not closed`);
      }
    },
    *render(ctx: Context): Generator<unknown, string, unknown> {
      const fragments = ctx.get([SLOTS_KEY]);
      const collector = ctx.get([COLLECTOR_KEY]) as Collector | undefined;
      const outerBar = ctx.get([BAR_KEY]) as BarScope | undefined;

      if (namespace === "authhero" && this.slot === "bar") {
        if (outerBar) return ""; // bars don't nest
        const position: BarPosition =
          this.attrs.position?.toLowerCase() === "top" ? "top" : "bottom";
        const variant = parseBarVariant(this.attrs.variant);
        const bar: BarScope = { position, items: [] };
        ctx.push({ [BAR_KEY]: bar });
        let loose = "";
        try {
          loose = String(
            (yield this.liquid.renderer.renderTemplates(this.templates, ctx)) ??
              "",
          ).trim();
        } finally {
          ctx.pop();
        }
        // Free HTML inside a bar goes in the start zone.
        if (loose) bar.items.unshift({ zone: "start", html: loose });
        const zone = (z: BarZone) =>
          bar.items
            .filter((i) => i.zone === z)
            .map((i) => i.html)
            .join("");
        const html = renderBar({
          position,
          variant,
          start: zone("start"),
          center: zone("center"),
          end: zone("end"),
        });
        return hoistOrInline(collector, position, variant, html);
      }

      const factory = fragments?.[`${namespace}:${this.slot}`];
      if (typeof factory !== "function") return "";
      const html = (factory as SlotFactory)({
        attrs: this.attrs,
        bar: outerBar,
        collector,
      });
      // Footer tags render a whole bar, hoisted like `authhero:bar`.
      if (this.slot === "footer" && html && !outerBar) {
        return hoistOrInline(
          collector,
          "bottom",
          parseBarVariant(this.attrs.variant),
          html,
        );
      }
      return html;
    },
  });
}

/**
 * Hoist a bar into the collector (body-fragment path) or return it to render
 * in place (full documents, and the "under" variant, which belongs under the
 * card).
 */
function hoistOrInline(
  collector: Collector | undefined,
  position: BarPosition,
  variant: BarVariant,
  html: string,
): string {
  if (!collector?.hoist || variant === "under" || !html) return html;
  if (position === "top") collector.topBar += html;
  else collector.bottomBar += html;
  return "";
}

function getEngine(): Liquid {
  if (!engineInstance) {
    engineInstance = new Liquid({
      cache: true,
      strictVariables: false,
      strictFilters: false,
    });
    registerSlotTag(engineInstance, "auth0");
    registerSlotTag(engineInstance, "authhero");
  }
  return engineInstance;
}

/** Add an item to the bar in its zone; returns "" so it renders nowhere else. */
function barItem(
  bar: BarScope,
  attrs: Record<string, string>,
  defaultZone: BarZone,
  html: string,
): string {
  if (html)
    bar.items.push({ zone: parseZone(attrs.zone) ?? defaultZone, html });
  return "";
}

function buildSlotFragments(
  opts: TemplateSlotOptions & {
    screenId: string;
    widgetContainerStyle?: string;
  },
): Record<string, SlotFactory> {
  const labels = resolveChromeLabels(opts.language);
  const languages = buildLanguageOptions(opts.availableLanguages, {
    currentUrl: opts.currentUrl,
  });
  const legalBase = {
    termsAndConditionsUrl: opts.termsAndConditionsUrl,
    privacyUrl: opts.privacyUrl,
  };
  const nextId = (collector?: Collector) =>
    collector ? `t${++collector.ids}` : "t";
  const languageMenu = (collector?: Collector) =>
    languages
      ? renderLanguageMenu({
          language: opts.language,
          languages,
          labels: labels.languageMenu,
          id: nextId(collector),
        })
      : "";

  return {
    "auth0:widget": ({ attrs }) => {
      const surface = attrs.surface?.toLowerCase() === "none" ? "none" : "";
      const inside =
        attrs["powered-by"]?.toLowerCase() === "inside" && opts.poweredBy
          ? renderPoweredBy(opts.poweredBy)
          : "";
      const styleAttr = opts.widgetContainerStyle
        ? ` style="${opts.widgetContainerStyle}"`
        : "";
      return (
        `<div class="widget-container" data-authhero-widget-container data-screen="${escapeAttr(opts.screenId)}"` +
        (surface ? ` data-surface="none"` : "") +
        (inside ? ` data-powered-by="inside"` : "") +
        `${styleAttr}>${opts.widgetHtml}` +
        (inside ? `<div class="ah-card-foot">${inside}</div>` : "") +
        `</div>`
      );
    },
    // Auth0-compatibility: in a full-document template this expands to the
    // head essentials (page CSS, fonts, widget script, dark-mode runtime).
    // Empty on the body-fragment path, where the shell owns the <head>.
    "auth0:head": () => opts.headHtml ?? "",
    "authhero:logo": ({ attrs, bar }) =>
      bar
        ? barItem(
            bar,
            attrs,
            "start",
            renderBarLogo({
              logoUrl: opts.logoUrl,
              logoUrlDark: opts.logoUrlDark,
              clientName: opts.clientName,
            }),
          )
        : renderLogoChip({
            logoUrl: opts.logoUrl,
            logoUrlDark: opts.logoUrlDark,
            clientName: opts.clientName,
            variant: parseSlotStyle(attrs),
          }),
    "authhero:settings": ({ attrs, bar, collector }) =>
      bar
        ? barItem(
            bar,
            attrs,
            "end",
            renderBarControls({
              darkMode: opts.darkMode,
              darkModeToggle: opts.darkModeToggle,
              language: opts.language,
              languages,
              themeLabels: labels.theme,
              languageLabels: labels.languageMenu,
              languageMenuId: languages ? nextId(collector) : undefined,
            }),
          )
        : renderSettingsChip({
            darkMode: opts.darkMode,
            darkModeToggle: opts.darkModeToggle,
            language: opts.language,
            languages,
            variant: parseSlotStyle(attrs),
          }),
    "authhero:dark-mode-toggle": ({ attrs, bar }) => {
      if (opts.darkModeToggle === false) return "";
      return bar
        ? barItem(
            bar,
            attrs,
            "end",
            renderThemeSwitch({
              darkMode: opts.darkMode,
              labels: labels.theme,
            }),
          )
        : renderDarkModeToggle({ darkMode: opts.darkMode });
    },
    "authhero:language-picker": ({ attrs, bar, collector }) => {
      if (bar) return barItem(bar, attrs, "end", languageMenu(collector));
      return languages
        ? renderLanguagePicker({ language: opts.language, languages })
        : "";
    },
    "authhero:powered-by": ({ attrs, bar }) => {
      if (!opts.poweredBy) return "";
      return bar
        ? barItem(bar, attrs, "center", renderPoweredBy(opts.poweredBy))
        : renderPoweredByChip({
            ...opts.poweredBy,
            variant: parseSlotStyle(attrs),
          });
    },
    "authhero:legal": ({ attrs, bar }) => {
      const variant = attrs.variant?.toLowerCase();
      if (variant === "sentence") {
        const html = renderLegalLinks({
          ...legalBase,
          termsLabel: labels.termsLongLabel,
          privacyLabel: labels.privacyLabel,
          variant: "sentence",
          sentence: labels.legalSentence,
        });
        return bar ? barItem(bar, attrs, "start", html) : html;
      }
      if (bar) {
        return barItem(
          bar,
          attrs,
          "start",
          renderLegalLinks({
            ...legalBase,
            termsLabel: labels.termsLabel,
            privacyLabel: labels.privacyLabel,
            label: labels.legalLabel,
          }),
        );
      }
      return renderLegalChip({
        ...legalBase,
        termsLabel: labels.termsLabel,
        privacyLabel: labels.privacyLabel,
        variant: parseSlotStyle(attrs),
      });
    },
    // The default footer bar. `auth0:footer` is an AuthHero addition (Auth0
    // has no footer tag). In a full document it renders nothing, as an
    // unknown tag did before it existed, so documents that already carry it
    // keep their layout.
    "authhero:footer": ({ attrs }) => footer(attrs),
    "auth0:footer": ({ attrs, collector }) =>
      collector?.hoist ? footer(attrs) : "",
  };

  function footer(attrs: Record<string, string>): string {
    return renderFooterBar({
      darkMode: opts.darkMode,
      darkModeToggle: opts.darkModeToggle,
      language: opts.language,
      languages,
      ...legalBase,
      termsLabel: labels.termsLabel,
      privacyLabel: labels.privacyLabel,
      legalLabel: labels.legalLabel,
      poweredBy: opts.poweredBy,
      variant: parseBarVariant(attrs.variant),
      themeLabels: labels.theme,
      languageLabels: labels.languageMenu,
    });
  }
}

/** Strips HTML comments so commented-out markup isn't mistaken for live tags. */
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;

/** True when `body` mounts the widget in any valid Liquid spelling. */
export function templateMountsWidget(body: string): boolean {
  // A widget tag inside an HTML comment (`<!-- {%- auth0:widget -%} -->`)
  // renders its output wrapped in a comment, so it never displays. Don't count
  // it as a valid mount.
  return WIDGET_TAG_RE.test(body.replace(HTML_COMMENT_RE, ""));
}

/**
 * True when the template is a full HTML document (Auth0-style) rather than a
 * body fragment. Full documents own their own `<html>`/`<head>`/`<body>` and
 * are rendered as the whole page, with `{%- auth0:head -%}` injecting the head
 * essentials. Body fragments are wrapped in AuthHero's fixed page shell.
 */
export function templateIsFullDocument(body: string): boolean {
  // Only treat the template as a full document when `<html>` (optionally
  // preceded by a doctype) is at the very start — otherwise a fragment that
  // merely contains literal `<html` text elsewhere would be misclassified.
  return /^\s*(?:<!doctype[^>]*>\s*)?<html[\s>]/i.test(body);
}

/**
 * Validate a tenant template before storing it: it must mount the widget and
 * must be syntactically valid Liquid (so a save can't break the login page).
 */
export function validateUniversalLoginTemplate(
  body: string,
): { valid: true } | { valid: false; error: string } {
  if (!templateMountsWidget(body)) {
    return {
      valid: false,
      error: `Template must contain the ${REQUIRED_SLOT} tag`,
    };
  }
  try {
    getEngine().parse(body);
  } catch (err) {
    return {
      valid: false,
      error: `Template is not valid Liquid: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
  return { valid: true };
}

/** The pieces of a rendered body-fragment template. */
export type RenderedTemplateParts = {
  /** Markup for the `.ah-page` column (bars hoisted out). */
  body: string;
  /** Hoisted `position="top"` bars. */
  topBar: string;
  /** Hoisted `position="bottom"` bars and footer tags. */
  bottomBar: string;
};

type RenderOptions = TemplateSlotOptions & {
  screenId: string;
  widgetContainerStyle?: string;
};

async function renderWithCollector(
  template: string,
  opts: RenderOptions,
  hoist: boolean,
): Promise<RenderedTemplateParts> {
  const fragments = buildSlotFragments(opts);
  const pageBackground = opts.theme?.page_background;
  const newCollector = (): Collector => ({
    hoist,
    topBar: "",
    bottomBar: "",
    ids: 0,
  });
  const scopeWith = (collector: Collector) => ({
    [SLOTS_KEY]: fragments,
    [COLLECTOR_KEY]: collector,
    branding: opts.branding ?? undefined,
    theme: opts.theme ?? undefined,
    client: { name: opts.clientName },
    prompt: { screen: { name: opts.screenId } },
    locale: opts.language,
    // Page context for conditional layout — e.g. choosing chrome based on
    // whether a background image is present.
    page: {
      has_background_image: Boolean(pageBackground?.background_image_url),
      dark_mode: opts.darkMode,
      dark_mode_toggle: opts.darkModeToggle !== false,
      logo_position: pageBackground?.logo_placement ?? "widget",
      layout: pageBackground?.page_layout ?? "center",
    },
  });
  const run = async (source: string): Promise<RenderedTemplateParts> => {
    const collector = newCollector();
    const body = await engine.parseAndRender(source, scopeWith(collector));
    return {
      body,
      topBar: collector.topBar,
      bottomBar: collector.bottomBar,
    };
  };

  const engine = getEngine();
  try {
    return await run(template);
  } catch (err) {
    console.error("Universal login template render failed:", err);
    try {
      return await run(DEFAULT_UNIVERSAL_LOGIN_TEMPLATE);
    } catch {
      return {
        body: fragments["auth0:widget"]?.({ attrs: {} }) ?? "",
        topBar: "",
        bottomBar: "",
      };
    }
  }
}

/**
 * Render a body-fragment template, returning the column markup and the
 * hoisted bars separately so the page shell can place the bars outside
 * `.ah-page`, edge to edge. Falls back to the known-good default template
 * (and finally to the bare widget) if rendering throws, so a malformed
 * template can never take the login page down.
 */
export async function renderUniversalLoginTemplate(
  template: string,
  opts: RenderOptions,
): Promise<RenderedTemplateParts> {
  return renderWithCollector(template, opts, true);
}

/**
 * Render a tenant template to a single HTML string, expanding slot tags and
 * Liquid variables, with bars in place. Used for full-document templates,
 * which own their layout. Same fallbacks as
 * {@link renderUniversalLoginTemplate}.
 */
export async function applyUniversalLoginTemplate(
  template: string,
  opts: RenderOptions,
): Promise<string> {
  return (await renderWithCollector(template, opts, false)).body;
}
