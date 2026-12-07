import { describe, expect, it } from "vitest";
import AuthLayout from "./AuthLayout";
import { DEFAULT_THEME } from "../constants/defaultTheme";
import { withBuiltInBranding } from "../constants/defaultBranding";

const render = (props: Parameters<typeof AuthLayout>[0]) =>
  String(AuthLayout({ ...props, children: "x" }));

describe("AuthLayout", () => {
  it("loads the branding font when the theme sets none", () => {
    const html = render({
      title: "t",
      theme: DEFAULT_THEME,
      branding: withBuiltInBranding(null, null),
    });
    expect(html).toContain(
      '<link rel="stylesheet" href="/assets/fonts/familjen-grotesk.css"/>',
    );
  });

  it("lets the theme font win", () => {
    const html = render({
      title: "t",
      theme: {
        ...DEFAULT_THEME,
        fonts: { ...DEFAULT_THEME.fonts, font_url: "/theme.css" },
      },
      branding: { font: { url: "/own.css" } },
    });
    expect(html).toContain('href="/theme.css"');
    expect(html).not.toContain('href="/own.css"');
  });

  it("loads a branding font file as @font-face, not a stylesheet", () => {
    const html = render({
      title: "t",
      theme: DEFAULT_THEME,
      branding: { font: { url: "https://example.com/own.woff2" } },
    });
    expect(html).toContain("@font-face");
    expect(html).toContain('format("woff2")');
    expect(html).not.toContain('rel="stylesheet" href="https://example.com');
  });

  it("loads no font when the built-in assets are off", () => {
    const html = render({
      title: "t",
      theme: DEFAULT_THEME,
      branding: withBuiltInBranding(null, null, false),
    });
    expect(html).not.toContain("familjen-grotesk");
  });

  it("sizes the powered-by mark with its resolved height", () => {
    const html = render({
      title: "t",
      theme: DEFAULT_THEME,
      branding: withBuiltInBranding(null, null),
    });
    expect(html).toContain("height:20px");
    expect(html).not.toContain("h-9");
  });

  it("escapes a stylesheet URL with several query parameters once", () => {
    const html = render({
      title: "t",
      theme: DEFAULT_THEME,
      branding: { font: { url: "/font.css?sig=x&expires=y" } },
    });
    expect(html).toContain('href="/font.css?sig=x&amp;expires=y"');
    expect(html).not.toContain("&amp;amp;");
  });

  it("drops a font URL the resolver rejects", () => {
    const html = render({
      title: "t",
      theme: DEFAULT_THEME,
      branding: { font: { url: "javascript:alert(1)" } },
    });
    expect(html).not.toContain("javascript:");
  });
});
