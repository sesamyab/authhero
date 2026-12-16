import { describe, expect, it } from "vitest";
import { Liquid } from "liquidjs";
import { buildPreviewVars, emailPreviewLogo } from "./preview";

const liquid = new Liquid();
const LOGO_TEMPLATE =
  '{% if branding.logo %}<img src="{{ branding.logo }}">{% endif %}';

describe("emailPreviewLogo", () => {
  it("keeps an absolute http(s) logo", () => {
    expect(emailPreviewLogo("https://cdn.example.com/logo.png")).toBe(
      "https://cdn.example.com/logo.png",
    );
    expect(emailPreviewLogo("http://cdn.example.com/logo.png")).toBe(
      "http://cdn.example.com/logo.png",
    );
  });

  it("drops a relative logo, as sent emails do", () => {
    expect(emailPreviewLogo("/assets/brand/authhero-logo.svg")).toBeNull();
  });

  it("drops empty and non-http values", () => {
    expect(emailPreviewLogo(undefined)).toBeNull();
    expect(emailPreviewLogo("")).toBeNull();
    expect(emailPreviewLogo("   ")).toBeNull();
    expect(emailPreviewLogo("data:image/png;base64,AAAA")).toBeNull();
    expect(emailPreviewLogo("javascript:alert(1)")).toBeNull();
  });
});

describe("buildPreviewVars", () => {
  it("renders no <img> for the built-in relative logo", async () => {
    const vars = buildPreviewVars(
      { id: "t1" },
      { logo_url: "/assets/brand/authhero-logo.svg" },
    );
    expect(await liquid.parseAndRender(LOGO_TEMPLATE, vars)).toBe("");
  });

  it("renders no <img> when no logo is set", async () => {
    const vars = buildPreviewVars({ id: "t1" }, undefined);
    expect(await liquid.parseAndRender(LOGO_TEMPLATE, vars)).toBe("");
  });

  it("renders an absolute logo", async () => {
    const vars = buildPreviewVars(
      { id: "t1" },
      { logo_url: "https://cdn.example.com/logo.png" },
    );
    expect(await liquid.parseAndRender(LOGO_TEMPLATE, vars)).toBe(
      '<img src="https://cdn.example.com/logo.png">',
    );
  });
});
