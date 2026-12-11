import { Bindings, Variables } from "../../types";
import {
  conflict,
  managementError,
  managementValidationHook,
  notFound,
} from "../../errors/management-api-error";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  emailProviderSchema,
  LogTypes,
  trimCredentialFields,
} from "@authhero/adapter-interfaces";
import { logMessage } from "../../helpers/logging";
import { defineRoute } from "../../utils/define-route";
import { requireTenantId, providedFields } from "./helpers";
import {
  mergeEmailProviderCredentials,
  normalizeEmailProviderCredentialWrites,
  stripEmailProviderSecrets,
} from "../../helpers/email-provider-secrets";

/**
 * Provider-issued keys in `credentials` that get leading/trailing whitespace
 * trimmed on write (a pasted key often carries a trailing newline).
 * `smtp_pass` is left as sent: it is a password someone chose.
 */
const TRIMMED_CREDENTIAL_KEYS = [
  "api_key",
  "accessKeyId",
  "secretAccessKey",
  "clientSecret",
  "connectionString",
] as const;

const getRoot = defineRoute({
  route: createRoute({
    tags: ["emails"],
    method: "get",
    path: "/",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["read:email_provider"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.object(emailProviderSchema.shape).partial(),
          },
        },
        description: "Email provider",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const emailProvider = await ctx.env.data.emailProviders.get(tenantId);

    // Auth0 returns 200 with an empty object when no provider is configured.
    // Write-only credential fields are left out, as Auth0 does.
    return ctx.json(
      emailProvider ? stripEmailProviderSecrets(emailProvider) : {},
    );
  },
});

const postRoot = defineRoute({
  route: createRoute({
    tags: ["emails"],
    method: "post",
    path: "/",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: z.object(emailProviderSchema.shape),
          },
        },
      },
    },
    security: [
      {
        Bearer: ["create:email_provider"],
      },
    ],
    responses: {
      201: {
        content: {
          "application/json": {
            schema: emailProviderSchema,
          },
        },
        description: "Email provider",
      },
      409: {
        description: "Email provider already configured",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const body = ctx.req.valid("json");
    const emailProvider = {
      ...body,
      credentials: trimCredentialFields(
        normalizeEmailProviderCredentialWrites(body.name, body.credentials),
        TRIMMED_CREDENTIAL_KEYS,
      ),
    };

    // Match Auth0: POST is strict create. If the singleton already exists,
    // return 409 — clients should PATCH to update, or DELETE first.
    const existing = await ctx.env.data.emailProviders.get(tenantId);
    if (existing) {
      throw conflict.other("Email provider already configured");
    }

    await ctx.env.data.emailProviders.create(tenantId, emailProvider);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Create Email Provider",
      targetType: "email_provider",
      targetId: tenantId,
    });

    const stored = await ctx.env.data.emailProviders.get(tenantId);
    return ctx.json(stripEmailProviderSecrets(stored ?? emailProvider), {
      status: 201,
    });
  },
});

const patchRoot = defineRoute({
  route: createRoute({
    tags: ["emails"],
    method: "patch",
    path: "/",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: z.object(emailProviderSchema.shape).partial(),
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:email_provider"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: emailProviderSchema,
          },
        },
        description: "Email provider",
      },
      400: {
        description:
          "A write-only credential must be provided again because a field that decides where it is sent changed",
      },
      404: {
        description: "Email provider not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const body = await providedFields(ctx, ctx.req.valid("json"));

    const existing = await ctx.env.data.emailProviders.get(tenantId);
    if (!existing) {
      throw notFound.emailProvider();
    }

    // Write-only credential fields left out of the write keep their stored
    // value. Changing the provider starts from the sent credentials only.
    const nextName = body.name ?? existing.name;
    let patch = body;
    if (body.credentials !== undefined || nextName !== existing.name) {
      const merged = mergeEmailProviderCredentials({
        storedName: existing.name,
        storedCredentials: existing.credentials,
        nextName,
        incoming: trimCredentialFields(
          normalizeEmailProviderCredentialWrites(
            nextName,
            body.credentials ?? {},
          ),
          TRIMMED_CREDENTIAL_KEYS,
        ),
      });
      if ("missing" in merged) {
        const changed = merged.changed.map((key) => `credentials.${key}`);
        const missing = merged.missing.map((key) => `credentials.${key}`);
        throw managementError(
          400,
          `${missing.join(", ")} must be provided when ${changed.join(", ")} changes`,
          "invalid_body",
        );
      }
      patch = { ...body, credentials: merged.credentials };
    }

    await ctx.env.data.emailProviders.update(tenantId, patch);

    const updated = await ctx.env.data.emailProviders.get(tenantId);
    if (!updated) {
      throw notFound.emailProvider();
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update Email Provider",
      targetType: "email_provider",
      targetId: tenantId,
    });

    return ctx.json(stripEmailProviderSecrets(updated));
  },
});

const deleteRoot = defineRoute({
  route: createRoute({
    tags: ["emails"],
    method: "delete",
    path: "/",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["delete:email_provider"],
      },
    ],
    responses: {
      204: {
        description: "Email provider deleted",
      },
      404: {
        description: "Email provider not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const existing = await ctx.env.data.emailProviders.get(tenantId);
    if (!existing) {
      throw notFound.emailProvider();
    }

    await ctx.env.data.emailProviders.remove(tenantId);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Delete Email Provider",
      targetType: "email_provider",
      targetId: tenantId,
    });

    return ctx.body(null, 204);
  },
});

export const emailProviderRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  getRoot,
  postRoot,
  patchRoot,
  deleteRoot,
] as const);
