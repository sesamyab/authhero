/**
 * Wide-screen layout for the u2 login page (v1 parity).
 *
 * The widget sits in a centred `.ah-page` column — max 1295px, 4rem of page
 * either side from 640px, like v1's `/u` layout — and `page_layout` only
 * aligns the card inside it. Before, "left"/"right" were an 80px offset from
 * the viewport edge, which glued the card to the side of a 2560px screen.
 * The margin is padding that shrinks with the viewport, so no breakpoint
 * moves the card while the window is resized. Legacy corner chips follow the
 * column's edges the same way.
 */
import { describe, expect, it } from "vitest";
import { renderWidgetPageResponse } from "../../src/routes/universal-login/u2-widget-page";
import { buildPreviewScreen } from "../../src/routes/management-api/branding-preview";
import { buildBodyLayout } from "@authhero/widget/page-chrome";

const branding = {
  logo_url: "https://authhero.com/logo.png",
  colors: { primary: "#6366f1", page_background: "#0f172a" },
};

/** The page's own stylesheet, excluding the widget's inlined shadow CSS. */
function pageCss(html: string): string {
  const start = html.indexOf("<style>");
  const end = html.indexOf("</style>", start);
  return start === -1 ? "" : html.slice(start, end);
}

async function render(
  opts: { pageLayout?: string; customBodyHtml?: string } = {},
) {
  const screen = buildPreviewScreen("login");
  const theme = {
    colors: { primary_button: "#6366f1", widget_background: "#ffffff" },
    page_background: {
      background_color: "#0f172a",
      page_layout: opts.pageLayout ?? "center",
    },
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
  });
  return typeof rendered === "string" ? rendered : String(rendered);
}

describe("u2 page — centred page container", () => {
  it("wraps the widget in the .ah-page column", async () => {
    const html = await render();
    const page = html.indexOf('<div class="ah-page">');
    const widget = html.indexOf("data-authhero-widget-container");
    expect(page).toBeGreaterThan(-1);
    expect(widget).toBeGreaterThan(page);
  });

  it("matches v1's column: 1295px max plus a shrinking margin", async () => {
    const css = pageCss(await render());
    expect(css).toContain("--ah-page-max-width: 1295px");
    expect(css).toContain("--ah-page-margin: clamp(16px, 4vw, 40px)");
    expect(css).toMatch(
      /\.ah-page\s*\{[^}]*max-width:\s*calc\(var\(--ah-page-max-width\) \+ 2 \* var\(--ah-page-margin\)\)[^}]*margin:\s*0 auto/,
    );
  });

  it.each([
    ["left", "flex-start"],
    ["center", "center"],
    ["right", "flex-end"],
  ])("aligns a %s layout inside the column", async (layout, align) => {
    const css = pageCss(await render({ pageLayout: layout }));
    expect(css).toContain(`.ah-page { align-items: ${align}; }`);
  });

  it("no longer offsets left/right layouts 80px from the viewport edge", () => {
    for (const page_layout of ["left", "right", "center"]) {
      expect(
        buildBodyLayout({ themePageBackground: { page_layout } }).padding,
      ).toBe("20px");
    }
  });

  it("keeps a left layout left on narrow screens (no breakpoint jump)", async () => {
    const css = pageCss(await render({ pageLayout: "left" }));
    expect(css).not.toMatch(
      /@media \(max-width: 767px\)\s*\{[^@]*\.ah-page\s*\{\s*justify-content:\s*center/,
    );
    expect(css).not.toMatch(
      /^\s*\.ah-page\s*\{\s*align-items:\s*center;\s*\}/m,
    );
  });

  it("positions the corner chips against the column, not the viewport", async () => {
    const css = pageCss(await render());
    expect(css).toMatch(
      /html:has\(\.ah-page\)\s*\{\s*--ah-page-gutter:\s*max\(0px, calc\(\(100vw - var\(--ah-page-max-width\)\) \/ 2\)\)/,
    );
    expect(css).toMatch(
      /\.ah-chip-logo\s*\{\s*top: 24px; left: calc\(var\(--ah-page-gutter, 0px\) \+ 24px\)/,
    );
    expect(css).toMatch(
      /\.ah-chip-settings\s*\{\s*top: 24px; right: calc\(var\(--ah-page-gutter, 0px\) \+ 24px\)/,
    );
  });
});
