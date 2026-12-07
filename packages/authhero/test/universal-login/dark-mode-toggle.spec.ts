/**
 * Tenant switch for the user-facing dark-mode toggle (#1841).
 *
 * With `branding.dark_mode_toggle: false` the toggle disappears from every
 * chrome slot, and the per-user `ah-dark-mode` cookie no longer overrides the
 * tenant's `dark_mode`. Unset keeps today's behaviour.
 */
import { describe, expect, it } from "vitest";
import type { Branding } from "@authhero/adapter-interfaces";
import {
  renderWidgetPageResponse,
  resolveDarkMode,
} from "../../src/routes/universal-login/u2-widget-page";
import {
  applyUniversalLoginTemplate,
  DEFAULT_UNIVERSAL_LOGIN_TEMPLATE,
} from "../../src/routes/universal-login/universal-login-template";
import { buildPreviewScreen } from "../../src/routes/management-api/branding-preview";

function ctxWithCookie(cookie?: string) {
  const headers = new Headers();
  if (cookie) headers.set("Cookie", cookie);
  return {
    html: (doc: unknown) => doc,
    req: {
      header: (name?: string) =>
        name?.toLowerCase() === "cookie" ? (cookie ?? undefined) : undefined,
      raw: { headers },
    },
    env: {},
    var: {},
  };
}

async function render(
  branding: Branding,
  cookie?: string,
  customTemplateBody?: string,
) {
  const screen = buildPreviewScreen("login");
  const ctx = ctxWithCookie(cookie);
  const rendered: unknown = await renderWidgetPageResponse(ctx as never, {
    screenId: screen.name,
    screenJson: JSON.stringify(screen),
    brandingJson: JSON.stringify(branding),
    state: "preview",
    authParamsJson: JSON.stringify({ client_id: "preview" }),
    branding,
    theme: undefined,
    clientName: "Acme Inc",
    availableLanguages: ["en", "sv"],
    darkMode: resolveDarkMode(ctx, branding),
    customTemplateBody,
  });
  return typeof rendered === "string" ? rendered : String(rendered);
}

/** Number of theme controls (bar switches and legacy chip toggles). */
const toggleCount = (html: string) =>
  html.split('<div class="ah-theme"').length -
  1 +
  html.split('<button type="button" data-ah-dm').length -
  1;

describe("resolveDarkMode with dark_mode_toggle", () => {
  it("lets the cookie win while the toggle is enabled (default)", () => {
    const ctx = ctxWithCookie("ah-dark-mode=dark");
    expect(resolveDarkMode(ctx, { dark_mode: "light" })).toBe("dark");
    expect(
      resolveDarkMode(ctx, { dark_mode: "light", dark_mode_toggle: true }),
    ).toBe("dark");
  });

  it("ignores the cookie when the toggle is disabled", () => {
    const ctx = ctxWithCookie("ah-dark-mode=dark");
    expect(
      resolveDarkMode(ctx, { dark_mode: "light", dark_mode_toggle: false }),
    ).toBe("light");
    expect(
      resolveDarkMode(ctx, { dark_mode: "auto", dark_mode_toggle: false }),
    ).toBe("auto");
    expect(resolveDarkMode(ctx, { dark_mode_toggle: false })).toBe("light");
  });

  it("is light, ignoring the cookie, while dark mode is off (default)", () => {
    const ctx = ctxWithCookie("ah-dark-mode=dark");
    expect(resolveDarkMode(ctx, {})).toBe("light");
    expect(resolveDarkMode(ctx, null)).toBe("light");
    // A stored `dark_mode_toggle: true` does not turn dark mode on by itself.
    expect(resolveDarkMode(ctx, { dark_mode_toggle: true })).toBe("light");
  });
});

describe("u2 page chrome with dark_mode_toggle", () => {
  it("renders no theme switch while dark mode is off (default)", async () => {
    expect(toggleCount(await render({}))).toBe(0);
    expect(toggleCount(await render({ dark_mode_toggle: true }))).toBe(0);
  });

  it("renders the theme switch once, in the footer, when dark mode is on", async () => {
    const html = await render({ dark_mode: "auto" });
    expect(toggleCount(html)).toBe(1);
    expect(html).toMatch(/<footer class="ah-bar[^"]*"[\s\S]*class="ah-theme"/);
  });

  it("renders no toggle anywhere when disabled, but keeps the language picker", async () => {
    const html = await render({ dark_mode_toggle: false });
    expect(toggleCount(html)).toBe(0);
    expect(html).toContain('class="ah-lang-btn"');
  });

  it("renders light despite a dark cookie when locked to light", async () => {
    const html = await render(
      { dark_mode: "light", dark_mode_toggle: false },
      "ah-dark-mode=dark",
    );
    expect(html).toContain('class="ah-light-mode"');
    expect(html).not.toContain('class="ah-dark-mode"');
  });

  it("follows the OS when locked to auto", async () => {
    const html = await render(
      { dark_mode: "auto", dark_mode_toggle: false },
      "ah-dark-mode=dark",
    );
    expect(html).not.toContain('class="ah-dark-mode"');
    expect(html).not.toContain('class="ah-light-mode"');
    expect(html).toContain("prefers-color-scheme: dark");
  });
});

describe("universal login template with dark_mode_toggle", () => {
  const base = {
    widgetHtml: "<!--WIDGET-->",
    screenId: "login-id",
    clientName: "Acme",
    darkMode: "auto" as const,
    language: "en",
  };

  it("drops the toggle slots and collapses an empty settings chip", async () => {
    const html = await applyUniversalLoginTemplate(
      `${DEFAULT_UNIVERSAL_LOGIN_TEMPLATE}{%- authhero:dark-mode-toggle -%}{%- authhero:footer -%}`,
      { ...base, darkModeToggle: false },
    );
    expect(toggleCount(html)).toBe(0);
    expect(html).not.toContain("ah-chip-settings");
  });

  it("exposes page.dark_mode_toggle", async () => {
    const tpl = "{%- auth0:widget -%}[{{ page.dark_mode_toggle }}]";
    expect(
      await applyUniversalLoginTemplate(tpl, {
        ...base,
        darkModeToggle: false,
      }),
    ).toContain("[false]");
    expect(await applyUniversalLoginTemplate(tpl, base)).toContain("[true]");
  });
});

describe("full-document template with dark_mode_toggle", () => {
  const FULL_DOC =
    "<!DOCTYPE html><html><head>{%- auth0:head -%}</head><body>{%- auth0:widget -%}</body></html>";
  const FIXED = "h.setAttribute('data-mode'";

  it("applies a locked light scheme even with a dark cookie", async () => {
    const html = await render(
      { dark_mode: "light", dark_mode_toggle: false },
      "ah-dark-mode=dark",
      FULL_DOC,
    );
    expect(html).toContain(FIXED);
    expect(html).toContain(`h.classList.add("ah-light-mode")`);
    expect(html).not.toContain(`h.classList.add("ah-dark-mode")`);
  });

  it("applies a locked dark scheme", async () => {
    const html = await render(
      { dark_mode: "dark", dark_mode_toggle: false },
      undefined,
      FULL_DOC,
    );
    expect(html).toContain(`h.classList.add("ah-dark-mode")`);
  });

  it("leaves auto to the OS", async () => {
    const html = await render(
      { dark_mode: "auto", dark_mode_toggle: false },
      "ah-dark-mode=dark",
      FULL_DOC,
    );
    expect(html).not.toContain(FIXED);
  });
});
