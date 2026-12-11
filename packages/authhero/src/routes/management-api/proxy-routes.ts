import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  managementError,
  managementValidationHook,
  notFound,
} from "../../errors/management-api-error";
import { HTTPException } from "hono/http-exception";
import { Bindings, Variables } from "../../types";
import {
  proxyRouteInsertSchema,
  proxyRouteSchema,
  proxyRouteUpdateSchema,
} from "@authhero/adapter-interfaces";
import { defineRoute } from "../../utils/define-route";
import { enqueueControlPlaneSyncEvent } from "../../helpers/control-plane-sync-events";
import { requireTenantId, providedFields } from "./helpers";
import {
  mergeProxyRouteHandlers,
  ProxyRouteHandlersMergeResult,
  redactProxyRoute,
} from "../../helpers/proxy-route-secrets";

// Kept write-only values must be sent again when the write changes where the
// request goes, in the same style as the email provider credentials.
function resolveHandlers(merged: ProxyRouteHandlersMergeResult) {
  if ("missing" in merged) {
    throw managementError(
      400,
      `${merged.missing.join(", ")} must be provided when ${merged.changed.join(", ")} changes`,
      "invalid_body",
    );
  }
  return merged.handlers;
}

const listResponseSchema = z.object({
  proxy_routes: z.array(proxyRouteSchema),
  start: z.number(),
  limit: z.number(),
  length: z.number(),
});

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(0).optional(),
  per_page: z.coerce.number().int().min(1).max(200).optional(),
  custom_domain_id: z.string().optional(),
});

const idParamSchema = z.object({ id: z.string() });
const tenantHeaderSchema = z.object({ "tenant-id": z.string().optional() });

function requireProxyRoutes(ctx: { env: Bindings }) {
  const proxyRoutes = ctx.env.data.proxyRoutes;
  if (!proxyRoutes) {
    throw new HTTPException(501, {
      message: "Proxy routes adapter not configured",
    });
  }
  return proxyRoutes;
}

const listRoutes = defineRoute({
  route: createRoute({
    tags: ["proxy-routes"],
    method: "get",
    path: "/",
    request: {
      query: listQuerySchema,
      headers: tenantHeaderSchema,
    },
    security: [{ Bearer: ["read:proxy_routes"] }],
    responses: {
      200: {
        content: { "application/json": { schema: listResponseSchema } },
        description: "List of proxy routes",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const proxyRoutes = requireProxyRoutes(ctx);
    const q = ctx.req.valid("query");
    const result = await proxyRoutes.list(tenantId, {
      page: q.page,
      per_page: q.per_page,
      custom_domain_id: q.custom_domain_id,
    });
    return ctx.json({
      ...result,
      proxy_routes: result.proxy_routes.map(redactProxyRoute),
    });
  },
});

const getById = defineRoute({
  route: createRoute({
    tags: ["proxy-routes"],
    method: "get",
    path: "/{id}",
    request: {
      params: idParamSchema,
      headers: tenantHeaderSchema,
    },
    security: [{ Bearer: ["read:proxy_routes"] }],
    responses: {
      200: {
        content: { "application/json": { schema: proxyRouteSchema } },
        description: "A proxy route",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const proxyRoutes = requireProxyRoutes(ctx);
    const { id } = ctx.req.valid("param");
    const route = await proxyRoutes.get(tenantId, id);
    if (!route) throw notFound.proxyRoute();
    return ctx.json(redactProxyRoute(route));
  },
});

const postRoot = defineRoute({
  route: createRoute({
    tags: ["proxy-routes"],
    method: "post",
    path: "/",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object(proxyRouteInsertSchema.shape),
          },
        },
      },
      headers: tenantHeaderSchema,
    },
    security: [{ Bearer: ["create:proxy_routes"] }],
    responses: {
      201: {
        content: { "application/json": { schema: proxyRouteSchema } },
        description: "Created proxy route",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const proxyRoutes = requireProxyRoutes(ctx);
    const body = ctx.req.valid("json");
    const route = await proxyRoutes.create(tenantId, {
      ...body,
      handlers: resolveHandlers(mergeProxyRouteHandlers(body.handlers)),
    });
    enqueueControlPlaneSyncEvent(ctx, {
      tenantId,
      entity: "proxy_route",
      op: "created",
      aggregateId: route.id,
      payload: route,
    });
    return ctx.json(redactProxyRoute(route), { status: 201 });
  },
});

const patchById = defineRoute({
  route: createRoute({
    tags: ["proxy-routes"],
    method: "patch",
    path: "/{id}",
    request: {
      params: idParamSchema,
      body: {
        content: {
          "application/json": {
            schema: z.object(proxyRouteUpdateSchema.shape).partial(),
          },
        },
      },
      headers: tenantHeaderSchema,
    },
    security: [{ Bearer: ["update:proxy_routes"] }],
    responses: {
      200: {
        content: { "application/json": { schema: proxyRouteSchema } },
        description: "Updated proxy route",
      },
      400: {
        description:
          "A write-only value must be provided again because the write changes where it is sent",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const proxyRoutes = requireProxyRoutes(ctx);
    const { id } = ctx.req.valid("param");
    const body = await providedFields(ctx, ctx.req.valid("json"));
    let patch = body;
    if (body.handlers) {
      const existing = await proxyRoutes.get(tenantId, id);
      if (!existing) throw notFound.proxyRoute();
      patch = {
        ...body,
        handlers: resolveHandlers(
          mergeProxyRouteHandlers(body.handlers, existing.handlers),
        ),
      };
    }
    const ok = await proxyRoutes.update(tenantId, id, patch);
    if (!ok) throw notFound.proxyRoute();
    const updated = await proxyRoutes.get(tenantId, id);
    if (!updated) throw notFound.proxyRoute();
    enqueueControlPlaneSyncEvent(ctx, {
      tenantId,
      entity: "proxy_route",
      op: "updated",
      aggregateId: id,
      payload: updated,
    });
    return ctx.json(redactProxyRoute(updated));
  },
});

const deleteById = defineRoute({
  route: createRoute({
    tags: ["proxy-routes"],
    method: "delete",
    path: "/{id}",
    request: {
      params: idParamSchema,
      headers: tenantHeaderSchema,
    },
    security: [{ Bearer: ["delete:proxy_routes"] }],
    responses: {
      204: { description: "Deleted" },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const proxyRoutes = requireProxyRoutes(ctx);
    const { id } = ctx.req.valid("param");
    // Snapshot before delete so the sync event carries the pre-delete payload.
    const beforeDelete = await proxyRoutes.get(tenantId, id);
    const ok = await proxyRoutes.remove(tenantId, id);
    if (!ok) throw notFound.proxyRoute();
    if (beforeDelete) {
      enqueueControlPlaneSyncEvent(ctx, {
        tenantId,
        entity: "proxy_route",
        op: "deleted",
        aggregateId: id,
        payload: beforeDelete,
      });
    }
    return ctx.body(null, 204);
  },
});

export const proxyRoutesRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  listRoutes,
  getById,
  postRoot,
  patchById,
  deleteById,
] as const);
