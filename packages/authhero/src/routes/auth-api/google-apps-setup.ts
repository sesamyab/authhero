import { Context } from "hono";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  DirectorySetupError,
  finishDirectorySetup,
  startDirectorySetup,
} from "../../helpers/directory-sync/google-setup";
import { Bindings, Variables } from "../../types";
import { defineRoute } from "../../utils/define-route";
import { escapeHtml } from "../../utils/html";

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

/**
 * The administrator who completes the setup usually has no account here, so
 * this is a plain page and not part of universal login.
 */
function setupPage(ctx: Ctx, status: 200 | 400, title: string, text: string) {
  ctx.header("cache-control", "no-store");
  ctx.header("referrer-policy", "no-referrer");
  ctx.header(
    "content-security-policy",
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  );
  return ctx.html(
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font: 16px/1.5 system-ui, sans-serif; color: #1f2937; background: #f3f4f6; margin: 0; }
    main { max-width: 28rem; margin: 15vh auto 0; padding: 2rem; background: #fff; border-radius: 8px; }
    h1 { font-size: 1.25rem; margin: 0 0 .5rem; }
    p { margin: 0; }
  </style>
</head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></main></body>
</html>`,
    status,
  );
}

async function failurePage(ctx: Ctx, run: () => Promise<Response>) {
  try {
    return await run();
  } catch (err) {
    if (!(err instanceof DirectorySetupError)) throw err;
    return setupPage(ctx, 400, "Setup not completed", err.message);
  }
}

/** The sign-in callback hands over when the state belongs to this flow. */
export function googleAppsSetupCallback(
  ctx: Ctx,
  params: { state: string; code?: string; error?: string },
): Promise<Response> {
  return failurePage(ctx, async () => {
    await finishDirectorySetup(ctx, params);
    return setupPage(
      ctx,
      200,
      "Setup completed",
      "Google Workspace is connected. You can close this page.",
    );
  });
}

const getTicket = defineRoute({
  route: createRoute({
    tags: ["connections"],
    method: "get",
    path: "/{ticket}",
    operationId: "googleAppsSetup",
    request: {
      params: z.object({ ticket: z.string().min(1).max(255) }),
      // Read by the tenant middleware, on hosts that don't tell the tenant.
      query: z.object({ tenant_id: z.string().optional() }),
    },
    responses: {
      302: {
        description:
          "Redirect to Google, where an administrator allows directory access",
      },
      400: {
        description: "The link is not valid, or directory access is not on",
        content: { "text/html": { schema: z.string() } },
      },
    },
  }),
  handler: (ctx) =>
    failurePage(ctx, async () =>
      ctx.redirect(
        await startDirectorySetup(ctx, ctx.req.valid("param").ticket),
      ),
    ),
});

export const googleAppsSetupRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>().openapi(getTicket.route, getTicket.handler);
