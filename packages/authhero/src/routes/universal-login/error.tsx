import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { Branding, Theme } from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../../types";
import { ErrorPage } from "./error-page";
import { extractBrandingProps, resolveDarkMode } from "./u2-widget-page";
import { DEFAULT_THEME } from "../../constants/defaultTheme";
import {
  builtInBrandingEnabled,
  withBuiltInBranding,
  withDomainFavicon,
} from "../../constants/defaultBranding";

import { defineRoute } from "../../utils/define-route";
function mapErrorToMessage(error?: string, errorDescription?: string): string {
  if (errorDescription) {
    return errorDescription;
  }

  switch (error) {
    case "state_not_found":
      return "Your login session has expired or is invalid. Please go back to the application and try signing in again.";
    case "session_not_found":
      return "Your login session has expired. Please return to the application and try again.";
    default:
      return "An unexpected error occurred. Please try again later.";
  }
}
const getRoot = defineRoute({
  route: createRoute({
    tags: ["universal-login"],
    method: "get",
    path: "/",
    request: {
      query: z.object({
        error: z.string().optional(),
        error_description: z.string().optional(),
      }),
    },
    responses: {
      200: {
        description: "Error page",
      },
    },
  }),
  handler: async (ctx) => {
    const { error, error_description } = ctx.req.valid("query");

    const tenantId = ctx.var.tenant_id;
    let branding: Branding | null = null;
    let theme: Theme | null = null;

    try {
      if (tenantId && ctx.env.data) {
        [theme, branding] = await Promise.all([
          ctx.env.data.themes.get(tenantId, "default"),
          ctx.env.data.branding.get(tenantId),
        ]);
      }
    } catch {
      // Fall back to default styling
    }
    branding = withBuiltInBranding(
      branding,
      theme,
      builtInBrandingEnabled(ctx.env),
    );

    const resolvedTheme = theme ?? DEFAULT_THEME;
    // A tenant's favicon only on its custom domain; the built-in one elsewhere.
    const brandingWithFavicon = withDomainFavicon(
      branding,
      ctx.var?.custom_domain,
      builtInBrandingEnabled(ctx.env),
    );

    const message = mapErrorToMessage(error, error_description);
    const darkMode = resolveDarkMode(ctx, brandingWithFavicon);

    return ctx.html(
      <ErrorPage
        message={message}
        statusCode={400}
        branding={extractBrandingProps(brandingWithFavicon)}
        theme={resolvedTheme}
        darkMode={darkMode}
      />,
      400,
    );
  },
});

export const errorRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>().openapiRoutes([getRoot] as const);
