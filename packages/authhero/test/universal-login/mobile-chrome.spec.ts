/**
 * Page chrome for the u2 login page: the footer bar.
 *
 * The default page renders one footer bar at every width — legal links at the
 * start, the trust mark in the centre, theme and language at the end. On a
 * phone it stacks centred. (It replaced the floating corner chips and the
 * separate phone-only footer.)
 *
 * The chrome itself lives in @authhero/widget/page-chrome so the widget demo
 * renders the identical markup; these tests pin the authhero side of that
 * contract.
 */
import { describe, expect, it } from "vitest";
import { renderWidgetPageResponse } from "../../src/routes/universal-login/u2-widget-page";
import { buildPreviewScreen } from "../../src/routes/management-api/branding-preview";

const branding = {
  logo_url: "https://authhero.com/logo.png",
  colors: { primary: "#6366f1", page_background: "#0f172a" },
  // Dark mode on, so the footer carries the theme switch.
  dark_mode: "auto",
};

const TERMS = "https://example.com/terms";
const POWERED_BY = {
  url: "https://authhero.com/trust.svg",
  href: "https://authhero.com",
  alt: "Powered by AuthHero",
  height: 14,
};

/** Extract the `@media (max-width: <px>px)` blocks from the page CSS. */
function mobileCss(html: string, px = 480): string {
  const blocks: string[] = [];
  const re = new RegExp(`@media\\s*\\(max-width:\\s*${px}px\\)\\s*\\{`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < html.length && depth > 0; i++) {
      if (html[i] === "{") depth++;
      else if (html[i] === "}") depth--;
    }
    blocks.push(html.slice(m.index, i));
  }
  return blocks.join("\n");
}

/** The page's own stylesheet, excluding the widget's inlined shadow CSS. */
function pageCss(html: string): string {
  const start = html.indexOf("<style>");
  const end = html.indexOf("</style>", start);
  return start === -1 ? "" : html.slice(start, end);
}

async function render(
  opts: {
    termsAndConditionsUrl?: string;
    poweredByLogo?: typeof POWERED_BY & { darkUrl?: string };
    availableLanguages?: string[];
    customTemplateBody?: string;
    themeWidget?: Record<string, unknown>;
  } = {},
) {
  const { themeWidget, ...rest } = opts;
  const screen = buildPreviewScreen("login");
  const theme = {
    colors: { primary_button: "#6366f1", widget_background: "#ffffff" },
    page_background: { background_color: "#0f172a", page_layout: "center" },
    ...(themeWidget ? { widget: themeWidget } : {}),
  };
  const ctx = {
    html: (doc: unknown) => doc,
    req: { header: () => undefined, raw: { headers: new Headers() } },
    env: {},
    var: {},
  };
  const rendered: unknown = await renderWidgetPageResponse(ctx as never, {
    screenId: screen.name,
    screenJson: JSON.stringify(screen),
    brandingJson: JSON.stringify(branding),
    themeJson: JSON.stringify(theme),
    state: "preview",
    authParamsJson: JSON.stringify({ client_id: "preview" }),
    branding: branding as never,
    theme: theme as never,
    clientName: "Acme Inc",
    ...rest,
  });
  return typeof rendered === "string" ? rendered : String(rendered);
}

describe("u2 page — powered-by logo", () => {
  const DARK = "https://authhero.com/trust-dark.svg";

  it("renders a single image when no dark variant is configured", async () => {
    const html = await render({ poweredByLogo: POWERED_BY });
    expect(html).not.toContain(`class="ah-trust-img ah-trust-img--dark"`);
    expect(html).not.toContain(DARK);
  });

  it("emits light and dark images in the footer", async () => {
    const html = await render({
      termsAndConditionsUrl: TERMS,
      poweredByLogo: { ...POWERED_BY, darkUrl: DARK },
    });
    const footer = footerBar(html);
    expect(footer).toContain('<span class="ah-powered">');
    expect(footer).toContain(
      `class="ah-trust-img ah-trust-img--light" src="${POWERED_BY.url}"`,
    );
    expect(footer).toContain(
      `class="ah-trust-img ah-trust-img--dark" src="${DARK}"`,
    );
  });

  it("hides the dark image by default and swaps under the dark scheme", async () => {
    const css = pageCss(
      await render({ poweredByLogo: { ...POWERED_BY, darkUrl: DARK } }),
    );
    expect(css).toContain(
      ".ah-trust-img.ah-trust-img--dark { display: var(--ah-trust-dark, none); }",
    );
    expect(css).toContain(
      "html.ah-dark-mode .ah-trust-img.ah-trust-img--light { display: var(--ah-trust-light, none); }",
    );
    expect(css).toContain(
      "html:not(.ah-light-mode) .ah-trust-img.ah-trust-img--dark",
    );
  });

  it("hides the dark image inside containers that style their images", async () => {
    // Two classes beat `.ah-powered img` / `.ah-chip-trust img`, which set
    // `display: block`; the dark scheme's flip is more specific still.
    const css = pageCss(
      await render({ poweredByLogo: { ...POWERED_BY, darkUrl: DARK } }),
    );
    expect(css).not.toContain(".ah-powered .ah-trust-img--dark");
    expect(css).not.toContain(".ah-chip-trust .ah-trust-img--dark");
    expect(css).toContain(
      ".ah-trust-img.ah-trust-img--dark { display: var(--ah-trust-dark, none); }",
    );
  });

  it("falls back to the light image when darkUrl is unsafe", async () => {
    const html = await render({
      poweredByLogo: { ...POWERED_BY, darkUrl: "javascript:alert(1)" },
    });
    expect(html).not.toContain(`class="ah-trust-img ah-trust-img--dark"`);
    expect(html).not.toContain("javascript:alert");
    expect(html).toContain(POWERED_BY.url);
  });
});

describe("u2 page — custom template logo slot", () => {
  const TEMPLATE = "{%- auth0:widget -%}{%- authhero:logo -%}";
  const THEME_LOGO = "https://authhero.com/theme-logo.png";
  const THEME_LOGO_DARK = "https://authhero.com/theme-logo-dark.png";

  function logoChip(html: string): string {
    const start = html.indexOf('<div class="ah-chip ah-chip-logo');
    return html.slice(start, html.indexOf("</div>", start));
  }

  it("uses the theme logo and its dark variant, like the default layout", async () => {
    const html = await render({
      customTemplateBody: TEMPLATE,
      themeWidget: { logo_url: THEME_LOGO, logo_url_dark: THEME_LOGO_DARK },
    });
    const chip = logoChip(html);
    expect(chip).toContain(
      `class="ah-logo-img ah-logo-img--light" src="${THEME_LOGO}"`,
    );
    expect(chip).toContain(
      `class="ah-logo-img ah-logo-img--dark" src="${THEME_LOGO_DARK}"`,
    );
    expect(chip).not.toContain(branding.logo_url);
  });

  it("falls back to the branding logo without a dark variant", async () => {
    const chip = logoChip(await render({ customTemplateBody: TEMPLATE }));
    expect(chip).toContain(`<img src="${branding.logo_url}"`);
    expect(chip).not.toContain("ah-logo-img--dark");
  });
});

describe("u2 page — footer bar", () => {
  it("renders one footer carrying legal links, trust mark and controls", async () => {
    const html = await render({
      termsAndConditionsUrl: TERMS,
      poweredByLogo: POWERED_BY,
      availableLanguages: ["en", "sv"],
    });
    expect(html.split('<footer class="ah-bar').length - 1).toBe(1);
    const footer = footerBar(html);
    expect(footer).toContain('class="ah-bar ah-bar--bottom ah-bar--bar"');
    expect(zone(footer, "start")).toContain(TERMS);
    expect(zone(footer, "center")).toContain("ah-powered");
    expect(zone(footer, "end")).toContain('class="ah-theme"');
    expect(zone(footer, "end")).toContain('class="ah-lang-btn"');
  });

  it("renders no corner chips and no separate phone footer", async () => {
    const html = await render({
      termsAndConditionsUrl: TERMS,
      poweredByLogo: POWERED_BY,
      availableLanguages: ["en", "sv"],
    });
    const body = html.slice(html.indexOf("<body"));
    expect(body).not.toContain('<div class="ah-chip');
    expect(body).not.toContain('<footer class="ah-footer"');
  });

  it("places the bars around the page column in a column body", async () => {
    const html = await render({ termsAndConditionsUrl: TERMS });
    expect(html).toContain('<body class="ah-body">');
    const body = html.slice(html.indexOf('<body class="ah-body">'));
    expect(body.indexOf('<div class="ah-page"')).toBeLessThan(
      body.indexOf('<footer class="ah-bar'),
    );
    expect(pageCss(html)).toMatch(
      /body\.ah-body\s*\{[^}]*flex-direction:\s*column/,
    );
  });

  it("stacks the footer centred on a phone", async () => {
    const css = mobileCss(await render({ termsAndConditionsUrl: TERMS }), 640);
    expect(css).toMatch(
      /\.ah-bar--bottom \.ah-bar__inner,[\s\S]*?flex-direction:\s*column/,
    );
  });

  it("does not move the page column at the old 767px breakpoint", async () => {
    const css = pageCss(await render({ termsAndConditionsUrl: TERMS }));
    const at767 = mobileCss(css, 767);
    expect(at767).not.toMatch(/\.ah-page\s*\{[^}]*justify-content/);
  });

  it("stretches the body's children so a wrapped widget still fills the screen", async () => {
    // Regression: a custom template that wraps the widget in its own
    // element must still give it the full phone width. The legacy body
    // (no .ah-body) switches to a stretched column on a phone.
    const css = mobileCss(await render({ termsAndConditionsUrl: TERMS }));
    const body = css.slice(css.indexOf("body {"));
    expect(body).toMatch(/flex-direction:\s*column/);
    expect(body).toMatch(/align-items:\s*stretch/);
  });

  it("keeps the footer for the theme switch alone", async () => {
    // No terms, no trust mark and a single language: the footer carries
    // nothing but the theme switch, and still has to render.
    const footer = footerBar(await render());
    expect(footer).toContain('class="ah-theme"');
    expect(footer).not.toContain("ah-lang-btn");
    expect(footer).not.toContain("ah-powered");
  });

  it("hides the widget's own logo when a bar shows the logo", async () => {
    const css = pageCss(await render());
    expect(css).toContain(
      "body:has(.ah-bar .ah-bar-logo) authhero-widget::part(logo-wrapper) { display: none; }",
    );
  });

  it("omits the language picker for a single language", async () => {
    const html = await render({
      termsAndConditionsUrl: TERMS,
      availableLanguages: ["en"],
    });
    expect(html).not.toContain('class="ah-lang-btn"');
  });
});

/** The footer bar's markup. */
function footerBar(html: string): string {
  const start = html.indexOf('<footer class="ah-bar');
  if (start < 0) return "";
  return html.slice(start, html.indexOf("</footer>", start) + 9);
}

/** One zone of a bar (the markup up to the next zone or the bar's end). */
function zone(bar: string, name: "start" | "center" | "end"): string {
  const start = bar.indexOf(`ah-bar__zone--${name}`);
  if (start < 0) return "";
  const next = bar.indexOf("ah-bar__zone--", start + 15);
  return bar.slice(start, next < 0 ? undefined : next);
}
