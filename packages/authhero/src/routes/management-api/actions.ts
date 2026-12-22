import { Bindings, Variables } from "../../types";
import {
  conflict,
  notFound,
  managementValidationHook,
} from "../../errors/management-api-error";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  Action,
  ActionVersion,
  actionInsertSchema,
  actionResponseSchema,
  actionVersionSchema,
  DataAdapters,
  LogTypes,
  escapeLuceneValue,
} from "@authhero/adapter-interfaces";
import { logMessage } from "../../helpers/logging";
import { querySchema } from "../../types/auth0/Query";
import { parseSort } from "../../utils/sort";
import { HTTPException } from "hono/http-exception";
import { requireVerifiedAction } from "../../helpers/action-verification";
import { actionGenerationRoutes } from "./action-generation";

import { defineRoute } from "../../utils/define-route";
import { requireTenantId, withTotals, withNext, listResponse } from "./helpers";
const actionsWithTotalsSchema = withTotals({
  actions: z.array(actionResponseSchema),
});

const actionsWithNextSchema = withNext({
  actions: z.array(actionResponseSchema),
});

const AUTH0_TO_INTERNAL_TRIGGER: Record<string, string> = {
  "post-login": "post-user-login",
};

function toInternalTriggerId(triggerId: string): string {
  return AUTH0_TO_INTERNAL_TRIGGER[triggerId] || triggerId;
}

const versionsResponseSchema = z.object({
  versions: z.array(actionVersionSchema),
});

const versionsWithTotalsSchema = withTotals({
  versions: z.array(actionVersionSchema),
});

/**
 * The action as recorded in an audit event's entity state.
 *
 * `secrets` is an array, so the recursive redaction in `logMessage` doesn't
 * reach into it. Strip the values here — the same strip every response already
 * does — so the names survive (a reviewer can still see which secrets the
 * action carried) while the values never leave the database.
 */
function auditState(action: Action): Record<string, unknown> {
  return {
    ...action,
    secrets: action.secrets?.map((s) => ({ name: s.name })),
  };
}

function snapshotActionVersion(
  data: DataAdapters,
  tenant_id: string,
  action: Action,
  deployed: boolean,
): Promise<ActionVersion> {
  return data.actionVersions.create(tenant_id, {
    action_id: action.id,
    code: action.code,
    runtime: action.runtime,
    secrets: action.secrets,
    dependencies: action.dependencies,
    supported_triggers: action.supported_triggers,
    deployed,
  });
}
const getRoot = defineRoute({
  route: createRoute({
    tags: ["actions"],
    method: "get",
    path: "/",
    request: {
      query: querySchema,
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["read:actions"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              z.array(actionResponseSchema),
              actionsWithTotalsSchema,
              actionsWithNextSchema,
            ]),
          },
        },
        description: "List of actions",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { page, per_page, include_totals, sort, q, from, take } =
      ctx.req.valid("query");

    const result = await ctx.env.data.actions.list(tenantId, {
      page,
      per_page,
      include_totals,
      sort: parseSort(sort),
      q,
      from,
      take,
    });

    // Strip secret values from response
    const actions = result.actions.map((action) => ({
      ...action,
      secrets: action.secrets?.map((s) => ({ name: s.name })),
    }));

    // Checkpoint (from/take): { actions, next }. Checkpoint is an authhero
    // extension here; Auth0 pages this endpoint by offset only.
    if (from !== undefined || take !== undefined) {
      return ctx.json({ actions: actions, next: result.next });
    }

    return ctx.json(
      listResponse(include_totals, { ...result, actions }, "actions"),
    );
  },
});

const postRoot = defineRoute({
  route: createRoute({
    tags: ["actions"],
    method: "post",
    path: "/",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: actionInsertSchema,
          },
        },
      },
    },
    security: [
      {
        Bearer: ["create:actions"],
      },
    ],
    responses: {
      201: {
        content: {
          "application/json": {
            schema: actionResponseSchema,
          },
        },
        description: "The created action",
      },
      400: { description: "Action source failed static verification" },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const body = ctx.req.valid("json");

    if (ctx.env.actionCodeGenerator && !(body.inherit && !body.code.trim())) {
      requireVerifiedAction(body.code, body.supported_triggers);
    }
    const action = await ctx.env.data.actions.create(tenantId, body);

    // Deploy to execution environment if supported. Track success so the
    // snapshot reflects what's actually live in the executor — a failed
    // deploy must not overwrite a previously-deployed snapshot.
    let deployed = false;
    if (ctx.env.codeExecutor?.deploy) {
      try {
        await ctx.env.codeExecutor.deploy(action.id, body.code);
        deployed = true;
      } catch (err) {
        await logMessage(ctx, tenantId, {
          type: LogTypes.FAILED_HOOK,
          description: `Failed to deploy action ${action.id}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    } else {
      // No executor configured — treat as deployed since there's nothing
      // to deploy to and the action row is the source of truth.
      deployed = true;
    }

    await snapshotActionVersion(ctx.env.data, tenantId, action, deployed);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Create action",
      targetType: "action",
      targetId: action.id,
      afterState: auditState(action),
    });

    return ctx.json(action, { status: 201 });
  },
});

const getById = defineRoute({
  route: createRoute({
    tags: ["actions"],
    method: "get",
    path: "/{id}",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["read:actions"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: actionResponseSchema,
          },
        },
        description: "An action",
      },
      404: {
        description: "Action not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");

    const action = await ctx.env.data.actions.get(tenantId, id);

    if (!action) {
      throw notFound.action();
    }

    // Strip secret values from response
    return ctx.json({
      ...action,
      secrets: action.secrets?.map((s) => ({ name: s.name })),
    });
  },
});

const patchById = defineRoute({
  route: createRoute({
    tags: ["actions"],
    method: "patch",
    path: "/{id}",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        id: z.string(),
      }),
      body: {
        content: {
          "application/json": {
            schema: actionInsertSchema.partial(),
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:actions"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: actionResponseSchema,
          },
        },
        description: "The updated action",
      },
      400: { description: "Action source failed static verification" },
      404: {
        description: "Action not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const body = ctx.req.valid("json");

    const existing = await ctx.env.data.actions.get(tenantId, id);

    if (!existing) throw notFound.action();
    if (
      ctx.env.actionCodeGenerator &&
      !(
        (body.inherit ?? existing.inherit) &&
        !(body.code ?? existing.code).trim()
      ) &&
      (body.code !== undefined ||
        body.supported_triggers !== undefined ||
        body.inherit === false)
    ) {
      requireVerifiedAction(
        body.code ?? existing.code,
        body.supported_triggers ?? existing.supported_triggers,
      );
    }
    const updated = await ctx.env.data.actions.update(tenantId, id, body);
    if (!updated) {
      throw notFound.action();
    }

    const action = await ctx.env.data.actions.get(tenantId, id);
    if (!action) {
      throw notFound.action();
    }

    // Re-deploy if code changed. PATCH effectively double-deploys when
    // followed by an explicit POST /deploy, but snapshotting here keeps
    // version history aligned with what's actually live in the executor.
    if (body.code !== undefined && ctx.env.codeExecutor?.deploy) {
      let deployed = false;
      try {
        await ctx.env.codeExecutor.deploy(id, body.code);
        deployed = true;
      } catch (err) {
        await logMessage(ctx, tenantId, {
          type: LogTypes.FAILED_HOOK,
          description: `Failed to deploy action ${id}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      await snapshotActionVersion(ctx.env.data, tenantId, action, deployed);
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update action",
      targetType: "action",
      targetId: id,
      ...(existing ? { beforeState: auditState(existing) } : {}),
      afterState: auditState(action),
    });

    return ctx.json({
      ...action,
      secrets: action.secrets?.map((s) => ({ name: s.name })),
    });
  },
});

const deleteById = defineRoute({
  route: createRoute({
    tags: ["actions"],
    method: "delete",
    path: "/{id}",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["delete:actions"],
      },
    ],
    responses: {
      200: {
        description: "Action deleted",
      },
      404: {
        description: "Action not found",
      },
      409: {
        description: "Action is bound to a trigger and cannot be deleted",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");

    // First, so an action the caller can't see is not found, bound or not.
    const existing = await ctx.env.data.actions.get(tenantId, id);
    if (!existing) {
      throw notFound.action();
    }

    // Check if action is bound to any triggers via hooks
    const hooks = await ctx.env.data.hooks.list(tenantId, {
      q: `code_id:${escapeLuceneValue(id)}`,
    });
    if (hooks.hooks.length > 0) {
      throw conflict.other(
        "Action is bound to a trigger. Remove the binding before deleting.",
      );
    }

    // A token exchange profile runs its action by id, and the id cannot be
    // changed on the profile, so the action must outlive the profile.
    const profiles = await ctx.env.data.tokenExchangeProfiles?.list(tenantId);
    if (profiles?.some((profile) => profile.action_id === id)) {
      throw conflict.other(
        "Action is used by a token exchange profile. Delete the profile before deleting the action.",
      );
    }

    const result = await ctx.env.data.actions.remove(tenantId, id);
    if (!result) {
      throw notFound.action();
    }

    await ctx.env.data.actionVersions.removeForAction(tenantId, id);

    // Remove from execution environment if supported
    if (ctx.env.codeExecutor?.remove) {
      try {
        await ctx.env.codeExecutor.remove(id);
      } catch (err) {
        await logMessage(ctx, tenantId, {
          type: LogTypes.FAILED_HOOK,
          description: `Failed to remove action worker ${id}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Delete action",
      targetType: "action",
      targetId: id,
      // A delete has no after state — consumers fall back to `before`.
      beforeState: auditState(existing),
    });

    return ctx.text("OK");
  },
});

const postByIdDeploy = defineRoute({
  route: createRoute({
    tags: ["actions"],
    method: "post",
    path: "/{id}/deploy",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["update:actions"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: actionResponseSchema,
          },
        },
        description: "The deployed action",
      },
      400: { description: "Action source failed static verification" },
      404: {
        description: "Action not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");

    const action = await ctx.env.data.actions.get(tenantId, id);
    if (!action) {
      throw notFound.action();
    }

    // Deploy to execution environment
    if (
      ctx.env.actionCodeGenerator &&
      !(action.inherit && !action.code.trim())
    ) {
      requireVerifiedAction(action.code, action.supported_triggers);
    }
    if (ctx.env.codeExecutor?.deploy) {
      try {
        await ctx.env.codeExecutor.deploy(id, action.code);
      } catch (err) {
        await logMessage(ctx, tenantId, {
          type: LogTypes.FAILED_HOOK,
          description: `Failed to deploy action ${id}: ${err instanceof Error ? err.message : String(err)}`,
        });
        throw new HTTPException(500, {
          message: `Deployment failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    const deployedAt = new Date().toISOString();
    await ctx.env.data.actions.update(tenantId, id, {
      status: "built",
      deployed_at: deployedAt,
    });

    // Reached only after a successful executor deploy (or none configured).
    await snapshotActionVersion(ctx.env.data, tenantId, action, true);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Deploy action",
      targetType: "action",
      targetId: id,
      beforeState: auditState(action),
      afterState: auditState({
        ...action,
        status: "built",
        deployed_at: deployedAt,
      }),
    });

    return ctx.json({
      ...action,
      status: "built" as const,
      secrets: action.secrets?.map((s) => ({ name: s.name })),
    });
  },
});

const getByActionIdVersions = defineRoute({
  route: createRoute({
    tags: ["actions"],
    method: "get",
    path: "/{actionId}/versions",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        actionId: z.string(),
      }),
      query: querySchema,
    },
    security: [
      {
        Bearer: ["read:actions"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([versionsResponseSchema, versionsWithTotalsSchema]),
          },
        },
        description: "List of action versions",
      },
      404: {
        description: "Action not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { actionId } = ctx.req.valid("param");
    const { page, per_page, include_totals, sort } = ctx.req.valid("query");

    const action = await ctx.env.data.actions.get(tenantId, actionId);
    if (!action) {
      throw notFound.action();
    }

    const result = await ctx.env.data.actionVersions.list(tenantId, actionId, {
      page,
      per_page,
      include_totals,
      sort: parseSort(sort),
    });

    const versions = result.versions.map((v) => ({
      ...v,
      secrets: v.secrets?.map((s) => ({ name: s.name })),
    }));

    if (!include_totals) {
      return ctx.json({ versions });
    }

    return ctx.json({ ...result, versions });
  },
});

const getByActionIdVersionsById = defineRoute({
  route: createRoute({
    tags: ["actions"],
    method: "get",
    path: "/{actionId}/versions/{id}",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        actionId: z.string(),
        id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["read:actions"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: actionVersionSchema,
          },
        },
        description: "Action version",
      },
      404: {
        description: "Action version not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { actionId, id } = ctx.req.valid("param");

    const version = await ctx.env.data.actionVersions.get(
      tenantId,
      actionId,
      id,
    );
    if (!version) {
      throw notFound.actionVersion();
    }

    return ctx.json({
      ...version,
      secrets: version.secrets?.map((s) => ({ name: s.name })),
    });
  },
});

const postByActionIdVersionsByIdDeploy = defineRoute({
  route: createRoute({
    tags: ["actions"],
    method: "post",
    path: "/{actionId}/versions/{id}/deploy",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        actionId: z.string(),
        id: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["update:actions"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: actionResponseSchema,
          },
        },
        description: "The action after rollback",
      },
      400: { description: "Action source failed static verification" },
      404: {
        description: "Action version not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { actionId, id } = ctx.req.valid("param");

    const version = await ctx.env.data.actionVersions.get(
      tenantId,
      actionId,
      id,
    );
    if (!version) {
      throw notFound.actionVersion();
    }

    const existing = await ctx.env.data.actions.get(tenantId, actionId);

    if (ctx.env.actionCodeGenerator) {
      requireVerifiedAction(
        version.code,
        version.supported_triggers ?? existing?.supported_triggers,
      );
    }
    if (ctx.env.codeExecutor?.deploy) {
      try {
        await ctx.env.codeExecutor.deploy(actionId, version.code);
      } catch (err) {
        await logMessage(ctx, tenantId, {
          type: LogTypes.FAILED_HOOK,
          description: `Failed to roll back action ${actionId} to version ${id}: ${err instanceof Error ? err.message : String(err)}`,
        });
        throw new HTTPException(500, {
          message: `Rollback failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    await ctx.env.data.actions.update(tenantId, actionId, {
      code: version.code,
      runtime: version.runtime,
      secrets: version.secrets,
      dependencies: version.dependencies,
      supported_triggers: version.supported_triggers,
      status: "built",
      deployed_at: new Date().toISOString(),
    });

    const updated = await ctx.env.data.actions.get(tenantId, actionId);
    if (!updated) {
      throw notFound.action();
    }

    await snapshotActionVersion(ctx.env.data, tenantId, updated, true);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: `Roll back action to version ${version.number}`,
      targetType: "action",
      targetId: actionId,
      ...(existing ? { beforeState: auditState(existing) } : {}),
      afterState: auditState(updated),
    });

    return ctx.json({
      ...updated,
      secrets: updated.secrets?.map((s) => ({ name: s.name })),
    });
  },
});

const postByIdTest = defineRoute({
  route: createRoute({
    tags: ["actions"],
    method: "post",
    path: "/{id}/test",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({ id: z.string() }),
      body: {
        content: {
          "application/json": {
            schema: z.object({
              trigger_id: z.string().optional(),
              event: z.record(z.string(), z.unknown()).optional(),
            }),
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:actions"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.object({
              success: z.boolean(),
              error: z.string().optional(),
              duration_ms: z.number(),
              api_calls: z.array(
                z.object({
                  method: z.string(),
                  args: z.array(z.unknown()),
                }),
              ),
              logs: z.array(
                z.object({
                  level: z.enum(["log", "info", "warn", "error", "debug"]),
                  message: z.string(),
                }),
              ),
            }),
          },
        },
        description: "Test run result",
      },
      404: { description: "Action not found" },
      503: { description: "Code executor not configured" },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const body = ctx.req.valid("json");

    const codeExecutor = ctx.env.codeExecutor;
    if (!codeExecutor) {
      throw new HTTPException(503, {
        message: "Code executor not configured",
      });
    }

    const action = await ctx.env.data.actions.get(tenantId, id);
    if (!action) {
      throw notFound.action();
    }

    const rawTriggerId =
      body.trigger_id ?? action.supported_triggers?.[0]?.id ?? "post-login";
    const triggerId = toInternalTriggerId(rawTriggerId);

    const secrets = action.secrets?.reduce<Record<string, string>>((acc, s) => {
      if (s.value !== undefined) acc[s.name] = s.value;
      return acc;
    }, {});

    const result = await codeExecutor.execute({
      code: action.code,
      hookCodeId: action.id,
      triggerId,
      event: { ...(body.event ?? {}), secrets: secrets ?? {} },
      timeoutMs: 5000,
    });

    return ctx.json({
      success: result.success,
      error: result.error,
      duration_ms: result.durationMs,
      api_calls: result.apiCalls,
      logs: result.logs ?? [],
    });
  },
});

export const actionsRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  getRoot,
  postRoot,
  ...actionGenerationRoutes,
  getById,
  patchById,
  deleteById,
  postByIdDeploy,
  getByActionIdVersions,
  getByActionIdVersionsById,
  postByActionIdVersionsByIdDeploy,
  postByIdTest,
] as const);
