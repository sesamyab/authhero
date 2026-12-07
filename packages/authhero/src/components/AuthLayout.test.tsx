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
});
