/**
 * AuthHero default branding (#1866): the built-in look is served from the
 * package itself, a tenant with no stored look gets all of it, and a tenant
 * with stored values keeps them.
 */
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { createAssetsApp } from "../../src/routes/assets";
import {
  DEFAULT_BRANDING,
  withBuiltInBranding,
  withDomainFavicon,
  resolvePoweredByLogo,
} from "../../src/constants/defaultBranding";
import {
  DEFAULT_THEME,
  withDefaultDarkValues,
} from "../../src/constants/defaultTheme";
import { applyOrganizationBranding } from "../../src/helpers/organization-branding";
import { resolveCustomFontUrl } from "@authhero/widget/page-chrome";

/** The /assets app as the server mounts it. */
function assetApp() {
  const app = new Hono();
  app.route("/assets", createAssetsApp({} as never));
  return app;
}

describe("built-in brand assets", () => {
  it("serves the logo, favicon and font that the defaults point at", async () => {
    const app = assetApp();
    for (const [url, type] of [
      [DEFAULT_BRANDING.logo_url!, "image/svg+xml"],
      [DEFAULT_BRANDING.favicon_url!, "image/svg+xml"],
      [DEFAULT_BRANDING.powered_by_logo_url!, "image/svg+xml"],
      ["/assets/brand/authhero-powered-by-dark.svg", "image/svg+xml"],
      [DEFAULT_BRANDING.font!.url, "text/css; charset=utf-8"],
      ["/assets/fonts/familjen-grotesk-latin-wght-normal.woff2", "font/woff2"],
    ] as const) {
      const res = await app.request(url);
      expect(res.status, url).toBe(200);
      expect(res.headers.get("content-type")).toBe(type);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
    }
    const css = await (await app.request(DEFAULT_BRANDING.font!.url)).text();
    expect(css).toContain('font-family: "ulp-font"');
    const font = await app.request(
      "/assets/fonts/familjen-grotesk-latin-wght-normal.woff2",
    );
    const bytes = new Uint8Array(await font.arrayBuffer());
    // woff2 signature "wOF2"
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("wOF2");
  });

  it("returns 404 for anything else", async () => {
    const res = await assetApp().request("/assets/brand/../../etc/passwd");
    expect(res.status).toBe(404);
  });

  it("uses no external CDN", () => {
    const urls = JSON.stringify([DEFAULT_BRANDING, DEFAULT_THEME]);
    expect(urls).not.toMatch(/https?:\/\//);
  });
});

describe("resolvePoweredByLogo", () => {
  it("gives the defaults the AuthHero mark with a dark variant and link", () => {
    expect(resolvePoweredByLogo(undefined, DEFAULT_BRANDING)).toEqual({
      url: "/assets/brand/authhero-powered-by.svg",
      darkUrl: "/assets/brand/authhero-powered-by-dark.svg",
      alt: "Powered by AuthHero",
      href: "https://www.authhero.net",
      height: 20,
    });
  });
  it("lets the deployment's poweredByLogo win, and shows none without one", () => {
    const configured = { url: "https://example.com/p.svg", alt: "Example" };
    expect(resolvePoweredByLogo(configured, DEFAULT_BRANDING)).toBe(configured);
    expect(resolvePoweredByLogo(undefined, { colors: {} })).toBeUndefined();
    expect(
      resolvePoweredByLogo(undefined, { powered_by_logo_url: "/own.svg" }),
    ).toEqual({ url: "/own.svg", alt: "Powered by" });
  });
  it("links the powered-by logo to the branding's http(s) link only", () => {
    expect(
      resolvePoweredByLogo(undefined, {
        powered_by_logo_url: "/own.svg",
        powered_by_logo_link_url: "https://example.com/about?a=1",
      })?.href,
    ).toBe("https://example.com/about?a=1");
    // Not a path relative to the login page.
    expect(
      resolvePoweredByLogo(undefined, {
        powered_by_logo_url: "/own.svg",
        powered_by_logo_link_url: "https:example.com",
      })?.href,
    ).toBe("https://example.com/");
    expect(
      resolvePoweredByLogo(undefined, {
        powered_by_logo_url: "/own.svg",
        powered_by_logo_link_url: "javascript:alert(1)",
      })?.href,
    ).toBeUndefined();
    expect(
      resolvePoweredByLogo(undefined, {
        powered_by_logo_url: "/own.svg",
        powered_by_logo_link_url: "example.com",
      })?.href,
    ).toBeUndefined();
  });

  it("uses the branding's link for the built-in AuthHero mark", () => {
    expect(
      resolvePoweredByLogo(undefined, {
        powered_by_logo_url: "/assets/brand/authhero-powered-by.svg",
        powered_by_logo_link_url: "https://example.com",
      })?.href,
    ).toBe("https://example.com/");
  });

  it("uses the branding's dark powered-by logo in dark mode", () => {
    expect(
      resolvePoweredByLogo(undefined, {
        powered_by_logo_url: "/own.svg",
        powered_by_logo_url_dark: "/own-dark.svg",
      }),
    ).toEqual({
      url: "/own.svg",
      darkUrl: "/own-dark.svg",
      alt: "Powered by",
    });
  });
});

describe("withBuiltInBranding", () => {
  const assets = {
    logo_url: "/assets/brand/authhero-logo.svg",
    favicon_url: "/assets/brand/authhero-favicon.svg",
    powered_by_logo_url: "/assets/brand/authhero-powered-by.svg",
    font: { url: "/assets/fonts/familjen-grotesk.css" },
  };

  it("gives a tenant without any stored look the AuthHero assets", () => {
    expect(withBuiltInBranding(null, null)).toEqual(assets);
  });

  it("fills only what the tenant leaves unset", () => {
    expect(
      withBuiltInBranding(
        { colors: { primary: "#ff0000" }, logo_url: "/own.svg" },
        null,
      ),
    ).toEqual({
      ...assets,
      colors: { primary: "#ff0000" },
      logo_url: "/own.svg",
    });
  });

  it("lets the theme's logo and font win", () => {
    const out = withBuiltInBranding(null, {
      widget: { ...DEFAULT_THEME.widget, logo_url: "/theme.svg" },
      fonts: { ...DEFAULT_THEME.fonts, font_url: "/theme.css" },
    });
    expect(out?.logo_url).toBeUndefined();
    expect(out?.font).toBeUndefined();
    expect(out?.powered_by_logo_url).toBe(assets.powered_by_logo_url);
  });

  it("adds nothing when the deployment turned it off", () => {
    expect(withBuiltInBranding(null, null, false)).toBeNull();
    const own = { colors: { primary: "#ff0000" } };
    expect(withBuiltInBranding(own, null, false)).toBe(own);
  });
});

describe("font of a tenant without a stored theme", () => {
  // The routes fall back to DEFAULT_THEME, whose font must not win over the
  // branding's (the widget resolves the theme font first).
  const font = (
    branding: Parameters<typeof withBuiltInBranding>[0],
    on = true,
  ) =>
    resolveCustomFontUrl(
      DEFAULT_THEME,
      withBuiltInBranding(branding, null, on),
    );

  it("uses the built-in font by default", () => {
    expect(font(null)).toBe(DEFAULT_BRANDING.font!.url);
  });

  it("uses the tenant's branding font", () => {
    expect(font({ font: { url: "/own.css" } })).toBe("/own.css");
  });

  it("loads no font when the built-in assets are off", () => {
    expect(font(null, false)).toBeUndefined();
    expect(font({ font: { url: "/own.css" } }, false)).toBe("/own.css");
  });
});

describe("withDomainFavicon", () => {
  const own = {
    favicon_url: "/own.ico",
    favicon_url_dark: "/own-dark.ico",
  };

  it("shows the tenant's favicon on its custom domain", () => {
    expect(withDomainFavicon(own, "login.example.com")).toBe(own);
  });

  it("shows the built-in favicon on the shared domain, or none when off", () => {
    expect(withDomainFavicon(own, undefined)).toEqual({
      favicon_url: "/assets/brand/authhero-favicon.svg",
      favicon_url_dark: undefined,
    });
    expect(withDomainFavicon(own, undefined, false)).toEqual({
      favicon_url: undefined,
      favicon_url_dark: undefined,
    });
  });
});

describe("withDefaultDarkValues", () => {
  it("fills the dark values of a theme with its own light palette too", () => {
    const out = withDefaultDarkValues({
      colors: { ...DEFAULT_THEME.colors, primary_button: "#7D68F4" },
      page_background: { background_color: "#F8F9FB" },
    });
    expect(out?.colors_dark).toEqual(DEFAULT_THEME.colors_dark);
    expect(out?.page_background?.background_color_dark).toBe("#111113");
  });
  it("lets an own dark primary carry its hover, focus and label", () => {
    const out = withDefaultDarkValues({
      colors_dark: { primary_button: "#22d3ee" },
    });
    expect(out?.colors_dark?.base_hover_color).toBe("#22d3ee");
    expect(out?.colors_dark?.base_focus_color).toBe("#22d3ee");
    expect(out?.colors_dark?.primary_button_label).toBeUndefined();
  });
  it("fills unset dark values, keeping set ones", () => {
    const out = withDefaultDarkValues({
      colors: DEFAULT_THEME.colors,
      colors_dark: { primary_button: "#22d3ee", icons: "" },
      page_background: { background_color: "#f5f5f4" },
    });
    expect(out?.colors_dark?.primary_button).toBe("#22d3ee");
    expect(out?.colors_dark?.icons).toBe(DEFAULT_THEME.colors_dark!.icons);
    expect(out?.page_background?.background_color_dark).toBe(
      DEFAULT_THEME.page_background.background_color_dark,
    );
  });
});

describe("organization branding over the default theme", () => {
  it("replaces the dark variants of what the organization sets", () => {
    const { theme } = applyOrganizationBranding(null, DEFAULT_THEME, {
      logo_url: "https://org.example/logo.png",
      colors: { primary: "#ff0000", page_background: "#000033" },
    });
    expect(theme.colors.primary_button).toBe("#ff0000");
    // The org primary in dark, lightened until it reads on the dark card.
    expect(theme.colors_dark?.primary_button).toMatch(/^#/);
    expect(theme.colors_dark?.primary_button).not.toBe(
      DEFAULT_THEME.colors_dark!.primary_button,
    );
    expect(theme.colors_dark?.primary_button_label).toBeUndefined();
    expect(theme.colors_dark?.base_hover_color).toBeUndefined();
    expect(theme.colors_dark?.widget_background).toBe(
      DEFAULT_THEME.colors_dark!.widget_background,
    );
    expect(theme.widget.logo_url_dark).toBeUndefined();
    expect(theme.page_background.background_color_dark).toBeUndefined();
  });
});
