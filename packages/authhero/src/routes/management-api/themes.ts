import { Bindings, Variables } from "../../types";
import { managementValidationHook } from "../../errors/management-api-error";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { themeSchema, LogTypes, Theme } from "@authhero/adapter-interfaces";
import { DEFAULT_THEME } from "../../constants/defaultTheme";
import { deepMergePatch } from "../../utils/deep-merge";
import { logMessage } from "../../helpers/logging";
import {
  readInheritedBranding,
  resolveInheritedTheme,
} from "../../helpers/branding-inheritance";
import { HTTPException } from "hono/http-exception";

import { defineRoute } from "../../utils/define-route";
import { requireTenantId } from "./helpers";
// Zod 4 removed `.deepPartial()` (the API was unsound in several edge cases).
// PATCH /branding/themes/default accepts an arbitrary subset of the theme
// tree, so we recursively wrap each nested object in `.partial()`. Runtime
// behavior matches Zod 3's `themeSchema.deepPartial()`.
//
// The output is typed back to the input schema so downstream `valid("json")`
// inference produces the right shape — without this, the validated body
// would resolve to `unknown` and callers couldn't index it.
function deepPartialRuntime(schema: z.ZodTypeAny): z.ZodTypeAny {
  if (schema instanceof z.ZodObject) {
    const newShape: Record<string, z.ZodTypeAny> = {};
    for (const [key, value] of Object.entries(schema.shape)) {
      newShape[key] = deepPartialRuntime(value as z.ZodTypeAny).optional();
    }
    return z.object(newShape);
  }
  return schema;
}
function deepPartial<T extends z.ZodTypeAny>(schema: T): T {
  return deepPartialRuntime(schema) as unknown as T;
}

/**
 * The theme a tenant without a theme of its own renders with: its control
 * plane's, with the tenant's own branding written over it. Null when it
 * inherits none.
 */
async function readRenderedInheritedTheme(
  data: Parameters<typeof readInheritedBranding>[0],
  tenantId: string,
): Promise<Theme | null> {
  const [{ theme }, ownBranding] = await Promise.all([
    readInheritedBranding(data, tenantId),
    data.branding.get(tenantId),
  ]);
  return resolveInheritedTheme(theme, null, ownBranding);
}

const getDefault = defineRoute({
  route: createRoute({
    tags: ["branding"],
    method: "get",
    path: "/default",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["read:branding"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: themeSchema,
          },
        },
        description: "Default theme settings",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const theme = await ctx.env.data.themes.get(tenantId, "default");

    if (!theme) {
      // A child tenant without its own theme renders with its control
      // plane's (its own branding written over it), so report that before
      // the built-in default.
      return ctx.json(
        (await readRenderedInheritedTheme(ctx.env.data, tenantId)) ??
          DEFAULT_THEME,
      );
    }

    return ctx.json(theme);
  },
});

const patchDefault = defineRoute({
  route: createRoute({
    tags: ["branding"],
    method: "patch",
    path: "/default",
    request: {
      body: {
        content: {
          "application/json": {
            schema: deepPartial(themeSchema),
          },
        },
      },
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["update:branding"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: themeSchema,
          },
        },
        description: "Updated theme settings",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const themeData = ctx.req.valid("json");

    // Get existing theme from database
    const existingTheme = await ctx.env.data.themes.get(tenantId, "default");

    // Every required field must exist, so a first theme starts from the one
    // the tenant inherits from its control plane, else from DEFAULT_THEME.
    // Starting from the theme the tenant renders with keeps the logo and
    // colours of its own branding, which the stored theme then carries.
    const baseTheme =
      existingTheme ||
      (await readRenderedInheritedTheme(ctx.env.data, tenantId)) ||
      DEFAULT_THEME;
    const mergedTheme = deepMergePatch(baseTheme, themeData);

    if (existingTheme) {
      // Update existing theme
      await ctx.env.data.themes.update(tenantId, "default", mergedTheme);
    } else {
      // Create new theme
      await ctx.env.data.themes.create(tenantId, mergedTheme, "default");
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update Theme",
      targetType: "theme",
      targetId: "default",
      ...(existingTheme
        ? { beforeState: existingTheme as Record<string, unknown> }
        : {}),
      afterState: mergedTheme as Record<string, unknown>,
    });

    // Return the merged theme (what we just saved)
    return ctx.json({ ...mergedTheme, themeId: "default" });
  },
});

const deleteTheme = defineRoute({
  route: createRoute({
    tags: ["branding"],
    method: "delete",
    path: "/{themeId}",
    request: {
      params: z.object({
        themeId: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["delete:branding"],
      },
    ],
    responses: {
      204: {
        description:
          "Theme deleted. A child tenant then inherits its control plane's theme again; otherwise the built-in default applies.",
      },
      404: {
        description: "Theme not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { themeId } = ctx.req.valid("param");

    const existingTheme = await ctx.env.data.themes.get(tenantId, themeId);
    if (!existingTheme) {
      throw new HTTPException(404, { message: "Theme not found" });
    }

    await ctx.env.data.themes.remove(tenantId, themeId);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Delete Theme",
      targetType: "theme",
      targetId: themeId,
      beforeState: existingTheme as Record<string, unknown>,
    });

    return ctx.body(null, 204);
  },
});

export const themesRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  getDefault,
  patchDefault,
  deleteTheme,
] as const);
