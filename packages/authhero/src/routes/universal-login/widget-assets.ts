import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { AuthHeroConfig, Bindings, Variables } from "../../types";
import { clientJs } from "../../client/client-bundle";

/**
 * Location of the widget bundle and the shared client script the /u2 pages
 * load.
 */
export const WIDGET_ASSET_PATH = "/widget";
export const WIDGET_CLIENT_JS_PATH = `${WIDGET_ASSET_PATH}/client.js`;

/**
 * Alias path for the widget bundle. The published assets (`dist/assets/u/widget`),
 * the Cloudflare WfP forwarder and existing `widgetHandler`s
 * (`p.replace("/u/widget", "")`) still use it, so it outlived the classic
 * login at /u.
 */
const LEGACY_WIDGET_PATH = "/u/widget";

let legacyWidgetFallbackWarned = false;

function warnLegacyWidgetFallbackOnce() {
  if (legacyWidgetFallbackWarned) return;
  legacyWidgetFallbackWarned = true;
  console.warn(
    "[authhero] No widgetHandler is configured, so /widget/* redirects to /u/widget/*. Serve the @authhero/widget files at /widget/ or /u/widget/ (or set widgetHandler).",
  );
}

/**
 * Serves `/widget/client.js`, `/widget/*` and the `/u/widget/*` alias. The
 * configured `widgetHandler` is invoked with the request path in the
 * `/u/widget/*` form, so handlers that do `p.replace("/u/widget", "")` work on
 * both paths. Without a `widgetHandler`, `/widget/*` redirects to
 * `/u/widget/*`, where deployments that ship the widget as static files
 * (e.g. `dist/assets/u/widget`) serve it.
 */
export function createWidgetAssetRoutes(config: AuthHeroConfig) {
  const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

  // The widget files are public static assets. Allow any origin to load them,
  // so the admin (often on another origin) can use the same build the login
  // pages use. Module scripts are always fetched with CORS.
  const widgetCors = cors({ origin: "*", allowMethods: ["GET", "HEAD"] });
  app.use(`${WIDGET_ASSET_PATH}/*`, widgetCors);
  app.use(`${LEGACY_WIDGET_PATH}/*`, widgetCors);

  app.get(WIDGET_CLIENT_JS_PATH, (ctx: Context) =>
    ctx.text(clientJs, 200, {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=31536000, immutable",
    }),
  );

  const handler = config.widgetHandler;
  if (!handler) {
    // No handler: the widget is most likely deployed as static files under the
    // /u/widget/ path (e.g. a Cloudflare assets directory), which a
    // request for /widget/* never reaches. Redirect there instead of 404ing.
    // The widget loads its chunks relative to the entry module's final URL, so
    // only the entry file takes the redirect.
    app.get(`${WIDGET_ASSET_PATH}/*`, (ctx: Context) => {
      warnLegacyWidgetFallbackOnce();
      const url = new URL(ctx.req.url);
      const target =
        LEGACY_WIDGET_PATH +
        url.pathname.slice(WIDGET_ASSET_PATH.length) +
        url.search;
      return ctx.redirect(target, 302);
    });
    // Only reached when the static files aren't served in front of the app.
    app.get(`${LEGACY_WIDGET_PATH}/*`, (ctx: Context) =>
      ctx.json(
        {
          error: "widget_not_configured",
          message:
            "The AuthHero widget is not configured. Provide a widgetHandler in your AuthHeroConfig, or serve the @authhero/widget files at /widget/.",
        },
        404,
      ),
    );
    return app;
  }

  app.get(`${LEGACY_WIDGET_PATH}/*`, handler);

  // The handler runs in an inner app so it sees the /u/widget path.
  // That inner request gets a fresh Hono context, so copy the variables the
  // host middleware set on the outer context: the handler then sees the same
  // `ctx.var` on /widget/* as it does on /u/widget/*.
  const outerContexts = new WeakMap<Request, Context>();
  const inner = new Hono();
  inner.use("*", async (c, next) => {
    const outer = outerContexts.get(c.req.raw);
    if (outer) {
      for (const [key, value] of Object.entries(outer.var)) {
        c.set(key as never, value as never);
      }
    }
    await next();
  });
  inner.get(`${LEGACY_WIDGET_PATH}/*`, handler);
  app.get(`${WIDGET_ASSET_PATH}/*`, (ctx: Context) => {
    const url = new URL(ctx.req.url);
    url.pathname =
      LEGACY_WIDGET_PATH + url.pathname.slice(WIDGET_ASSET_PATH.length);
    // executionCtx throws outside a Workers-style runtime.
    let executionCtx: Parameters<typeof inner.fetch>[2];
    try {
      executionCtx = ctx.executionCtx;
    } catch {
      executionCtx = undefined;
    }
    const request = new Request(url, ctx.req.raw);
    outerContexts.set(request, ctx);
    return inner.fetch(request, ctx.env, executionCtx);
  });
  return app;
}
