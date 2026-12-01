/**
 * Phone chrome for the u2 login page.
 *
 * Below 480px the floating corner chips have nowhere to go — the widget fills
 * the screen, so a fixed pill either covers the form or gets dropped. They
 * used to be dropped: terms and the trust mark simply vanished on phones and
 * the settings chip sat on top of the card. They're now replaced by a footer
 * bar carrying the same content.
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
};

const TERMS = "https://example.com/terms";
const POWERED_BY = {
  url: "https://authhero.com/trust.svg",
  href: "https://authhero.com",
  alt: "Powered by AuthHero",
  height: 14,
};

/** Extract the <=480px blocks from the page's inline stylesheet. */
function mobileCss(html: string): string {
  const blocks: string[] = [];
  const re = /@media\s*\(max-width:\s*480px\)\s*\{/g;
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

  it("emits light and dark images in both the chip and the footer", async () => {
    const html = await render({
      termsAndConditionsUrl: TERMS,
      poweredByLogo: { ...POWERED_BY, darkUrl: DARK },
    });
    const chip = html.slice(
      html.indexOf('<div class="ah-chip ah-chip-trust'),
      html.indexOf("</div>", html.indexOf('<div class="ah-chip ah-chip-trust')),
    );
    const footer = html.slice(
      html.indexOf('<footer class="ah-footer"'),
      html.indexOf("</footer>"),
    );
    for (const part of [chip, footer]) {
      expect(part).toContain(
        `class="ah-trust-img ah-trust-img--light" src="${POWERED_BY.url}"`,
      );
      expect(part).toContain(
        `class="ah-trust-img ah-trust-img--dark" src="${DARK}"`,
      );
    }
  });

  it("hides the dark image by default and swaps under the dark scheme", async () => {
    const css = pageCss(
      await render({ poweredByLogo: { ...POWERED_BY, darkUrl: DARK } }),
    );
    expect(css).toMatch(
      /\.ah-chip-trust \.ah-trust-img--dark,\s*\.ah-footer-trust \.ah-trust-img--dark \{ display: none; \}/,
    );
    expect(css).toContain(
      "html.ah-dark-mode .ah-trust-img--light { display: none; }",
    );
    expect(css).toContain(
      "html:not(.ah-light-mode) .ah-chip-trust .ah-trust-img--dark",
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

describe("u2 page — phone chrome", () => {
  it("renders a footer carrying terms, trust mark and controls", async () => {
    const html = await render({
      termsAndConditionsUrl: TERMS,
      poweredByLogo: POWERED_BY,
      availableLanguages: ["en", "sv"],
    });
    const footer = html.slice(
      html.indexOf('<footer class="ah-footer"'),
      html.indexOf("</footer>") + 9,
    );
    expect(footer).toContain(TERMS);
    expect(footer).toContain("ah-footer-trust");
    expect(footer).toContain("Toggle dark mode");
    expect(footer).toContain('<select aria-label="Language"');
  });

  it("swaps the corner chips for the footer under 480px", async () => {
    const css = mobileCss(await render({ termsAndConditionsUrl: TERMS }));
    expect(css).toMatch(/\.ah-chip,\s*\.ah-chip-legal\s*\{\s*display:\s*none/);
    expect(css).toMatch(/\.ah-footer\s*\{\s*display:\s*flex/);
  });

  it("stretches the body's children so a wrapped widget still fills the screen", async () => {
    // Regression: the phone rules widen the card with `width: 100%`, and a
    // percentage needs a definite containing block. Body is a row flex box,
    // whose items are content-sized — so the 100% only resolves when the
    // widget's container IS the flex item, as it is in the default template.
    // A custom template that wraps the widget in its own element (a <main>,
    // say) puts a content-sized box in between, the percentage turns cyclic,
    // and the card shrink-to-fits to its min-content width — 243px of a
    // 375px phone, narrower than the 320px floor it used to hold.
    //
    // Switching to a column flex box makes the cross axis horizontal, where
    // align-items: stretch gives every in-flow wrapper the body's width.
    const css = mobileCss(await render({ termsAndConditionsUrl: TERMS }));
    const body = css.slice(css.indexOf("body {"));
    expect(body).toMatch(/flex-direction:\s*column/);
    expect(body).toMatch(/align-items:\s*stretch/);
  });

  it("keeps the footer hidden above the breakpoint", async () => {
    const css = pageCss(await render({ termsAndConditionsUrl: TERMS }));
    // The base rule hides it; only the mobile block reveals it.
    const base = css.slice(css.indexOf(".ah-footer {"));
    expect(base.slice(0, 200)).toMatch(/display:\s*none/);
  });

  it("reserves room so a tall form can't scroll under the footer", async () => {
    const css = mobileCss(await render({ termsAndConditionsUrl: TERMS }));
    expect(css).toMatch(/authhero-widget\s*\{\s*padding-bottom:/);
  });

  it("keeps the footer for the dark-mode toggle alone", async () => {
    // No terms, no trust mark and a single language, so the footer carries
    // nothing but the toggle — and still has to render. The phone layout
    // hides the corner settings chip, so this is the only way left to switch
    // theme on a device.
    const html = await render();
    expect(html).toContain('<footer class="ah-footer"');
    const footer = html.slice(
      html.indexOf('<footer class="ah-footer"'),
      html.indexOf("</footer>") + 9,
    );
    expect(footer).toContain("Toggle dark mode");
    expect(footer).not.toContain('<select aria-label="Language"');
    expect(footer).not.toContain("ah-footer-trust");
  });

  it("still emits the corner chips for wide viewports", async () => {
    const html = await render({
      termsAndConditionsUrl: TERMS,
      poweredByLogo: POWERED_BY,
    });
    expect(html).toContain("ah-chip-settings");
    expect(html).toContain("ah-chip-legal");
    expect(html).toContain("ah-chip-trust");
  });

  it("omits the language picker for a single language", async () => {
    const html = await render({
      termsAndConditionsUrl: TERMS,
      availableLanguages: ["en"],
    });
    expect(html).not.toContain('<select aria-label="Language"');
  });
});
