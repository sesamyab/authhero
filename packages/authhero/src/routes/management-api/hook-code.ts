import { Bindings, Variables } from "../../types";
import {
  managementError,
  notFound,
  managementValidationHook,
} from "../../errors/management-api-error";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  HookCode,
  hookCodeInsertSchema,
  hookCodeSchema,
  LogTypes,
} from "@authhero/adapter-interfaces";
import { logMessage } from "../../helpers/logging";

import { defineRoute } from "../../utils/define-route";
import { requireTenantId } from "./helpers";

/**
 * Secrets are write-only. Responses list their names, the way Auth0 lists an
 * action's secrets. Writes take either a `{ NAME: value }` map, which replaces
 * the stored secrets, or the actions-style `[{ name, value? }]` list, where an
 * entry without a value keeps the stored value and a name left out is removed.
 * Leaving `secrets` out of a write keeps every stored secret.
 */
const hookCodeSecretNameSchema = z.object({ name: z.string() });

const hookCodeSecretsWriteSchema = z.union([
  z.record(z.string(), z.string()),
  z.array(z.object({ name: z.string(), value: z.string().optional() })),
]);

const hookCodeWriteSchema = hookCodeInsertSchema.extend({
  secrets: hookCodeSecretsWriteSchema.optional(),
});

const hookCodePublicSchema = hookCodeSchema.extend({
  secrets: z.array(hookCodeSecretNameSchema).optional(),
});

const hookCodeResponseSchema = hookCodePublicSchema.extend({
  deploymentStatus: z.enum(["deployed", "failed", "not_required"]),
  deploymentError: z.string().optional(),
});

type HookCodeSecretsWrite = z.infer<typeof hookCodeSecretsWriteSchema>;

function toPublicHookCode(hookCode: HookCode) {
  const { secrets, ...rest } = hookCode;
  return {
    ...rest,
    ...(secrets
      ? { secrets: Object.keys(secrets).map((name) => ({ name })) }
      : {}),
  };
}

// Assigning `__proto__` changes an object's prototype instead of adding a key,
// so it can't be a secret name.
const RESERVED_SECRET_NAME = "__proto__";

function rejectReservedName(name: string) {
  if (name === RESERVED_SECRET_NAME) {
    throw managementError(
      400,
      `${RESERVED_SECRET_NAME} is not a valid secret name`,
      "invalid_body",
    );
  }
}

function resolveSecrets(
  secrets: HookCodeSecretsWrite | undefined,
  stored: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (secrets === undefined) return undefined;
  if (!Array.isArray(secrets)) {
    Object.keys(secrets).forEach(rejectReservedName);
    return secrets;
  }

  const resolved: Record<string, string> = {};
  for (const { name, value } of secrets) {
    rejectReservedName(name);
    // Own-property lookup: a secret named `toString` or `constructor` must not
    // resolve to an inherited function.
    const next =
      value ??
      (stored && Object.hasOwn(stored, name) ? stored[name] : undefined);
    if (next === undefined) {
      throw managementError(
        400,
        `Secret ${name} has no stored value, so a value is required`,
        "invalid_body",
      );
    }
    resolved[name] = next;
  }
  return resolved;
}
const postRoot = defineRoute({
  route: createRoute({
    tags: ["hook-code"],
    method: "post",
    path: "/",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: hookCodeWriteSchema,
          },
        },
      },
    },
    security: [
      {
        Bearer: ["create:hooks"],
      },
    ],
    responses: {
      201: {
        content: {
          "application/json": {
            schema: hookCodeResponseSchema,
          },
        },
        description: "The created hook code",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const body = ctx.req.valid("json");

    const hookCode = await ctx.env.data.hookCode.create(tenantId, {
      code: body.code,
      secrets: resolveSecrets(body.secrets, undefined),
    });

    // Deploy to execution environment if supported
    let deploymentStatus: "deployed" | "failed" | "not_required" =
      "not_required";
    let deploymentError: string | undefined;

    if (ctx.env.codeExecutor?.deploy) {
      try {
        await ctx.env.codeExecutor.deploy(hookCode.id, body.code);
        deploymentStatus = "deployed";
      } catch (err) {
        deploymentStatus = "failed";
        deploymentError = err instanceof Error ? err.message : String(err);
        await logMessage(ctx, tenantId, {
          type: LogTypes.FAILED_HOOK,
          description: `Failed to deploy hook code ${hookCode.id}: ${deploymentError}`,
        });
      }
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Create hook code",
      targetType: "hook_code",
      targetId: hookCode.id,
    });

    return ctx.json(
      { ...toPublicHookCode(hookCode), deploymentStatus, deploymentError },
      { status: 201 },
    );
  },
});

const getById = defineRoute({
  route: createRoute({
    tags: ["hook-code"],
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
        Bearer: ["read:hooks"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: hookCodePublicSchema,
          },
        },
        description: "The hook code",
      },
      404: {
        description: "Hook code not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");

    const hookCode = await ctx.env.data.hookCode.get(tenantId, id);

    if (!hookCode) {
      throw notFound.hookCode();
    }

    return ctx.json(toPublicHookCode(hookCode));
  },
});

const putById = defineRoute({
  route: createRoute({
    tags: ["hook-code"],
    method: "put",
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
            schema: hookCodeWriteSchema,
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:hooks"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: hookCodeResponseSchema,
          },
        },
        description: "The updated hook code",
      },
      404: {
        description: "Hook code not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const body = ctx.req.valid("json");

    const existing = await ctx.env.data.hookCode.get(tenantId, id);
    if (!existing) {
      throw notFound.hookCode();
    }

    const updated = await ctx.env.data.hookCode.update(tenantId, id, {
      code: body.code,
      secrets: resolveSecrets(body.secrets, existing.secrets),
    });
    if (!updated) {
      throw notFound.hookCode();
    }

    const hookCode = await ctx.env.data.hookCode.get(tenantId, id);
    if (!hookCode) {
      throw notFound.hookCode();
    }

    // Re-deploy to execution environment if supported
    let deploymentStatus: "deployed" | "failed" | "not_required" =
      "not_required";
    let deploymentError: string | undefined;

    if (body.code !== undefined && ctx.env.codeExecutor?.deploy) {
      try {
        await ctx.env.codeExecutor.deploy(id, body.code);
        deploymentStatus = "deployed";
      } catch (err) {
        deploymentStatus = "failed";
        deploymentError = err instanceof Error ? err.message : String(err);
        await logMessage(ctx, tenantId, {
          type: LogTypes.FAILED_HOOK,
          description: `Failed to deploy hook code ${id}: ${deploymentError}`,
        });
      }
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update hook code",
      targetType: "hook_code",
      targetId: id,
    });

    return ctx.json({
      ...toPublicHookCode(hookCode),
      deploymentStatus,
      deploymentError,
    });
  },
});

const deleteById = defineRoute({
  route: createRoute({
    tags: ["hook-code"],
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
        Bearer: ["delete:hooks"],
      },
    ],
    responses: {
      200: {
        description: "Hook code deleted",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");

    const result = await ctx.env.data.hookCode.remove(tenantId, id);

    if (!result) {
      throw notFound.hookCode();
    }

    // Remove from execution environment if supported
    if (ctx.env.codeExecutor?.remove) {
      try {
        await ctx.env.codeExecutor.remove(id);
      } catch (err) {
        await logMessage(ctx, tenantId, {
          type: LogTypes.FAILED_HOOK,
          description: `Failed to remove hook worker ${id}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Delete hook code",
      targetType: "hook_code",
      targetId: id,
    });

    return ctx.text("OK");
  },
});

export const hookCodeRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  postRoot,
  getById,
  putById,
  deleteById,
] as const);
