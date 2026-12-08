import { Bindings, Variables } from "../../types";
import { managementValidationHook } from "../../errors/management-api-error";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  Branding,
  brandingSchema,
  themeSchema,
  LogTypes,
} from "@authhero/adapter-interfaces";
import { logMessage } from "../../helpers/logging";
import { themesRoutes } from "./themes";
import { brandingUploadsRoutes } from "./branding-uploads";
import {
  builtInBrandingEnabled,
  withBuiltInBranding,
} from "../../constants/defaultBranding";
import {
  DEFAULT_UNIVERSAL_LOGIN_TEMPLATE,
  validateUniversalLoginTemplate,
} from "../universal-login/universal-login-template";
import {
  renderWidgetPageResponse,
  resolveDarkMode,
} from "../universal-login/u2-widget-page";
import { DEFAULT_THEME } from "../../constants/defaultTheme";
import { locales } from "../../i18n";
import { buildPreviewScreen, PREVIEW_SCREEN_IDS } from "./branding-preview";
import { HTTPException } from "hono/http-exception";
import {
  applyEdits,
  changedFields,
  readInheritedBranding,
  resolveInheritedBranding,
  resolveInheritedTheme,
} from "../../helpers/branding-inheritance";

import { defineRoute } from "../../utils/define-route";
import { requireTenantId } from "./helpers";
const universalLoginTemplateSchema = z.object({
  body: z.string(),
});
const getInherited = defineRoute({
  route: createRoute({
    tags: ["branding"],
    method: "get",
    path: "/inherited",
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
            schema: z.object({
              control_plane_tenant_id: z.string().nullable(),
              inherited: z.object({
                branding: brandingSchema.nullable(),
                theme: themeSchema.nullable(),
                universal_login_template:
                  universalLoginTemplateSchema.nullable(),
              }),
              own: z.object({
                branding: z.boolean(),
                theme: z.boolean(),
                universal_login_template: z.boolean(),
              }),
              built_in_branding: z.boolean(),
            }),
          },
        },
        description:
          "AuthHero extension. The branding, default theme and universal login template this tenant inherits from its control plane, and which of them the tenant stores itself. Branding is merged field by field at runtime (terms and privacy links are not inherited). The theme and template are inherited whole; the tenant's own branding logo, colours, background and font win over an inherited theme. `control_plane_tenant_id` is null when the tenant inherits nothing, including when the control plane's branding has `scope: \"local\"`. `built_in_branding` is false when the deployment turned off the built-in AuthHero assets that fill unset logo, favicon, font and powered-by fields.",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const [inherited, branding, theme, template] = await Promise.all([
      readInheritedBranding(ctx.env.data, tenantId),
      ctx.env.data.branding.get(tenantId),
      ctx.env.data.themes.get(tenantId, "default"),
      ctx.env.data.universalLoginTemplates.get(tenantId).catch(() => null),
    ]);
    const { control_plane_tenant_id, ...values } = inherited;
    return ctx.json({
      control_plane_tenant_id,
      inherited: values,
      own: {
        branding: !!branding,
        theme: !!theme,
        universal_login_template: !!template,
      },
      built_in_branding: builtInBrandingEnabled(ctx.env),
    });
  },
});

const getRoot = defineRoute({
  route: createRoute({
    tags: ["branding"],
    method: "get",
    path: "/",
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
            schema: brandingSchema,
          },
        },
        description: "Branding settings",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    // Only what the tenant stores. Answering with the built-in defaults made
    // a client that saves the record back (the admin) store them, which
    // froze the defaults for that tenant.
    const branding = await ctx.env.data.branding.get(tenantId);
    return ctx.json(branding ?? {});
  },
});

// A PATCH is sparse all the way down: a tenant that inherits its primary
// colour can send only `colors.page_background`. `null` unsets `dark_mode`
// and `dark_mode_toggle`, which have no empty-string form, so the value is
// inherited again.
const brandingPatchSchema = z.object(brandingSchema.shape).partial().extend({
  colors: brandingSchema.shape.colors.unwrap().partial().optional(),
  dark_mode: brandingSchema.shape.dark_mode.unwrap().nullable().optional(),
  dark_mode_toggle: z.boolean().nullable().optional(),
});

const patchRoot = defineRoute({
  route: createRoute({
    tags: ["branding"],
    method: "patch",
    path: "/",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: brandingPatchSchema,
          },
        },
      },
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
            schema: brandingSchema,
          },
        },
        description: "Branding settings",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const branding = ctx.req.valid("json");

    // Read before mutating so the audit event carries the before/after pair
    // the diff is computed from.
    const existingBranding = await ctx.env.data.branding.get(tenantId);

    // The adapters store `null` as unset; the Branding type has no null.
    await ctx.env.data.branding.set(tenantId, branding as Branding);

    // Return the updated branding (like Auth0 does)
    const updatedBranding = await ctx.env.data.branding.get(tenantId);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update Branding",
      targetType: "branding",
      targetId: tenantId,
      ...(existingBranding ? { beforeState: { ...existingBranding } } : {}),
      ...(updatedBranding ? { afterState: { ...updatedBranding } } : {}),
    });

    return ctx.json(updatedBranding ?? {});
  },
});

const getTemplatesUniversalLogin = defineRoute({
  route: createRoute({
    tags: ["branding"],
    method: "get",
    path: "/templates/universal-login",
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
            schema: universalLoginTemplateSchema,
          },
        },
        description:
          "Universal login template — tenant-customized when one is stored, otherwise the AuthHero default body that tenants can copy and modify.",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const template = await ctx.env.data.universalLoginTemplates.get(tenantId);

    if (template) {
      return ctx.json(template);
    }

    // A child tenant renders with its control plane's template.
    const { universal_login_template: inherited } = await readInheritedBranding(
      ctx.env.data,
      tenantId,
    );
    return ctx.json(inherited ?? { body: DEFAULT_UNIVERSAL_LOGIN_TEMPLATE });
  },
});

const putTemplatesUniversalLogin = defineRoute({
  route: createRoute({
    tags: ["branding"],
    method: "put",
    path: "/templates/universal-login",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: universalLoginTemplateSchema,
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:branding"],
      },
    ],
    responses: {
      204: {
        description: "Template updated successfully",
      },
      400: {
        description: "Invalid template",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const template = ctx.req.valid("json");

    // Body must mount the widget and be valid Liquid. Chip slots are
    // optional — omitting one hides that pill.
    const validation = validateUniversalLoginTemplate(template.body);
    if (!validation.valid) {
      throw new HTTPException(400, {
        message: validation.error,
      });
    }

    const existingTemplate =
      await ctx.env.data.universalLoginTemplates.get(tenantId);

    await ctx.env.data.universalLoginTemplates.set(tenantId, template);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Set Universal Login Template",
      targetType: "universal_login_template",
      targetId: tenantId,
      ...(existingTemplate ? { beforeState: { ...existingTemplate } } : {}),
      afterState: { ...template },
    });

    return ctx.body(null, 204);
  },
});

const deleteTemplatesUniversalLogin = defineRoute({
  route: createRoute({
    tags: ["branding"],
    method: "delete",
    path: "/templates/universal-login",
    request: {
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
        description: "Template deleted successfully",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);

    const existingTemplate =
      await ctx.env.data.universalLoginTemplates.get(tenantId);

    await ctx.env.data.universalLoginTemplates.delete(tenantId);

    // A delete has no after state — consumers fall back to `before`.
    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Delete Universal Login Template",
      targetType: "universal_login_template",
      targetId: tenantId,
      ...(existingTemplate ? { beforeState: { ...existingTemplate } } : {}),
    });

    return ctx.body(null, 204);
  },
});

const postTemplatesUniversalLoginPreview = defineRoute({
  route: createRoute({
    tags: ["branding"],
    method: "post",
    path: "/templates/universal-login/preview",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: z.object({
              // Render this template body instead of the stored one — lets the
              // admin preview unsaved edits. Falls back to the stored template,
              // then the default, when omitted.
              body: z.string().optional(),
              screen: z.enum(PREVIEW_SCREEN_IDS).optional(),
              // Optional live branding/theme overrides so the preview can
              // reflect unsaved form edits. Merged over the stored values.
              // Sparse like a PATCH: a tenant that inherits its primary
              // colour sends `colors` without `primary`.
              branding: brandingPatchSchema
                .omit({ dark_mode_toggle: true, dark_mode: true })
                .extend({
                  dark_mode: brandingSchema.shape.dark_mode,
                  dark_mode_toggle: brandingSchema.shape.dark_mode_toggle,
                })
                .optional(),
              theme: z.object(themeSchema.shape).partial().optional(),
            }),
          },
        },
      },
    },
    security: [
      {
        Bearer: ["read:branding"],
      },
    ],
    responses: {
      200: {
        content: {
          "text/html": {
            schema: z.string(),
          },
        },
        description:
          "Full-page Universal Login preview rendered with the tenant's branding/theme and a sample screen.",
      },
    },
  }),
  handler: async (ctx) => {
    const {
      body,
      screen,
      branding: brandingOverride,
      theme: themeOverride,
    } = ctx.req.valid("json");
    const tenantId = requireTenantId(ctx);

    const [ownBranding, ownTheme, ownTemplate, inherited] = await Promise.all([
      ctx.env.data.branding.get(tenantId),
      ctx.env.data.themes.get(tenantId, "default"),
      ctx.env.data.universalLoginTemplates.get(tenantId).catch(() => null),
      readInheritedBranding(ctx.env.data, tenantId),
    ]);
    // Render what the login page renders: the tenant's own values over the
    // ones it inherits from its control plane, then the built-in defaults.
    const branding = resolveInheritedBranding(inherited.branding, ownBranding);
    // The form sends effective values; the ones that differ from the stored
    // ones are live edits of the tenant's own branding, which win over an
    // inherited theme just as the saved values would.
    const liveOwnBranding = applyEdits(
      ownBranding,
      changedFields(branding, brandingOverride),
    );
    const theme = resolveInheritedTheme(
      inherited.theme,
      ownTheme,
      liveOwnBranding,
    );
    const storedTemplate = ownTemplate ?? inherited.universal_login_template;

    // Live form overrides win over stored values so the preview matches what
    // the admin is editing.
    const resolvedTheme = {
      ...(theme ?? DEFAULT_THEME),
      ...themeOverride,
    };
    // The built-in assets fill what neither the stored values nor the live
    // edits set, as on the login page.
    const resolvedBranding = withBuiltInBranding(
      applyEdits(branding, brandingOverride),
      resolvedTheme,
      builtInBrandingEnabled(ctx.env),
    )!;
    const templateBody =
      body ?? storedTemplate?.body ?? DEFAULT_UNIVERSAL_LOGIN_TEMPLATE;

    const tenant = await ctx.env.data.tenants.get(tenantId);
    const clientName = tenant?.friendly_name || "Preview";

    const previewScreen = buildPreviewScreen(screen ?? "login");
    // An explicit `branding.dark_mode` from the caller wins over the viewer's
    // own `ah-dark-mode` cookie, so the admin preview shows the scheme it asks
    // for rather than whatever this browser last chose on the login page.
    const darkMode =
      brandingOverride?.dark_mode ?? resolveDarkMode(ctx, resolvedBranding);

    return renderWidgetPageResponse(ctx, {
      screenId: previewScreen.name,
      screenJson: JSON.stringify(previewScreen),
      brandingJson: JSON.stringify(resolvedBranding),
      themeJson: JSON.stringify(resolvedTheme),
      state: "preview",
      authParamsJson: JSON.stringify({ client_id: "preview" }),
      branding: resolvedBranding,
      theme: resolvedTheme,
      clientName,
      poweredByLogo: ctx.env.poweredByLogo,
      language: "en",
      availableLanguages: [...locales],
      darkMode,
      customTemplateBody: templateBody,
    });
  },
});

export const brandingRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook })
  .openapiRoutes([
    getInherited,
    getRoot,
    patchRoot,
    getTemplatesUniversalLogin,
    putTemplatesUniversalLogin,
    deleteTemplatesUniversalLogin,
    postTemplatesUniversalLoginPreview,
  ] as const)
  .route("/uploads", brandingUploadsRoutes)
  .route("/themes", themesRoutes);
