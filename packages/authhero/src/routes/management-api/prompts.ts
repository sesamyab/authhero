import { Bindings, Variables } from "../../types";
import { managementValidationHook } from "../../errors/management-api-error";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  promptSettingSchema,
  promptScreenSchema,
  customTextSchema,
  promptPartialsSchema,
  LogTypes,
} from "@authhero/adapter-interfaces";
import { HTTPException } from "hono/http-exception";
import { logMessage } from "../../helpers/logging";
import {
  promptPartialPrompts,
  sanitizePromptPartials,
} from "../../helpers/prompt-partials";
import { getAllLocaleDefaults } from "../../i18n";
import { defineRoute } from "../../utils/define-route";
import { requireTenantId, providedFields } from "./helpers";
const getRoot = defineRoute({
  route: createRoute({
    tags: ["prompts"],
    method: "get",
    path: "/",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },

    security: [
      {
        Bearer: ["read:prompts"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: promptSettingSchema,
          },
        },
        description: "Branding settings",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const promptSetting = await ctx.env.data.promptSettings.get(tenantId);

    if (!promptSetting) {
      // Returns the default values
      return ctx.json(promptSettingSchema.parse({}));
    }

    return ctx.json(promptSetting);
  },
});

const patchRoot = defineRoute({
  route: createRoute({
    tags: ["prompts"],
    method: "patch",
    path: "/",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: z.object(promptSettingSchema.shape).partial(),
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:prompts"],
      },
    ],
    responses: {
      200: {
        description: "Prompts settings",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const promptSettings = await providedFields(ctx, ctx.req.valid("json"));

    const existing = await ctx.env.data.promptSettings.get(tenantId);

    await ctx.env.data.promptSettings.set(tenantId, {
      ...existing,
      ...promptSettings,
    });

    const updated = await ctx.env.data.promptSettings.get(tenantId);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update Prompt Settings",
      targetType: "prompt_settings",
      targetId: tenantId,
      ...(existing ? { beforeState: { ...existing } } : {}),
      ...(updated ? { afterState: { ...updated } } : {}),
    });

    return ctx.json(updated);
  },
});

const getCustomText = defineRoute({
  route: createRoute({
    tags: ["prompts"],
    method: "get",
    path: "/custom-text",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["read:prompts"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.array(
              z.object({
                prompt: promptScreenSchema,
                language: z.string(),
              }),
            ),
          },
        },
        description: "List of custom text entries",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const entries = await ctx.env.data.customText.list(tenantId);
    return ctx.json(entries);
  },
});

const getCustomTextDefaults = defineRoute({
  route: createRoute({
    tags: ["prompts"],
    method: "get",
    path: "/custom-text/defaults",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      query: z.object({
        language: z.string().optional(),
        prompt: z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["read:prompts"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.array(
              z.object({
                prompt: z.string(),
                language: z.string(),
                custom_text: customTextSchema,
              }),
            ),
          },
        },
        description:
          "Bundled default text for every prompt/language shipped with authhero. authhero extension; not available in Auth0.",
      },
    },
  }),
  handler: async (ctx) => {
    const { language, prompt } = ctx.req.valid("query");
    return ctx.json(getAllLocaleDefaults({ language, prompt }));
  },
});

const getByPromptCustomTextByLanguage = defineRoute({
  route: createRoute({
    tags: ["prompts"],
    method: "get",
    path: "/{prompt}/custom-text/{language}",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        prompt: promptScreenSchema,
        language: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["read:prompts"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: customTextSchema,
          },
        },
        description: "Custom text for the prompt and language",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { prompt, language } = ctx.req.valid("param");
    const customText = await ctx.env.data.customText.get(
      tenantId,
      prompt,
      language,
    );

    return ctx.json(customText ?? {});
  },
});

const putByPromptCustomTextByLanguage = defineRoute({
  route: createRoute({
    tags: ["prompts"],
    method: "put",
    path: "/{prompt}/custom-text/{language}",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        prompt: promptScreenSchema,
        language: z.string(),
      }),
      body: {
        content: {
          "application/json": {
            schema: customTextSchema,
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:prompts"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: customTextSchema,
          },
        },
        description: "Updated custom text",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { prompt, language } = ctx.req.valid("param");
    const body = await ctx.req.json();
    const customText = customTextSchema.parse(body);

    const existingCustomText = await ctx.env.data.customText.get(
      tenantId,
      prompt,
      language,
    );

    await ctx.env.data.customText.set(tenantId, prompt, language, customText);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Set Custom Text",
      targetType: "custom_text",
      targetId: tenantId,
      ...(existingCustomText ? { beforeState: { ...existingCustomText } } : {}),
      afterState: { ...customText },
    });

    return ctx.json(customText);
  },
});

const deleteByPromptCustomTextByLanguage = defineRoute({
  route: createRoute({
    tags: ["prompts"],
    method: "delete",
    path: "/{prompt}/custom-text/{language}",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        prompt: promptScreenSchema,
        language: z.string(),
      }),
    },
    security: [
      {
        Bearer: ["delete:prompts"],
      },
    ],
    responses: {
      204: {
        description: "Custom text deleted",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { prompt, language } = ctx.req.valid("param");

    const existingCustomText = await ctx.env.data.customText.get(
      tenantId,
      prompt,
      language,
    );

    await ctx.env.data.customText.delete(tenantId, prompt, language);

    // A delete has no after state — consumers fall back to `before`.
    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Delete Custom Text",
      targetType: "custom_text",
      targetId: tenantId,
      ...(existingCustomText ? { beforeState: { ...existingCustomText } } : {}),
    });

    return ctx.body(null, 204);
  },
});

const promptPartialPromptSchema = z.enum(promptPartialPrompts);

const getPromptPartials = defineRoute({
  route: createRoute({
    tags: ["prompts"],
    method: "get",
    path: "/{prompt}/partials",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        prompt: promptPartialPromptSchema,
      }),
    },
    security: [
      {
        Bearer: ["read:prompts"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: promptPartialsSchema,
          },
        },
        description: "Prompt partials",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { prompt } = ctx.req.valid("param");
    const adapter = ctx.env.data.promptPartials;

    if (!adapter) {
      throw new HTTPException(501, {
        message: "Prompt partials are not supported by the configured adapter",
      });
    }

    return ctx.json((await adapter.get(tenantId, prompt)) ?? {});
  },
});

const putPromptPartials = defineRoute({
  route: createRoute({
    tags: ["prompts"],
    method: "put",
    path: "/{prompt}/partials",
    request: {
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      params: z.object({
        prompt: promptPartialPromptSchema,
      }),
      body: {
        content: {
          "application/json": {
            schema: promptPartialsSchema,
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:prompts"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: promptPartialsSchema,
          },
        },
        description: "Updated prompt partials",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { prompt } = ctx.req.valid("param");
    const adapter = ctx.env.data.promptPartials;

    if (!adapter) {
      throw new HTTPException(501, {
        message: "Prompt partials are not supported by the configured adapter",
      });
    }

    const partials = sanitizePromptPartials(ctx.req.valid("json"));
    const existing = await adapter.get(tenantId, prompt);
    await adapter.set(tenantId, prompt, partials);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Set Prompt Partials",
      targetType: "prompt_partials",
      targetId: prompt,
      ...(existing ? { beforeState: { ...existing } } : {}),
      afterState: { ...partials },
    });

    return ctx.json(partials);
  },
});

export const promptsRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  getRoot,
  patchRoot,
  getCustomText,
  getCustomTextDefaults,
  getByPromptCustomTextByLanguage,
  putByPromptCustomTextByLanguage,
  deleteByPromptCustomTextByLanguage,
  getPromptPartials,
  putPromptPartials,
] as const);
