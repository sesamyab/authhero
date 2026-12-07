import { beforeEach, describe, expect, it } from "vitest";
import createAdapters from "@authhero/kysely-adapter";
import { init } from "authhero";
import { initMultiTenant } from "../src/init";
import { createMigratedDb } from "./helpers/migrated-db";
import { fullTheme } from "./fixtures/full-theme";

const CP = "control_plane";
const CHILD = "child";
const ISSUER = "https://auth.example.com/";
const env = {
  ISSUER,
  AUTH_URL: "https://auth.example.com",
  ENVIRONMENT: "test",
};

/**
 * End to end through `initMultiTenant`: a child tenant without a theme of its
 * own renders `/u2` with the control plane's theme colours.
 */
describe("/u2 for a child tenant without its own theme", () => {
  let data: ReturnType<typeof createAdapters>;
  let app: ReturnType<typeof initMultiTenant>["app"];

  const loginPage = async () => {
    const authorize = await app.request(
      `/authorize?${new URLSearchParams({
        client_id: "child-client",
        response_type: "code",
        redirect_uri: "https://child.example.com/callback",
        scope: "openid",
        state: "state",
      })}`,
      {},
      env,
    );
    expect(authorize.status).toBe(302);
    const location = new URL(authorize.headers.get("location")!, ISSUER);
    expect(location.pathname).toMatch(/^\/u2\//);
    const page = await app.request(
      `${location.pathname}${location.search}`,
      {},
      env,
    );
    expect(page.status).toBe(200);
    return (await page.text()).toLowerCase();
  };

  beforeEach(async () => {
    data = createAdapters(await createMigratedDb());
    for (const id of [CP, CHILD]) {
      await data.tenants.create({
        id,
        friendly_name: id,
        audience: `https://${id}.example.com`,
        sender_email: "login@example.com",
        sender_name: id,
        flags: { universal_login_version: "2" },
      } as any);
    }
    await data.clients.create(CHILD, {
      client_id: "child-client",
      name: "Child app",
      callbacks: ["https://child.example.com/callback"],
    });
    await data.connections.create(CHILD, {
      id: "upa",
      name: "Username-Password-Authentication",
      strategy: "Username-Password-Authentication",
      options: {},
    });
    const { createX509Certificate } = init({ dataAdapter: data });
    const signingKey = await createX509Certificate({ name: "CN=test" });
    await data.keys.create({ ...signingKey, type: "jwt_signing" });

    ({ app } = initMultiTenant({
      dataAdapter: data,
      controlPlane: { tenantId: CP, clientId: "control-plane-client" },
    }));
  });

  it("uses the control plane's colours, light and dark", async () => {
    const { themeId: _, ...theme } = fullTheme();
    await data.themes.create(
      CP,
      {
        ...theme,
        colors: { ...theme.colors, primary_button: "#c0ffee" },
        colors_dark: { primary_button: "#bada55" },
      },
      "default",
    );

    const html = await loginPage();
    expect(html).toContain("#c0ffee");
    expect(html).toContain("#bada55");
  });

  it("keeps the rest inherited when the child sets one branding field", async () => {
    await data.branding.set(CP, {
      colors: { primary: "#c0ffee" },
      logo_url: "https://cp.example.com/logo.svg",
    });
    await data.branding.set(CHILD, {
      logo_url: "https://child.example.com/l.svg",
    });

    const html = await loginPage();
    expect(html).toContain("https://child.example.com/l.svg");
    expect(html).not.toContain("https://cp.example.com/logo.svg");
    expect(html).toContain("#c0ffee");
  });

  it("shows the child's own logo over the control plane's theme logo", async () => {
    const { themeId: _, ...theme } = fullTheme();
    await data.themes.create(
      CP,
      {
        ...theme,
        colors: { ...theme.colors, primary_button: "#c0ffee" },
        widget: {
          ...theme.widget,
          logo_url: "https://cp.example.com/theme-logo.svg",
          logo_url_dark: "https://cp.example.com/theme-logo-dark.svg",
        },
      },
      "default",
    );
    await data.branding.set(CHILD, {
      logo_url: "https://child.example.com/l.svg",
    });

    const html = await loginPage();
    expect(html).toContain("https://child.example.com/l.svg");
    expect(html).not.toContain("https://cp.example.com/theme-logo");
    expect(html).toContain("#c0ffee");
  });

  it("keeps the child's own theme without a logo free of the control plane's", async () => {
    const { themeId: _, ...theme } = fullTheme();
    await data.themes.create(
      CP,
      {
        ...theme,
        widget: { ...theme.widget, logo_url: "https://cp.example.com/t.svg" },
      },
      "default",
    );
    await data.themes.create(
      CHILD,
      {
        ...theme,
        colors: { ...theme.colors, primary_button: "#bada55" },
        widget: { ...theme.widget, logo_url: "" },
      },
      "default",
    );

    const html = await loginPage();
    expect(html).not.toContain("https://cp.example.com/t.svg");
    expect(html).toContain("#bada55");
  });

  it("renders the built-in default when the control plane keeps its look", async () => {
    const { themeId: _, ...theme } = fullTheme();
    await data.themes.create(
      CP,
      { ...theme, colors: { ...theme.colors, primary_button: "#c0ffee" } },
      "default",
    );
    await data.branding.set(CP, {
      logo_url: "https://cp.example.com/logo.svg",
      scope: "local",
    });

    const html = await loginPage();
    expect(html).not.toContain("#c0ffee");
    expect(html).not.toContain("https://cp.example.com/logo.svg");
  });

  it("renders the built-in default without a control plane theme", async () => {
    const html = await loginPage();
    expect(html).not.toContain("#c0ffee");
  });
});
