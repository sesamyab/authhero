import { describe, it, expect } from "vitest";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";
import { DEFAULT_THEME } from "../../../src/constants/defaultTheme";

const CP = "tenantId";
const CHILD = "child";

async function setup({ multiTenant = true } = {}) {
  const server = await getTestServer();
  await server.env.data.tenants.create({
    id: CHILD,
    friendly_name: "Child",
    audience: "https://child.example.com",
    sender_email: "login@example.com",
    sender_name: "Child",
  });
  if (multiTenant) {
    // The runtime fallback installs this resolver; the test sets it directly.
    (server.env.data as any).multiTenancyConfig = {
      controlPlaneTenantId: CP,
      resolveControlPlane: ({ tenant_id }: { tenant_id: string }) =>
        tenant_id === CP ? undefined : { tenantId: CP },
    };
  }
  const token = await getAdminToken();
  const request = (
    tenantId: string,
    path: string,
    init: { method?: string; body?: unknown } = {},
  ) =>
    server.managementApp.request(
      `/branding${path}`,
      {
        method: init.method ?? "GET",
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": tenantId,
          ...(init.body ? { "content-type": "application/json" } : {}),
        },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      },
      server.env,
    );
  return { ...server, request };
}

const { themeId: _themeId, ...themeInsert } = DEFAULT_THEME;
const cpTheme = {
  ...themeInsert,
  displayName: "Control plane",
  colors: { ...themeInsert.colors, primary_button: "#112233" },
};

describe("branding inheritance in the management API", () => {
  it("reports nothing inherited without multi-tenancy", async () => {
    const { request } = await setup({ multiTenant: false });
    const response = await request(CHILD, "/inherited");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      control_plane_tenant_id: null,
      inherited: {
        branding: null,
        theme: null,
        universal_login_template: null,
      },
      own: { branding: false, theme: false, universal_login_template: false },
      built_in_branding: true,
    });
  });

  it("reports the control plane's values and what the child stores", async () => {
    const { request, env } = await setup();
    await env.data.branding.set(CP, { logo_url: "https://cp.example/l.svg" });
    await env.data.themes.create(CP, cpTheme, "default");
    await env.data.universalLoginTemplates.set(CP, {
      body: "<html>{%- auth0:widget -%}</html>",
    });
    await env.data.branding.set(CHILD, { colors: { primary: "#ff0000" } });

    const response = await request(CHILD, "/inherited");
    const body = await response.json();
    expect(body.control_plane_tenant_id).toBe(CP);
    expect(body.inherited.branding).toMatchObject({
      logo_url: "https://cp.example/l.svg",
    });
    expect(body.inherited.theme.colors.primary_button).toBe("#112233");
    expect(body.inherited.universal_login_template.body).toContain(
      "auth0:widget",
    );
    expect(body.own).toEqual({
      branding: true,
      theme: false,
      universal_login_template: false,
    });
  });

  it("leaves the terms and privacy links out of the inherited branding", async () => {
    const { request, env } = await setup();
    await env.data.branding.set(CP, {
      logo_url: "https://cp.example/l.svg",
      terms_url: "https://cp.example/terms",
      privacy_url: "https://cp.example/privacy",
    });
    const body = await (await request(CHILD, "/inherited")).json();
    expect(body.inherited.branding.logo_url).toBe("https://cp.example/l.svg");
    expect(body.inherited.branding).not.toHaveProperty("terms_url");
    expect(body.inherited.branding).not.toHaveProperty("privacy_url");
  });

  it("writes the child's own branding into the inherited theme", async () => {
    const { request, env } = await setup();
    await env.data.themes.create(
      CP,
      {
        ...cpTheme,
        widget: {
          ...cpTheme.widget,
          logo_url: "https://cp.example/l.svg",
          logo_url_dark: "https://cp.example/dark.svg",
        },
      },
      "default",
    );
    await env.data.branding.set(CHILD, {
      logo_url: "https://child.example/l.svg",
    });

    const theme = await (await request(CHILD, "/themes/default")).json();
    expect(theme.widget.logo_url).toBe("https://child.example/l.svg");
    expect(theme.widget.logo_url_dark).toBeUndefined();
    expect(theme.colors.primary_button).toBe("#112233");

    // A first saved theme keeps the child's logo instead of copying the
    // control plane's.
    await request(CHILD, "/themes/default", {
      method: "PATCH",
      body: { colors: { body_text: "#abcdef" } },
    });
    const own = await env.data.themes.get(CHILD, "default");
    expect(own?.widget.logo_url).toBe("https://child.example/l.svg");
  });

  it("inherits nothing from a control plane that keeps its look", async () => {
    const { request, env } = await setup();
    await env.data.themes.create(CP, cpTheme, "default");
    await env.data.branding.set(CP, { logo_url: "https://cp.example/l.svg" });
    // Set through the API, as admin does.
    const patch = await request(CP, "", {
      method: "PATCH",
      body: { scope: "local" },
    });
    expect(patch.status).toBe(200);
    expect((await env.data.branding.get(CP))?.scope).toBe("local");

    const body = await (await request(CHILD, "/inherited")).json();
    expect(body.control_plane_tenant_id).toBeNull();
    expect(
      (await (await request(CHILD, "/themes/default")).json()).displayName,
    ).toBe(DEFAULT_THEME.displayName);
  });

  it("inherits nothing on the control plane itself", async () => {
    const { request, env } = await setup();
    await env.data.themes.create(CP, cpTheme, "default");
    const body = await (await request(CP, "/inherited")).json();
    expect(body.control_plane_tenant_id).toBeNull();
    expect(body.own.theme).toBe(true);
  });

  it("returns the inherited theme before the built-in default", async () => {
    const { request, env } = await setup();
    expect(
      (await (await request(CHILD, "/themes/default")).json()).displayName,
    ).toBe(DEFAULT_THEME.displayName);

    await env.data.themes.create(CP, cpTheme, "default");
    expect(
      (await (await request(CHILD, "/themes/default")).json()).colors
        .primary_button,
    ).toBe("#112233");
  });

  it("starts a child's first theme from the inherited one", async () => {
    const { request, env } = await setup();
    await env.data.themes.create(CP, cpTheme, "default");

    const response = await request(CHILD, "/themes/default", {
      method: "PATCH",
      body: { colors: { body_text: "#abcdef" } },
    });
    expect(response.status).toBe(200);
    const own = await env.data.themes.get(CHILD, "default");
    expect(own?.displayName).toBe("Control plane");
    expect(own?.colors.primary_button).toBe("#112233");
    expect(own?.colors.body_text).toBe("#abcdef");
    // The control plane's theme is untouched.
    expect((await env.data.themes.get(CP, "default"))?.colors.body_text).toBe(
      cpTheme.colors.body_text,
    );
  });

  it("deletes a child's theme so it inherits again", async () => {
    const { request, env } = await setup();
    await env.data.themes.create(CP, cpTheme, "default");
    await env.data.themes.create(
      CHILD,
      { ...themeInsert, displayName: "Own" },
      "default",
    );

    const response = await request(CHILD, "/themes/default", {
      method: "DELETE",
    });
    expect(response.status).toBe(204);
    expect(await env.data.themes.get(CHILD, "default")).toBeNull();
    expect(
      (await (await request(CHILD, "/themes/default")).json()).displayName,
    ).toBe("Control plane");

    const again = await request(CHILD, "/themes/default", {
      method: "DELETE",
    });
    expect(again.status).toBe(404);
  });

  it("returns the inherited universal login template", async () => {
    const { request, env } = await setup();
    const body = "<html><body>{%- auth0:widget -%}cp</body></html>";
    await env.data.universalLoginTemplates.set(CP, { body });
    const response = await request(CHILD, "/templates/universal-login");
    expect((await response.json()).body).toBe(body);
  });

  it("previews a child with the control plane's look", async () => {
    const { request, env } = await setup();
    await env.data.themes.create(CP, cpTheme, "default");
    const response = await request(
      CHILD,
      "/templates/universal-login/preview",
      {
        method: "POST",
        body: {},
      },
    );
    expect(response.status).toBe(200);
    expect((await response.text()).toLowerCase()).toContain("#112233");
  });

  it("previews the form's own branding over the inherited theme", async () => {
    const { request, env } = await setup();
    await env.data.themes.create(CP, cpTheme, "default");
    const response = await request(
      CHILD,
      "/templates/universal-login/preview",
      {
        method: "POST",
        body: { branding: { colors: { primary: "#c0ffee" } } },
      },
    );
    const html = (await response.text()).toLowerCase();
    expect(html).toContain("#c0ffee");
  });

  it("previews sparse colors without primary, keeping the inherited primary", async () => {
    const { request, env } = await setup();
    await env.data.branding.set(CP, { colors: { primary: "#123abc" } });
    const response = await request(
      CHILD,
      "/templates/universal-login/preview",
      {
        method: "POST",
        body: { branding: { colors: { page_background: "#abcdef" } } },
      },
    );
    expect(response.status).toBe(200);
    const html = (await response.text()).toLowerCase();
    expect(html).toContain("#abcdef");
    expect(html).toContain("--ah-color-primary: #123abc");
  });

  it("previews a cleared logo with the inherited theme's logo", async () => {
    const { request, env } = await setup();
    await env.data.themes.create(
      CP,
      {
        ...cpTheme,
        widget: { ...cpTheme.widget, logo_url: "https://cp.example/theme.svg" },
      },
      "default",
    );
    await env.data.branding.set(CHILD, {
      logo_url: "https://child.example/own.svg",
    });
    const response = await request(
      CHILD,
      "/templates/universal-login/preview",
      { method: "POST", body: { branding: { logo_url: "" } } },
    );
    const html = await response.text();
    expect(html).toContain("https://cp.example/theme.svg");
    expect(html).not.toContain("https://child.example/own.svg");
  });

  it("accepts a sparse colors patch and null to unset an enum or boolean", async () => {
    const { request, env } = await setup();
    await env.data.branding.set(CHILD, {
      colors: { primary: "#ff0000" },
      dark_mode: "dark",
      dark_mode_toggle: false,
    });
    const response = await request(CHILD, "", {
      method: "PATCH",
      body: {
        colors: { page_background: "#abcdef" },
        dark_mode: null,
        dark_mode_toggle: null,
      },
    });
    expect(response.status).toBe(200);
    const stored = await env.data.branding.get(CHILD);
    expect(stored?.colors?.primary).toBe("#ff0000");
    expect(stored?.dark_mode).toBeUndefined();
    expect(stored?.dark_mode_toggle).toBeUndefined();
  });
});
