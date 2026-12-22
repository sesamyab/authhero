import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { getUniversalLoginUrl, getSelfCallbacks } from "../src/variables";
import { createWidgetAssetRoutes } from "../src/routes/universal-login/widget-assets";
import { getTestServer } from "./helpers/test-server";

const env = { ISSUER: "https://auth.example.com/" } as any;

describe("universal login URLs and widget assets", () => {
  it("getUniversalLoginUrl defaults to u", () => {
    expect(getUniversalLoginUrl(env)).toBe("https://auth.example.com/u/");
    expect(getUniversalLoginUrl(env, undefined, "u2")).toBe(
      "https://auth.example.com/u2/",
    );
    expect(getUniversalLoginUrl(env, "login.example.com")).toBe(
      "https://login.example.com/u/",
    );
  });

  it("self callbacks cover the info screen on /u and /u2", () => {
    expect(getSelfCallbacks(env)).toEqual([
      "https://auth.example.com/u/info",
      "https://auth.example.com/u2/info",
    ]);
    expect(getSelfCallbacks(env, "login.example.com")).toEqual([
      "https://login.example.com/u/info",
      "https://login.example.com/u2/info",
    ]);
  });

  it("serves the widget and client.js from /widget, with /u/widget handler compat", async () => {
    const seen: string[] = [];
    const routes = createWidgetAssetRoutes({
      widgetHandler: (c) => {
        seen.push(c.req.path);
        return c.text("widget");
      },
    } as any);
    const app = new Hono().route("/", routes);

    const widget = await app.request("/widget/authhero-widget.esm.js");
    expect(widget.status).toBe(200);
    expect(await widget.text()).toBe("widget");
    // Handlers written for /u/widget keep working.
    expect(seen).toEqual(["/u/widget/authhero-widget.esm.js"]);

    const alias = await app.request("/u/widget/authhero-widget.esm.js", {
      headers: { Origin: "https://example.com" },
    });
    expect(await alias.text()).toBe("widget");
    expect(alias.headers.get("access-control-allow-origin")).toBe("*");

    const client = await app.request("/widget/client.js");
    expect(client.status).toBe(200);
    expect(client.headers.get("content-type")).toContain("javascript");
  });

  it("gives the widget handler the host context variables on /widget/*", async () => {
    const seen: unknown[] = [];
    const routes = createWidgetAssetRoutes({
      widgetHandler: (c) => {
        seen.push(c.var.tenant_id);
        return c.text("widget");
      },
    } as any);
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenantId");
      await next();
    });
    app.route("/", routes);

    const res = await app.request("/widget/authhero-widget.esm.js");
    expect(res.status).toBe(200);
    expect(seen).toEqual(["tenantId"]);
  });

  it("sends CORS headers on /widget/*", async () => {
    const routes = createWidgetAssetRoutes({
      widgetHandler: (c) => c.text("widget"),
    } as any);
    const app = new Hono().route("/", routes);

    const res = await app.request("/widget/authhero-widget.esm.js", {
      headers: { Origin: "https://example.com" },
    });
    expect(res.headers.get("access-control-allow-origin")).toBe("*");

    const preflight = await app.request("/widget/authhero-widget.esm.js", {
      method: "OPTIONS",
      headers: {
        Origin: "https://example.com",
        "Access-Control-Request-Method": "GET",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-methods")).toContain(
      "GET",
    );

    const client = await app.request("/widget/client.js", {
      headers: { Origin: "https://example.com" },
    });
    expect(client.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("redirects /widget/* to /u/widget/* when no widgetHandler is configured", async () => {
    const routes = createWidgetAssetRoutes({} as any);
    const app = new Hono().route("/", routes);

    const res = await app.request("/widget/authhero-widget.esm.js?v=abc");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "/u/widget/authhero-widget.esm.js?v=abc",
    );
    // CORS still applies to the redirect.
    const cors = await app.request("/widget/p-1.js", {
      headers: { Origin: "https://example.com" },
    });
    expect(cors.headers.get("access-control-allow-origin")).toBe("*");

    // client.js is still served inline, not redirected.
    const client = await app.request("/widget/client.js");
    expect(client.status).toBe(200);
    expect(client.headers.get("content-type")).toContain("javascript");
  });

  it("does not loop when neither /widget nor /u/widget is served", async () => {
    const { app } = await getTestServer();
    const res = await app.request("/widget/authhero-widget.esm.js");
    expect(res.status).toBe(302);
    const target = await app.request(res.headers.get("location")!);
    expect(target.status).toBe(404);
    expect(await target.json()).toMatchObject({
      error: "widget_not_configured",
    });
  });

  it("serves both widget URLs from a sub-app-only composition", async () => {
    const { env } = await getTestServer();
    const host = new Hono().route(
      "/",
      createWidgetAssetRoutes({
        dataAdapter: env.data,
        widgetHandler: (c) => c.text(`widget:${c.req.path}`),
      }),
    );

    expect(await (await host.request("/widget/a.js", {}, env)).text()).toBe(
      "widget:/u/widget/a.js",
    );
    expect(await (await host.request("/u/widget/a.js", {}, env)).text()).toBe(
      "widget:/u/widget/a.js",
    );
    expect((await host.request("/widget/client.js", {}, env)).status).toBe(200);
  });

  it("mounts /widget, the /u/widget alias and /u/continue on the app", async () => {
    const { app, env } = await getTestServer({
      widgetHandler: (c) => c.text(`widget:${c.req.path}`),
    });
    expect((await app.request("/widget/client.js")).status).toBe(200);
    // The classic login's asset routes are gone.
    expect((await app.request("/u/js/client.js", {}, env)).status).not.toBe(
      200,
    );
    expect((await app.request("/u/css/tailwind.css", {}, env)).status).not.toBe(
      200,
    );

    const neutral = await app.request("/widget/authhero-widget.esm.js");
    expect(await neutral.text()).toBe(
      "widget:/u/widget/authhero-widget.esm.js",
    );
    const legacy = await app.request("/u/widget/authhero-widget.esm.js");
    expect(await legacy.text()).toBe("widget:/u/widget/authhero-widget.esm.js");

    // A PENDING session is not awaiting continuation: the u2 handler sends
    // the browser to the u2 identifier screen (the catch-all would 400).
    const loginSession = await env.data.loginSessions.create("tenantId", {
      csrf_token: "csrf",
      authParams: { client_id: "clientId" },
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    } as any);
    const res = await app.request(
      `/u/continue?state=${loginSession.id}`,
      { headers: { "tenant-id": "tenantId" } },
      env,
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `/u/login/identifier?state=${encodeURIComponent(loginSession.id)}`,
    );
  });

  it("serves the widget login on /u as well as /u2", async () => {
    const { app, env } = await getTestServer();
    const loginSession = await env.data.loginSessions.create("tenantId", {
      csrf_token: "csrf",
      authParams: { client_id: "clientId" },
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    } as any);
    const state = encodeURIComponent(loginSession.id);
    const headers = { "tenant-id": "tenantId" };

    const identifier = await app.request(
      `/u/login/identifier?state=${state}`,
      { headers },
      env,
    );
    expect(identifier.status).toBe(200);

    // Same response on both prefixes (impersonate needs a user, so 400 here).
    for (const path of ["/login/identifier", "/impersonate", "/signup"]) {
      const u2 = await app.request(
        `/u2${path}?state=${state}`,
        { headers },
        env,
      );
      const u = await app.request(`/u${path}?state=${state}`, { headers }, env);
      expect(u.status).toBe(u2.status);
      expect(u.headers.get("location")).toBe(u2.headers.get("location"));
      if (u2.status === 200) {
        expect(u.headers.get("content-type")).toContain("text/html");
      }
    }

    // A hook redirect to /u/... lands on the same continuation as /u/...
    const res = await app.request(
      `/u/continue?state=${state}`,
      { headers },
      env,
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `/u/login/identifier?state=${state}`,
    );
  });
});
