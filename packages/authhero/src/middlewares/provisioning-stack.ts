import { Hono } from "hono";
import { createInMemoryCache } from "../adapters/cache/in-memory";
import { composeAuthData } from "../helpers/compose-auth-data";
import { createArchiveDestinations } from "../helpers/default-destinations";
import { CodeHookDestination } from "../helpers/outbox-destinations/code-hooks";
import { LogStreamDestination } from "../helpers/outbox-destinations/log-streams";
import { LogsDestination } from "../helpers/outbox-destinations/logs";
import { RegistrationFinalizerDestination } from "../helpers/outbox-destinations/registration-finalizer";
import { WebhookDestination } from "../helpers/outbox-destinations/webhooks";
import { getBaseData, setRequestData } from "../helpers/request-data";
import { serverTimingMiddleware } from "../helpers/server-timing";
import { createServiceToken } from "../helpers/service-token";
import { AuthHeroConfig, Bindings, Variables } from "../types";
import { applyConfigMiddleware } from "./apply-config";
import { outboxMiddleware } from "./outbox";

/**
 * The middleware that writes by an identity provider need, so that they run
 * the same user hooks, outbox events and logs whether they come from SCIM or
 * from a directory sync.
 */
export function useProvisioningStack(
  app: Hono<{ Bindings: Bindings; Variables: Variables }>,
  config: AuthHeroConfig,
): void {
  // Built once here rather than per request: the archive destinations validate
  // their config in the constructor, and `getDestinations` runs in the outbox
  // middleware's `finally` after the handler has committed. A bad config must
  // fail `init()`, not a request whose writes already succeeded.
  const archiveDestinations = createArchiveDestinations(config.outbox);

  app.use(applyConfigMiddleware(config));
  app.use(serverTimingMiddleware);
  app.use(
    outboxMiddleware({
      getOutbox: (ctx) => getBaseData(ctx, config.dataAdapter).outbox,
      getDestinations: (ctx) => {
        const base = getBaseData(ctx, config.dataAdapter);
        return [
          new LogsDestination(base.logs),
          new WebhookDestination(
            base.hooks,
            async (tenantId) => {
              const token = await createServiceToken(ctx, tenantId, "webhook");
              return token.access_token;
            },
            { webhookInvoker: config.webhookInvoker },
          ),
          new CodeHookDestination(base, ctx.env.codeExecutor, {
            logCapture: config.actionExecutionLogs,
          }),
          new RegistrationFinalizerDestination(base.users),
          ...(base.logStreams
            ? [new LogStreamDestination(base.logStreams)]
            : []),
          ...archiveDestinations,
        ];
      },
    }),
  );
  app.use(async (ctx, next) => {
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
      defaultTtl: config.dataAdapter.cache ? 300 : 0,
      nonBundleEntities: ["clients", "forms"],
    });
    setRequestData(ctx, data);
    return next();
  });
}
