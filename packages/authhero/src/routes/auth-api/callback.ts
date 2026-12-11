import { isDeviceLoginSession } from "../../helpers/device-flow";
import { resolveLoginRoutePrefix } from "../../helpers/login-version";
import { HTTPException } from "hono/http-exception";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  LogTypes,
  promptSettingSchema,
  isDatabaseConnectionStrategy,
} from "@authhero/adapter-interfaces";
import { Context } from "hono";
import { setSearchParams } from "../../utils/url";
import { Bindings, Variables } from "../../types";
import { connectionCallback } from "../../authentication-flows/connection";
import { logMessage } from "../../helpers/logging";
import { JSONHTTPException } from "../../errors/json-http-exception";

import { getEnrichedClient } from "../../helpers/client";
import { isDirectorySetupState } from "../../helpers/directory-sync/google-setup";
import { setTenantId } from "../../helpers/set-tenant-id";
import { resolveLoginSessionTenant } from "../../helpers/login-session-tenant";
import { getIssuer } from "../../variables";
import { googleAppsSetupCallback } from "./google-apps-setup";
import { SamlResponseError } from "@authhero/saml/core";

function redirectToErrorPage(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  error: string,
  errorDescription?: string,
) {
  const errorUrl = new URL(
    "/u2/error",
    getIssuer(ctx.env, ctx.var.custom_domain),
  );
  setSearchParams(errorUrl, {
    error,
    error_description: errorDescription,
  });
  return ctx.redirect(errorUrl.toString());
}

async function returnError(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  state: string,
  error: string,
  error_description?: string,
  error_code?: string,
  logDescription?: string,
) {
  const oauth2code = await ctx.env.data.codes.get(
    ctx.var.tenant_id || "",
    state,
    "oauth2_state",
  );
  if (!oauth2code || !oauth2code.login_id) {
    return redirectToErrorPage(ctx, "state_not_found");
  }

  const loginSession = await ctx.env.data.loginSessions.get(
    ctx.var.tenant_id,
    oauth2code.login_id,
  );
  // A session of another tenant than the request resolved is treated as
  // missing (some adapters load the session by id alone).
  const sessionTenant = loginSession
    ? resolveLoginSessionTenant(ctx.var.tenant_id, loginSession)
    : undefined;
  if (!loginSession || !sessionTenant?.ok) {
    return redirectToErrorPage(ctx, "session_not_found");
  }

  const { redirect_uri } = loginSession.authParams;
  if (!redirect_uri && !isDeviceLoginSession(loginSession.state_data)) {
    throw new HTTPException(400, { message: "Redirect uri not found" });
  }

  // /callback is state-keyed, so the tenant middleware leaves tenant_id unset
  // on a host that doesn't identify the tenant. Take it from the login
  // session row, as connectionCallback does: a CIMD client_id has a stub row
  // in every tenant that uses it and can't identify the tenant (#1731).
  let client: Awaited<ReturnType<typeof getEnrichedClient>> | undefined;
  if (loginSession.authParams.client_id) {
    try {
      client = await getEnrichedClient(
        ctx.env,
        loginSession.authParams.client_id,
        sessionTenant.tenantId,
      );
    } catch {
      // fall back to /u/login/identifier
    }
  }

  // Stamp the tenant on the context so the log isn't written without one.
  if (client) {
    setTenantId(ctx, client.tenant.id);
    if (isDeviceLoginSession(loginSession.state_data))
      client.client_metadata = {
        ...client.client_metadata,
        universal_login_version: "2",
      };
  }

  if (ctx.var.tenant_id) {
    logMessage(ctx, ctx.var.tenant_id, {
      type: LogTypes.FAILED_LOGIN,
      description:
        logDescription ??
        `Failed connection login: ${error_code} ${error}, ${error_description}`,
    });
  }

  let routePrefix = "/u";
  let loginPath = "/login/identifier";
  if (client) {
    try {
      if (resolveLoginRoutePrefix(client) === "/u2") {
        routePrefix = "/u2";

        const promptSettings = await ctx.env.data.promptSettings.get(
          ctx.var.tenant_id,
        );
        const settings = promptSettingSchema.parse(promptSettings || {});
        const hasPasswordConnection = client.connections.some((c) =>
          isDatabaseConnectionStrategy(c.strategy),
        );
        if (settings.identifier_first === false && hasPasswordConnection) {
          loginPath = "/login";
        }
      }
    } catch {
      // fall back to /u/login/identifier
    }
  }

  const loginUrl = new URL(
    `${routePrefix}${loginPath}`,
    getIssuer(ctx.env, ctx.var.custom_domain),
  );
  setSearchParams(loginUrl, {
    state: loginSession.id,
    error,
    error_description,
  });

  return ctx.redirect(loginUrl.toString());
}

/**
 * Extract a descriptive error message from any error thrown during the callback flow.
 */
function getErrorDescription(err: unknown): string {
  if (err instanceof Error) {
    // OAuth2RequestError (e.g. invalid_grant, redirect_uri_mismatch)
    if ("code" in err && "description" in err) {
      const oauthErr = err as Error & {
        code: string;
        description: string | null;
      };
      return oauthErr.description
        ? `${oauthErr.code}: ${oauthErr.description}`
        : oauthErr.code;
    }
    // UnexpectedResponseError / UnexpectedErrorResponseBodyError
    if ("status" in err) {
      const statusErr = err as Error & { status: number };
      return `${err.message} (status: ${statusErr.status})`;
    }
    return err.message;
  }
  return String(err);
}

/**
 * Shared handler for both GET and POST callback routes.
 */
async function handleCallback(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  params: {
    state: string;
    code?: string;
    error?: string;
    error_description?: string;
    error_code?: string;
  },
) {
  const { state, code, error, error_description, error_code } = params;

  if (isDirectorySetupState(state)) {
    return googleAppsSetupCallback(ctx, { state, code, error });
  }

  if (error) {
    return returnError(ctx, state, error, error_description, error_code);
  }

  if (!code) {
    throw new HTTPException(400, { message: "Code is required" });
  }

  try {
    const result = await connectionCallback(ctx, {
      code,
      state,
    });

    if (!(result instanceof Response)) {
      throw new HTTPException(500, { message: "Internal server error" });
    }

    return result;
  } catch (err) {
    // The SAML IdP answered with an error status (the user cancelled, has no
    // access to the app, …): a denial, not a broken connection.
    if (err instanceof SamlResponseError && err.code === "idp_error") {
      return returnError(
        ctx,
        state,
        "access_denied",
        err.status?.message || "The identity provider did not sign you in",
        undefined,
        `SAML: ${err.message}`,
      );
    }

    if (err instanceof JSONHTTPException) {
      // State/session not found - redirect to branded error page
      if (err.status === 403) {
        return redirectToErrorPage(ctx, "state_not_found");
      }
      // Handle JSONHTTPException with 400 status (e.g., signup disabled)
      // Redirect to identifier page for all social login flows
      if (err.status === 400) {
        const oauth2code = await ctx.env.data.codes.get(
          ctx.var.tenant_id || "",
          state,
          "oauth2_state",
        );
        if (oauth2code?.login_id) {
          const loginSession = await ctx.env.data.loginSessions.get(
            ctx.var.tenant_id,
            oauth2code.login_id,
          );
          if (loginSession) {
            let errorMessage = "access_denied";
            let errorCode = "access_denied";
            try {
              const body = JSON.parse(err.message);
              errorMessage =
                body.error_description || body.message || errorMessage;
              errorCode = body.error || errorCode;
            } catch {
              // If message is not JSON, use it directly
              errorMessage = err.message || errorMessage;
            }
            return returnError(ctx, state, errorCode, errorMessage);
          }
        }
      }
    }

    // Let HTTPExceptions propagate to the global error handler
    if (err instanceof HTTPException) {
      throw err;
    }

    // Catch all other errors (OAuth2RequestError, network errors,
    // JWT parsing errors, etc.) - log them and redirect to login with error
    const description = getErrorDescription(err);

    return returnError(
      ctx,
      state,
      "connection_error",
      "Connection failed",
      undefined,
      `Connection callback failed: ${description}`,
    );
  }
}

const callbackQuerySchema = z.object({
  state: z.string(),
  code: z.string().optional(),
  scope: z.string().optional(),
  hd: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
  error_code: z.string().optional(),
  error_reason: z.string().optional(),
});

// The SAML ACS (HTTP-POST binding) posts SAMLResponse + RelayState; the
// RelayState is the state. `?connection=` is part of the ACS URL registered at
// the IdP (Auth0's format) and is informational here: the state identifies
// the connection.
const callbackFormSchema = callbackQuerySchema.extend({
  state: z.string().optional(),
  SAMLResponse: z.string().optional(),
  RelayState: z.string().optional(),
});

function buildCallbackRoutes(opts: {
  operationIdPrefix: string;
  deprecated?: boolean;
}) {
  return new OpenAPIHono<{
    Bindings: Bindings;
    Variables: Variables;
  }>()
    .openapi(
      createRoute({
        tags: ["oauth2"],
        method: "get",
        path: "/",
        operationId: `${opts.operationIdPrefix}Get`,
        deprecated: opts.deprecated,
        request: {
          query: callbackQuerySchema,
        },
        responses: {
          302: {
            description: "Redirect to the client's redirect uri",
          },
          400: {
            description: "Bad Request",
            content: {
              "application/json": {
                schema: z.object({
                  message: z.string(),
                }),
              },
            },
          },
          500: {
            description: "Internal Server Error",
            content: {
              "application/json": {
                schema: z.object({
                  message: z.string(),
                }),
              },
            },
          },
        },
      }),
      async (ctx) => {
        return handleCallback(ctx, ctx.req.valid("query"));
      },
    )
    .openapi(
      createRoute({
        tags: ["oauth2"],
        method: "post",
        path: "/",
        operationId: `${opts.operationIdPrefix}Post`,
        deprecated: opts.deprecated,
        request: {
          query: z.object({ connection: z.string().optional() }),
          body: {
            content: {
              "application/x-www-form-urlencoded": {
                schema: callbackFormSchema,
              },
            },
          },
        },
        responses: {
          302: {
            description: "Redirect to the client's redirect uri",
          },
          400: {
            description: "Bad Request",
            content: {
              "application/json": {
                schema: z.object({
                  message: z.string(),
                }),
              },
            },
          },
          500: {
            description: "Internal Server Error",
            content: {
              "application/json": {
                schema: z.object({
                  message: z.string(),
                }),
              },
            },
          },
        },
      }),
      async (ctx) => {
        const { SAMLResponse, RelayState, ...form } = ctx.req.valid("form");
        if (SAMLResponse !== undefined) {
          if (!RelayState) {
            // IdP-initiated SSO: nothing ties the response to a login this
            // browser started.
            return redirectToErrorPage(
              ctx,
              "invalid_request",
              "IdP-initiated SAML login is not supported; start the login from the application",
            );
          }
          return handleCallback(ctx, { state: RelayState, code: SAMLResponse });
        }
        if (!form.state) {
          throw new HTTPException(400, { message: "State is required" });
        }
        return handleCallback(ctx, { ...form, state: form.state });
      },
    );
}

// Deprecated — kept for backwards compatibility with existing redirect URIs
// registered at upstream identity providers. New deployments should use
// /login/callback.
export const callbackRoutes = buildCallbackRoutes({
  operationIdPrefix: "callback",
  deprecated: true,
});

export const loginCallbackRoutes = buildCallbackRoutes({
  operationIdPrefix: "loginCallback",
});
