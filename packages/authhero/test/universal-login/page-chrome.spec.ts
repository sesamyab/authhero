/**
 * Unit tests for the shared page chrome renderers in
 * `@authhero/widget/page-chrome`: bars, language picker, theme switch and the
 * bar text tone.
 */
import { describe, expect, it } from "vitest";
import {
  barToneFor,
  buildPageCss,
  renderBar,
  renderLanguageMenu,
  renderLegalLinks,
  renderThemeSwitch,
  withUiLocales,
} from "@authhero/widget/page-chrome";

const langs = (n: number) =>
  ["en", "sv", "nb", "da", "fi", "cs", "it", "pl"].slice(0, n).map((v) => ({
    value: v,
    label: v.toUpperCase(),
    href: `/u2/login?state=s&ui_locales=${v}`,
  }));

describe("barToneFor", () => {
  it("uses dark text on light backgrounds and light text on dark ones", () => {
    expect(barToneFor(["#ffffff"])).toBe("dark");
    expect(barToneFor(["#0f172a"])).toBe("light");
  });

  it("picks the tone that reads on both stops of a gradient", () => {
    expect(barToneFor(["#0f172a", "#1e293b"])).toBe("light");
    expect(barToneFor(["#f8fafc", "#e2e8f0"])).toBe("dark");
  });

  it("defaults to dark text without a usable colour", () => {
    expect(barToneFor([])).toBe("dark");
    expect(barToneFor([undefined, "not-a-colour"])).toBe("dark");
  });
});

describe("withUiLocales", () => {
  it("keeps every query param and sets ui_locales", () => {
    expect(withUiLocales("/u2/login?state=abc&foo=1", "sv")).toBe(
      "/u2/login?state=abc&foo=1&ui_locales=sv",
    );
  });

  it("replaces an existing ui_locales", () => {
    expect(withUiLocales("/u2/login?ui_locales=en&state=abc", "sv")).toBe(
      "/u2/login?ui_locales=sv&state=abc",
    );
  });
});

describe("renderLanguageMenu", () => {
  it("renders nothing for fewer than two languages", () => {
    expect(renderLanguageMenu({ language: "en", languages: langs(1) })).toBe(
      "",
    );
  });

  it("renders a popover button and plain links that work without JS", () => {
    const html = renderLanguageMenu({
      language: "sv",
      languages: langs(3),
      id: "footer",
    });
    expect(html).toContain('popovertarget="ah-lang-footer"');
    expect(html).toContain('id="ah-lang-footer" popover');
    expect(html).toContain('href="/u2/login?state=s&amp;ui_locales=en"');
    expect(html).toMatch(/hreflang="sv"[^>]*aria-current="true"/);
  });

  it("has no filter field", () => {
    const html = renderLanguageMenu({ language: "en", languages: langs(12) });
    expect(html).not.toContain('type="search"');
  });
});

describe("renderThemeSwitch", () => {
  it("renders three buttons with the current preference pressed", () => {
    const html = renderThemeSwitch({ darkMode: "dark" });
    expect(html.match(/data-ah-theme="/g)).toHaveLength(3);
    expect(html).toMatch(/data-ah-theme="dark"[^>]*aria-pressed="true"/);
    expect(html).toMatch(/data-ah-theme="auto"[^>]*aria-pressed="false"/);
    // One delegated handler on the group, not one per button.
    expect(html.match(/onclick=/g)).toHaveLength(1);
  });
});

describe("renderBar", () => {
  it("renders header and footer elements with three zones", () => {
    const top = renderBar({ position: "top", start: "<b>logo</b>" });
    expect(top).toMatch(/^<header class="ah-bar ah-bar--top ah-bar--bar"/);
    expect(top).toContain(
      '<div class="ah-bar__zone ah-bar__zone--start"><b>logo</b></div>',
    );
    const bottom = renderBar({
      position: "bottom",
      variant: "under",
      end: "x",
    });
    expect(bottom).toMatch(
      /^<footer class="ah-bar ah-bar--bottom ah-bar--under"/,
    );
  });

  it("renders nothing when every zone is empty", () => {
    expect(renderBar({ position: "top" })).toBe("");
  });
});

describe("renderLegalLinks", () => {
  it("renders a sentence with both links substituted", () => {
    const html = renderLegalLinks({
      termsAndConditionsUrl: "https://e.com/t",
      termsLabel: "Terms",
      privacyUrl: "https://e.com/p",
      privacyLabel: "Privacy",
      variant: "sentence",
      sentence: "By continuing, you agree to the {terms} and {privacy}.",
    });
    expect(html).toContain('class="ah-legal ah-legal--sentence"');
    expect(html).toMatch(/agree to the <a [^>]*href="https:\/\/e\.com\/t"/);
    expect(html).not.toContain("{privacy}");
  });

  it("keeps $ patterns in a URL literal", () => {
    const html = renderLegalLinks({
      termsAndConditionsUrl: "https://e.com/t?a=$$b",
      termsLabel: "Terms",
      privacyUrl: "https://e.com/p?x=$&y",
      privacyLabel: "Privacy",
      variant: "sentence",
      sentence: "By continuing, you agree to the {terms} and {privacy}.",
    });
    expect(html).toContain('href="https://e.com/t?a=$$b"');
    expect(html).toContain('href="https://e.com/p?x=$&amp;y"');
    expect(html).not.toContain("{privacy}");
  });

  it("drops the missing link and its joining word", () => {
    const html = renderLegalLinks({
      termsAndConditionsUrl: "https://e.com/t",
      termsLabel: "Terms",
      variant: "sentence",
      sentence: "By continuing, you agree to the {terms} and {privacy}.",
    });
    expect(html).toMatch(/agree to the <a [^>]*>Terms<\/a>\.<\/p>$/);
  });
});

describe("buildPageCss language menu without the Popover API", () => {
  it("hides the menu in a rule that does not use :popover-open", () => {
    // A browser without the Popover API drops any rule that uses
    // :popover-open, so the hiding rule must not depend on it.
    const css = buildPageCss({ widgetBackground: "#ffffff" });
    expect(css).toMatch(/\.ah-lang-pop \{ display: none; \}/);
    expect(css).toContain(".ah-lang-pop:popover-open { display: block; }");
    expect(css).not.toContain(":not(:popover-open)");
  });
});

describe("buildPageCss card radius", () => {
  it("lets the under row and the language menu follow the card's radius", () => {
    const css = buildPageCss({ widgetBackground: "#ffffff", cardRadius: 0 });
    expect(css).toContain("--ah-card-radius: 0px;");
    expect(css).toMatch(
      /\.ah-bar--under \{[^}]*border-radius: var\(--ah-card-radius, 12px\)/,
    );
    expect(css).toMatch(
      /\.ah-lang-pop \{[^}]*border-radius: min\(var\(--ah-card-radius, 12px\), 16px\)/,
    );
  });

  it("keeps the 12px default without a theme radius", () => {
    const css = buildPageCss({ widgetBackground: "#ffffff" });
    expect(css).not.toContain("--ah-card-radius:");
  });
});

describe("buildPageCss bar logo height", () => {
  it("uses the theme's logo height, up to 30px", () => {
    expect(
      buildPageCss({ widgetBackground: "#fff", logoHeight: 20 }),
    ).toContain("--ah-bar-logo-h: 20px;");
    expect(
      buildPageCss({ widgetBackground: "#fff", logoHeight: 52 }),
    ).toContain("--ah-bar-logo-h: 30px;");
    expect(buildPageCss({ widgetBackground: "#fff" })).not.toContain(
      "--ah-bar-logo-h:",
    );
  });
});

describe("buildPageCss powered-by image on a solid background", () => {
  // The vars a selector's rule block sets, e.g. `html[data-bg="none"]`.
  const block = (css: string, selector: string) => {
    const start = css.indexOf(`${selector} {`);
    return start < 0 ? "" : css.slice(start, css.indexOf("}", start));
  };

  it("shows the dark image on a dark page in light mode, like the bar text", () => {
    const css = buildPageCss({
      widgetBackground: "#ffffff",
      barTone: { light: "light", dark: "light" },
    });
    const light = block(css, `html[data-bg="none"]`);
    expect(light).toContain("--ah-bar-fg-strong: #ffffff;");
    expect(light).toContain("--ah-trust-light: none; --ah-trust-dark: block;");
  });

  it("shows the light image on a light page in dark mode", () => {
    const css = buildPageCss({
      widgetBackground: "#ffffff",
      barTone: { light: "dark", dark: "dark" },
    });
    expect(block(css, `html.ah-dark-mode[data-bg="none"]`)).toContain(
      "--ah-trust-light: block; --ah-trust-dark: none;",
    );
  });

  it("lets the image follow the color scheme by default", () => {
    const css = buildPageCss({ widgetBackground: "#ffffff" });
    expect(block(css, `html[data-bg="none"]`)).toContain(
      "--ah-trust-light: block; --ah-trust-dark: none;",
    );
    expect(block(css, `html.ah-dark-mode[data-bg="none"]`)).toContain(
      "--ah-trust-light: none; --ah-trust-dark: block;",
    );
    expect(css).toContain(
      ".ah-trust-img.ah-trust-img--light { display: var(--ah-trust-light, block); }",
    );
    expect(css).toContain(
      "html.ah-dark-mode .ah-trust-img.ah-trust-img--dark { display: var(--ah-trust-dark, block); }",
    );
  });

  it("follows the card, not the page, where the bar sits on the card", () => {
    const css = buildPageCss({
      widgetBackground: "#ffffff",
      barTone: { light: "light", dark: "light" },
    });
    expect(block(css, `.ah-card-foot`)).toContain(
      "--ah-trust-light: initial; --ah-trust-dark: initial;",
    );
    expect(
      block(css, `html:has(.widget-container[data-surface="none"])`),
    ).toContain("--ah-trust-light: initial; --ah-trust-dark: initial;");
    expect(block(css, `html[data-bg="none"]:has(.ah-body)`)).toContain(
      "--ah-trust-light: initial; --ah-trust-dark: initial;",
    );
  });
});
