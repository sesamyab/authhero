import { describe, it, expect } from "vitest";
import {
  applyUniversalLoginTemplate,
  renderUniversalLoginTemplate,
  validateUniversalLoginTemplate,
  templateMountsWidget,
  templateIsFullDocument,
  DEFAULT_UNIVERSAL_LOGIN_TEMPLATE,
  REQUIRED_SLOT,
  type TemplateSlotOptions,
} from "../../src/routes/universal-login/universal-login-template";

const baseOpts: TemplateSlotOptions & {
  screenId: string;
  widgetContainerStyle?: string;
} = {
  widgetHtml: "<!--WIDGET-->",
  screenId: "login-id",
  clientName: "Acme",
  darkMode: "auto",
  logoUrl: "https://cdn.example.com/logo.png",
  language: "en",
  availableLanguages: ["en", "sv"],
  poweredBy: { url: "https://cdn.example.com/trust.png", height: 18 },
  termsAndConditionsUrl: "https://example.com/terms",
  branding: {
    logo_url: "https://cdn.example.com/logo.png",
    colors: { primary: "#ff0000" },
  },
};

describe("applyUniversalLoginTemplate (Liquid)", () => {
  it("renders the default template: widget and a footer bar", async () => {
    const html = await applyUniversalLoginTemplate(
      DEFAULT_UNIVERSAL_LOGIN_TEMPLATE,
      baseOpts,
    );
    expect(html).toContain("data-authhero-widget-container");
    expect(html).toContain("<!--WIDGET-->");
    expect(html).toContain('<footer class="ah-bar ah-bar--bottom ah-bar--bar"');
    // No header without the deprecated chip placement, and no corner chips.
    expect(html).not.toContain("<header");
    expect(html).not.toContain('data-ah-slot="top-left"');
  });

  it("is backward compatible with the old flat token template", async () => {
    const legacy = `${REQUIRED_SLOT}\n{%- authhero:logo -%}\n{%- authhero:legal -%}`;
    const html = await applyUniversalLoginTemplate(legacy, baseOpts);
    expect(html).toContain("data-authhero-widget-container");
    expect(html).toContain('data-ah-slot="top-left"');
    expect(html).toContain('data-ah-slot="bottom-right"');
    // settings/powered-by omitted → not present
    expect(html).not.toContain('data-ah-slot="top-right"');
  });

  it("expands Liquid variables", async () => {
    const html = await applyUniversalLoginTemplate(
      `<span id="v">{{ branding.logo_url }}</span>${REQUIRED_SLOT}`,
      baseOpts,
    );
    expect(html).toContain(
      '<span id="v">https://cdn.example.com/logo.png</span>',
    );
  });

  it("supports control flow around slots", async () => {
    const tpl = `{% if branding.colors.primary %}<b>themed</b>{% endif %}${REQUIRED_SLOT}`;
    const html = await applyUniversalLoginTemplate(tpl, baseOpts);
    expect(html).toContain("<b>themed</b>");
    expect(html).toContain("data-authhero-widget-container");
  });

  it("applies the chip style argument (plain/pill)", async () => {
    const plain = await applyUniversalLoginTemplate(
      `${REQUIRED_SLOT}{%- authhero:legal style="plain" -%}`,
      baseOpts,
    );
    expect(plain).toContain("ah-chip-legal ah-chip--plain");

    const pill = await applyUniversalLoginTemplate(
      `${REQUIRED_SLOT}{%- authhero:powered-by style="pill" -%}`,
      baseOpts,
    );
    expect(pill).toContain("ah-chip--pill");

    // No style arg → no modifier class (auto/default behavior).
    const auto = await applyUniversalLoginTemplate(
      `${REQUIRED_SLOT}{%- authhero:legal -%}`,
      baseOpts,
    );
    expect(auto).toContain('class="ah-chip-legal"');
    expect(auto).not.toContain("ah-chip--");
  });

  it("exposes the page context for conditional layout", async () => {
    const withImage = await applyUniversalLoginTemplate(
      `{% if page.has_background_image %}HAS_BG{% else %}NO_BG{% endif %}${REQUIRED_SLOT}`,
      {
        ...baseOpts,
        theme: {
          page_background: {
            background_image_url: "https://cdn.example.com/bg.jpg",
          },
        },
      },
    );
    expect(withImage).toContain("HAS_BG");

    const withoutImage = await applyUniversalLoginTemplate(
      `{% if page.has_background_image %}HAS_BG{% else %}NO_BG{% endif %}${REQUIRED_SLOT}`,
      baseOpts,
    );
    expect(withoutImage).toContain("NO_BG");
  });

  it("renders unknown slots as empty", async () => {
    const html = await applyUniversalLoginTemplate(
      `${REQUIRED_SLOT}{%- authhero:does-not-exist -%}DONE`,
      baseOpts,
    );
    expect(html).toContain("DONE");
    expect(html).toContain("data-authhero-widget-container");
  });

  it("falls back to a working body when the template is malformed", async () => {
    // Unclosed tag — Liquid parse throws, fallback to default template.
    const html = await applyUniversalLoginTemplate(
      `{% if branding %}${REQUIRED_SLOT}`,
      baseOpts,
    );
    expect(html).toContain("data-authhero-widget-container");
  });
});

describe("auth0:head (full-document compatibility)", () => {
  it("emits the provided head essentials", async () => {
    const html = await applyUniversalLoginTemplate(
      `<!DOCTYPE html><html><head>{%- auth0:head -%}</head><body>${REQUIRED_SLOT}</body></html>`,
      { ...baseOpts, headHtml: "<style>/*HEAD*/</style>" },
    );
    expect(html).toContain("<style>/*HEAD*/</style>");
    expect(html).toContain("data-authhero-widget-container");
  });

  it("renders empty when no head essentials are supplied (fragment path)", async () => {
    const html = await applyUniversalLoginTemplate(
      `{%- auth0:head -%}${REQUIRED_SLOT}`,
      baseOpts,
    );
    expect(html).not.toContain("auth0:head");
    expect(html).toContain("data-authhero-widget-container");
  });
});

describe("buildHeadEssentials (full-document page layout)", () => {
  it("emits a centered body layout so a default Auth0 template isn't unstyled", async () => {
    const { buildHeadEssentials } =
      await import("../../src/routes/universal-login/u2-widget-page");
    const head = buildHeadEssentials({
      clientName: "Acme",
      branding: { colors: { page_background: "#101010" } },
      theme: { page_background: { background_color: "#222" } },
    });
    // The full-document path owns <body>, so the centering/background that the
    // fragment path applies inline must be present in the injected page CSS.
    expect(head).toContain("min-height: 100vh");
    expect(head).toContain("display: flex");
    expect(head).toContain("justify-content: center");
    expect(head).toContain("#222");
  });
});

describe("templateIsFullDocument", () => {
  it("detects a full HTML document vs a body fragment", () => {
    expect(
      templateIsFullDocument(
        `<!DOCTYPE html><html><head></head><body>${REQUIRED_SLOT}</body></html>`,
      ),
    ).toBe(true);
    expect(templateIsFullDocument(REQUIRED_SLOT)).toBe(false);
    expect(
      templateIsFullDocument(`<div class="x">${REQUIRED_SLOT}</div>`),
    ).toBe(false);
  });
});

describe("validateUniversalLoginTemplate", () => {
  it("accepts the default template", () => {
    expect(
      validateUniversalLoginTemplate(DEFAULT_UNIVERSAL_LOGIN_TEMPLATE).valid,
    ).toBe(true);
  });

  it("accepts the widget tag without whitespace-trim dashes", () => {
    expect(validateUniversalLoginTemplate("{% auth0:widget %}").valid).toBe(
      true,
    );
  });

  it("rejects a template missing the widget", () => {
    const result = validateUniversalLoginTemplate("<div>no widget</div>");
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.error).toMatch(/widget/i);
  });

  it("rejects malformed Liquid", () => {
    const result = validateUniversalLoginTemplate(`{% if x %}${REQUIRED_SLOT}`);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.error).toMatch(/liquid/i);
  });
});

describe("templateMountsWidget", () => {
  it("matches every valid spelling of the widget tag", () => {
    expect(templateMountsWidget("{%- auth0:widget -%}")).toBe(true);
    expect(templateMountsWidget("{% auth0:widget %}")).toBe(true);
    expect(templateMountsWidget("{%-auth0:widget-%}")).toBe(true);
    expect(templateMountsWidget("{% auth0 : widget %}")).toBe(true);
    expect(templateMountsWidget("no widget here")).toBe(false);
  });
});

/** One zone of a bar (the markup up to the next zone or the bar's end). */
function zone(html: string, name: "start" | "center" | "end"): string {
  const start = html.indexOf(`ah-bar__zone--${name}`);
  if (start < 0) return "";
  const next = html.indexOf("ah-bar__zone--", start + 15);
  return html.slice(start, next < 0 ? undefined : next);
}

describe("authhero:bar", () => {
  it("puts each element in its default zone, whatever the order", async () => {
    const html = await applyUniversalLoginTemplate(
      `{% auth0:widget %}
{% authhero:bar position="bottom" %}
  {% authhero:language-picker %}
  {% authhero:dark-mode-toggle %}
  {% authhero:powered-by %}
  {% authhero:legal %}
{% endauthhero:bar %}`,
      baseOpts,
    );
    expect(zone(html, "start")).toContain('class="ah-legal ah-legal--links"');
    expect(zone(html, "center")).toContain('class="ah-powered"');
    expect(zone(html, "end")).toContain('class="ah-theme"');
    expect(zone(html, "end")).toContain('class="ah-lang-btn"');
  });

  it("lets zone= override the default zone", async () => {
    const html = await applyUniversalLoginTemplate(
      `{% auth0:widget %}{% authhero:bar position="top" %}{% authhero:logo zone="center" %}{% endauthhero:bar %}`,
      baseOpts,
    );
    expect(zone(html, "center")).toContain('class="ah-bar-logo"');
    expect(zone(html, "start")).not.toContain("ah-bar-logo");
  });

  it("puts free HTML in the start zone", async () => {
    const html = await applyUniversalLoginTemplate(
      `{% auth0:widget %}{% authhero:bar position="top" %}<a href="/help">Help</a>{% endauthhero:bar %}`,
      baseOpts,
    );
    expect(zone(html, "start")).toContain('<a href="/help">Help</a>');
  });

  it("renders the variant and position as classes", async () => {
    const html = await applyUniversalLoginTemplate(
      `{% auth0:widget %}{% authhero:bar position="top" variant="band" %}{% authhero:logo %}{% endauthhero:bar %}`,
      baseOpts,
    );
    expect(html).toContain('<header class="ah-bar ah-bar--top ah-bar--band"');
  });

  it("renders nothing for an empty bar", async () => {
    const html = await applyUniversalLoginTemplate(
      `{% auth0:widget %}{% authhero:bar position="top" %}{% endauthhero:bar %}`,
      baseOpts,
    );
    expect(html).not.toContain("ah-bar");
  });

  it("hoists bars out of a body fragment", async () => {
    const parts = await renderUniversalLoginTemplate(
      `{% authhero:bar position="top" %}{% authhero:logo %}{% endauthhero:bar %}
{% auth0:widget %}
{% authhero:bar position="bottom" %}{% authhero:legal %}{% endauthhero:bar %}`,
      baseOpts,
    );
    expect(parts.topBar).toContain('<header class="ah-bar ah-bar--top');
    expect(parts.bottomBar).toContain('<footer class="ah-bar ah-bar--bottom');
    expect(parts.body).toContain("data-authhero-widget-container");
    expect(parts.body).not.toContain("ah-bar");
  });

  it("keeps an under bar in place, right under the card", async () => {
    const parts = await renderUniversalLoginTemplate(
      `{% auth0:widget %}{% authhero:bar position="bottom" variant="under" %}{% authhero:legal %}{% endauthhero:bar %}`,
      baseOpts,
    );
    expect(parts.bottomBar).toBe("");
    expect(parts.body).toContain("ah-bar--under");
    expect(parts.body.indexOf("data-authhero-widget-container")).toBeLessThan(
      parts.body.indexOf("ah-bar--under"),
    );
  });

  it("renders bars in place in a full document", async () => {
    const html = await applyUniversalLoginTemplate(
      `<!DOCTYPE html><html><head>{%- auth0:head -%}</head><body>{% auth0:widget %}{% authhero:bar position="bottom" %}{% authhero:legal %}{% endauthhero:bar %}</body></html>`,
      baseOpts,
    );
    expect(html).toMatch(
      /data-authhero-widget-container[\s\S]*<footer class="ah-bar/,
    );
  });

  it("builds language links from the current URL, keeping every param", async () => {
    const html = await applyUniversalLoginTemplate(
      `{% auth0:widget %}{% authhero:bar position="bottom" %}{% authhero:language-picker %}{% endauthhero:bar %}`,
      {
        ...baseOpts,
        currentUrl: "/u2/login/identifier?state=abc&ui_locales=en",
      },
    );
    expect(html).toContain(
      'href="/u2/login/identifier?state=abc&amp;ui_locales=sv"',
    );
    expect(html).toContain('hreflang="sv"');
    expect(html).toMatch(
      /<a [^>]*aria-current="true"[^>]*hreflang="en"|hreflang="en"[^>]*aria-current="true"/,
    );
  });

  it("hides the theme switch when the tenant locked the scheme", async () => {
    const html = await applyUniversalLoginTemplate(
      `{% auth0:widget %}{% authhero:bar position="bottom" %}{% authhero:legal %}{% authhero:dark-mode-toggle %}{% endauthhero:bar %}`,
      { ...baseOpts, darkModeToggle: false },
    );
    expect(html).not.toContain('class="ah-theme"');
    expect(html).toContain("ah-legal");
  });
});

describe("legacy element tags outside a bar", () => {
  it("still render the fixed corner chips", async () => {
    const html = await applyUniversalLoginTemplate(
      `{%- auth0:widget -%}{%- authhero:logo -%}{%- authhero:settings -%}{%- authhero:powered-by -%}{%- authhero:legal -%}`,
      baseOpts,
    );
    expect(html).toContain('data-ah-slot="top-left"');
    expect(html).toContain('data-ah-slot="top-right"');
    expect(html).toContain('data-ah-slot="bottom-left"');
    expect(html).toContain('data-ah-slot="bottom-right"');
    expect(html).not.toContain('class="ah-bar');
  });
});

describe("footer tags", () => {
  it.each(["auth0:footer", "authhero:footer"])(
    "{%% %s %%} renders the default footer bar, hoisted",
    async (tag) => {
      const parts = await renderUniversalLoginTemplate(
        `{% auth0:widget %}{% ${tag} %}`,
        baseOpts,
      );
      expect(parts.bottomBar).toContain('<footer class="ah-bar ah-bar--bottom');
      expect(parts.bottomBar).toContain("ah-legal");
      expect(parts.bottomBar).toContain("ah-powered");
      expect(parts.body).not.toContain("ah-bar");
    },
  );

  it('{% authhero:footer variant="under" %} stays under the card', async () => {
    const parts = await renderUniversalLoginTemplate(
      `{% auth0:widget %}{% authhero:footer variant="under" %}`,
      baseOpts,
    );
    expect(parts.bottomBar).toBe("");
    expect(parts.body).toContain("ah-bar--under");
  });

  it("{% auth0:footer %} renders nothing in a full document", async () => {
    const html = await applyUniversalLoginTemplate(
      `<!DOCTYPE html><html><head>{%- auth0:head -%}</head><body>{%- auth0:widget -%}<footer>{%- auth0:footer -%}</footer></body></html>`,
      baseOpts,
    );
    expect(html).toContain("<footer></footer>");
    expect(html).not.toContain("ah-bar");
  });
});

describe("auth0:widget attributes", () => {
  it('surface="none" drops the card', async () => {
    const html = await applyUniversalLoginTemplate(
      `{% auth0:widget surface="none" %}`,
      baseOpts,
    );
    expect(html).toContain('data-surface="none"');
  });

  it('powered-by="inside" puts the trust mark in the card', async () => {
    const html = await applyUniversalLoginTemplate(
      `{% auth0:widget powered-by="inside" %}`,
      baseOpts,
    );
    expect(html).toContain('data-powered-by="inside"');
    expect(html).toContain('class="ah-card-foot"');
    expect(html).toContain("https://cdn.example.com/trust.png");
  });
});

describe("authhero:legal variants", () => {
  it('variant="sentence" renders one sentence with both links', async () => {
    const html = await applyUniversalLoginTemplate(
      `{% auth0:widget %}{% authhero:legal variant="sentence" %}`,
      { ...baseOpts, privacyUrl: "https://example.com/privacy" },
    );
    expect(html).toContain('<p class="ah-legal ah-legal--sentence"');
    expect(html).toContain('href="https://example.com/terms"');
    expect(html).toContain('href="https://example.com/privacy"');
    expect(html).not.toContain("{terms}");
  });
});

describe("block tag validation", () => {
  it("rejects an unclosed bar", () => {
    expect(
      validateUniversalLoginTemplate(
        `{% auth0:widget %}{% authhero:bar position="top" %}{% authhero:logo %}`,
      ).valid,
    ).toBe(false);
  });

  it("rejects a mismatched end tag", () => {
    expect(
      validateUniversalLoginTemplate(
        `{% authhero:bar %}{% auth0:widget %}{% endauthhero:footer %}`,
      ).valid,
    ).toBe(false);
  });

  it("accepts every admin preset shape", () => {
    expect(
      validateUniversalLoginTemplate(
        `{% auth0:widget %}{% authhero:bar position="bottom" %}{% authhero:legal %}{% endauthhero:bar %}`,
      ),
    ).toEqual({ valid: true });
  });
});

describe("deprecated logo_placement: chip", () => {
  it("adds no header to the default template", async () => {
    const parts = await renderUniversalLoginTemplate(
      DEFAULT_UNIVERSAL_LOGIN_TEMPLATE,
      {
        ...baseOpts,
        theme: { page_background: { logo_placement: "chip" } } as never,
      },
    );
    expect(parts.topBar ?? "").toBe("");
  });
});

describe("logo in a bar", () => {
  it("renders both the light and the dark image", async () => {
    const parts = await renderUniversalLoginTemplate(
      `{% authhero:bar position="top" %}{% authhero:logo %}{% endauthhero:bar %}
{% auth0:widget %}`,
      {
        ...baseOpts,
        logoUrl: "https://example.com/logo.png",
        logoUrlDark: "https://example.com/logo-dark.png",
      },
    );
    expect(zone(parts.topBar, "start")).toContain('class="ah-bar-logo"');
    expect(parts.topBar).toContain(
      'class="ah-logo-img ah-logo-img--dark" src="https://example.com/logo-dark.png"',
    );
  });
});
