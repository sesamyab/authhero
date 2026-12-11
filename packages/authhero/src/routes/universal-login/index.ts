import { OpenAPIHono } from "@hono/zod-openapi";
import { Context } from "hono";
import { cors } from "hono/cors";
import { AuthHeroConfig, Bindings, Variables } from "../../types";
import { identifierRoutes } from "./identifier";
import { enterCodeRoutes } from "./otp-challenge";
import { enterPasswordRoutes } from "./enter-password";
import { signupRoutes } from "./signup";
import { resetPasswordRoutes } from "./reset-password";
import { forgotPasswordRoutes } from "./forgot-password";
import { accountRoutes } from "./account";
import { accountChangeEmailRoutes } from "./account-change-email";
import { changeEmailVerifyRoutes } from "./account-change-email-verify";
import { changeEmailConfirmationRoutes } from "./account-change-email-confirmation";
import { composeAuthData } from "../../helpers/compose-auth-data";
import { createInMemoryCache } from "../../adapters/cache/in-memory";
import { applyConfigMiddleware } from "../../middlewares/apply-config";
import { getBaseData, setRequestData } from "../../helpers/request-data";
import { serverTimingMiddleware } from "../../helpers/server-timing";
import { preSignupRoutes } from "./pre-signup";
import { invalidSessionRoutes } from "./invalid-session";
import { infoRoutes } from "./info";
import { validateEmailRoutes } from "./validate-email";
import { preSignupSentRoutes } from "./pre-signup-sent";
import { tenantMiddleware } from "../../middlewares/tenant";
import { clientInfoMiddleware } from "../../middlewares/client-info";
import { outboxMiddleware } from "../../middlewares/outbox";
import { LogsDestination } from "../../helpers/outbox-destinations/logs";
import { LogStreamDestination } from "../../helpers/outbox-destinations/log-streams";
import { createArchiveDestinations } from "../../helpers/default-destinations";
import { WebhookDestination } from "../../helpers/outbox-destinations/webhooks";
import { CodeHookDestination } from "../../helpers/outbox-destinations/code-hooks";
import { RegistrationFinalizerDestination } from "../../helpers/outbox-destinations/registration-finalizer";
import { createServiceToken } from "../../helpers/service-token";
import { tailwindCss } from "../../styles";
import { clientJs } from "../../client/client-bundle";
import { formNodeRoutes } from "./form-node";
import { impersonateRoutes } from "./impersonate";
import { continueRoutes } from "./continue";
import { errorRoutes } from "./error";
import { createUniversalLoginErrorHandler } from "./error-handler";
import { frameAncestorsMiddleware } from "./embed";
import { preScreenMiddleware } from "./pre-screen-gates";
import {
  CLASSIC_LOGIN_DEPRECATION_HEADER,
  warnClassicLoginUsed,
} from "../../helpers/login-version";

export default function create(config: AuthHeroConfig) {
  // Built once here rather than per request: the archive destinations validate
  // their config in the constructor, and `getDestinations` runs in the outbox
  // middleware's `finally` after the handler has committed. A bad config must
  // fail `init()`, not a request whose writes already succeeded.
  const archiveDestinations = createArchiveDestinations(config.outbox);
  const app = new OpenAPIHono<{
    Bindings: Bindings;
    Variables: Variables;
  }>();

  // TTL strategy: if using provided cache adapter, use longer TTL; if request-scoped, use 0
  const defaultTtl = config.dataAdapter.cache ? 300 : 0; // 5 minutes for persistent, 0 for request-scoped

  // Render a branded error page for all errors (except redirects)
  app.onError(createUniversalLoginErrorHandler());

  // Login pages deny framing unless the session is embedded (see embed.ts).
  app.use("*", frameAncestorsMiddleware);

  // Handle CSS route separately to avoid unnecessary middleware
  app.get("/css/tailwind.css", async (ctx: Context) => {
    const css = tailwindCss;

    return ctx.text(css, 200, {
      "content-type": "text/css; charset=utf-8",
      "cache-control": "public, max-age=31536000, immutable",
    });
  });

  // Handle client-side JavaScript bundle
  app.get("/js/client.js", async (ctx: Context) => {
    return ctx.text(clientJs, 200, {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "public, max-age=31536000, immutable",
    });
  });

  // Widget static file serving
  // If widgetHandler is provided in config, use it to serve widget files
  // Otherwise, return a helpful 404 error explaining how to configure it
  // The widget files are public static assets. Allow any origin to load them,
  // so the admin (often on another origin) can use the same build the login
  // pages use. Module scripts are always fetched with CORS.
  app.use("/widget/*", cors({ origin: "*", allowMethods: ["GET", "HEAD"] }));
  if (config.widgetHandler) {
    app.get("/widget/*", config.widgetHandler);
  } else {
    app.get("/widget/*", async (ctx: Context) => {
      return ctx.json(
        {
          error: "widget_not_configured",
          message:
            "The AuthHero widget is not configured. Provide a widgetHandler in your AuthHeroConfig to serve widget files from @authhero/widget package.",
        },
        404,
      );
    });
  }

  app
    .use(applyConfigMiddleware(config))
    .use(serverTimingMiddleware)
    .use(
      outboxMiddleware({
        getOutbox: (ctx) => getBaseData(ctx, config.dataAdapter).outbox,
        getDestinations: (ctx) => {
          const base = getBaseData(ctx, config.dataAdapter);
          return [
            new LogsDestination(base.logs),
            ...(base.logStreams
              ? [new LogStreamDestination(base.logStreams)]
              : []),
            new WebhookDestination(base.hooks, async (tenantId) => {
              const token = await createServiceToken(ctx, tenantId, "webhook");
              return token.access_token;
            }),
            new CodeHookDestination(ctx.env.data, ctx.env.codeExecutor, {
              logCapture: ctx.env.actionExecutionLogs,
            }),
            new RegistrationFinalizerDestination(base.users),
            // Archive last: the relay stops the destination loop on first
            // failure, so an archive outage must not block real delivery.
            ...archiveDestinations,
          ];
        },
      }),
    )
    .use(async (ctx, next) => {
      // Create the fallback cache per-request so request-scoped state never
      // leaks across universal-login requests. A configured persistent cache
      // is shared intentionally; only the in-memory fallback is per-request.
      // Mirrors the auth-api middleware.
      const cacheAdapter =
        config.dataAdapter.cache ||
        createInMemoryCache({
          defaultTtlSeconds: 0,
          maxEntries: 100,
          cleanupIntervalMs: 0,
        });

      const data = composeAuthData({
        ctx,
        rawData: getBaseData(ctx, config.dataAdapter),
        cacheAdapter,
        defaultTtl,
        // `clients` kept in L2 — see auth-api comment for the pre-prefetch
        // getByClientId rationale.
        nonBundleEntities: [
          "clients",
          "customDomains",
          "roles",
          "organizations",
          "forms",
          "customText",
          "universalLoginTemplates",
        ],
      });
      setRequestData(ctx, data);
      return next();
    })
    .use(clientInfoMiddleware)
    .use(tenantMiddleware)
    .use(async (ctx, next) => {
      // The classic login is deprecated and removed in 1.0 (#1742).
      await next();
      // On the final response, so handlers that return a fresh Response
      // (redirects) carry it too. Some Responses have immutable headers.
      try {
        ctx.res.headers.set("Deprecation", CLASSIC_LOGIN_DEPRECATION_HEADER);
      } catch {
        ctx.res = new Response(ctx.res.body, ctx.res);
        ctx.res.headers.set("Deprecation", CLASSIC_LOGIN_DEPRECATION_HEADER);
      }
      // Only once the route has loaded a login session: that validates the
      // tenant, which a bare `tenant-id` header does not.
      if (ctx.var.loginSession && ctx.var.tenant_id) {
        warnClassicLoginUsed(ctx.var.tenant_id);
      }
    });

  // The `pre-screen` trigger on the classic pages that have a u2 screen. The
  // account page's only submission (unlink) is gated in its handler, after
  // the CSRF check.
  const classicScreens: Array<[string, string, { submit?: boolean }]> = [
    ["/account", "account", { submit: false }],
    ["/account/change-email", "account-change-email", {}],
    ["/account/change-email-verify", "account-change-email-verify", {}],
    ["/login/identifier", "identifier", {}],
    ["/login/email-otp-challenge", "email-otp-challenge", {}],
    ["/login/sms-otp-challenge", "sms-otp-challenge", {}],
    ["/enter-password", "enter-password", {}],
    ["/invalid-session", "invalid-session", {}],
    ["/reset-password", "reset-password", {}],
    ["/forgot-password", "forgot-password", {}],
    ["/signup", "signup", {}],
    ["/impersonate", "impersonate", {}],
  ];
  for (const [path, screenId, options] of classicScreens) {
    app.use(path, preScreenMiddleware(screenId, options));
  }

  const universalApp = app
    .route("/info", infoRoutes)
    .route("/account", accountRoutes)
    .route("/account/change-email", accountChangeEmailRoutes)
    .route("/account/change-email-verify", changeEmailVerifyRoutes)
    .route("/account/change-email-confirmation", changeEmailConfirmationRoutes)
    .route("/login/identifier", identifierRoutes)
    .route("/login/email-otp-challenge", enterCodeRoutes)
    .route("/login/sms-otp-challenge", enterCodeRoutes)
    .route("/enter-password", enterPasswordRoutes)
    .route("/invalid-session", invalidSessionRoutes)
    .route("/pre-signup", preSignupRoutes)
    .route("/pre-signup-sent", preSignupSentRoutes)
    .route("/reset-password", resetPasswordRoutes)
    .route("/forgot-password", forgotPasswordRoutes)
    .route("/validate-email", validateEmailRoutes)
    .route("/signup", signupRoutes)
    .route("/impersonate", impersonateRoutes)
    .route("/forms", formNodeRoutes)
    .route("/continue", continueRoutes)
    .route("/error", errorRoutes);

  universalApp.doc("/spec", {
    openapi: "3.0.0",
    info: {
      version: "1.0.0",
      title: "Universal login",
    },
  });

  return universalApp;
}
