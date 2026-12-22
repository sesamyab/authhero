import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { AuthParams } from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../../types";
import { getAuthCookie } from "../../utils/cookies";
import { getEnrichedClient } from "../../helpers/client";
import { prefetchClientBundle } from "../../helpers/prefetch-client-bundle";
import { cimdTenantHint, isCimdClientId } from "../../helpers/cimd";
import { nanoid } from "nanoid";
import { UNIVERSAL_AUTH_SESSION_EXPIRES_IN_SECONDS } from "../../constants";
import { stringifyAuth0Client } from "../../utils/client-info";
import { getSelfCallbacks, getUniversalLoginUrl } from "../../variables";
import { verifyRequestOrigin } from "../../utils/request-origin";
import { HTTPException } from "hono/http-exception";
import { isValidRedirectUrl } from "../../utils/is-valid-redirect-url";
import { setTenantId } from "../../helpers/set-tenant-id";
import { defineRoute } from "../../utils/define-route";
import { accountScreenPath } from "../../helpers/account-state";
import { createLoginSessionWithData } from "../../state-machines/login-session-data";
import { isSessionAllowedByWorkspacePolicy } from "../../helpers/workspace-enforcement";
import { isReassignedSession } from "../../helpers/impersonation";
const getRoot = defineRoute({
  route: createRoute({
    tags: ["oauth"],
    method: "get",
    path: "/",
    request: {
      query: z.object({
        client_id: z.string(),
        redirect_url: z.string().optional(),
        login_hint: z.string().toLowerCase().optional(),
        screen_hint: z
          .enum(["account", "change-email", "change-phone", "change-password"])
          .optional()
          .default("account"),
      }),
    },
    responses: {
      302: {
        description:
          "Redirect to the account page with login session state or login page",
        headers: z.object({
          Location: z.string().url(),
        }),
      },
      400: {
        description:
          "Bad Request. Invalid parameters or other client-side errors.",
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
  handler: async (ctx) => {
    const { env } = ctx;
    const { client_id, redirect_url, login_hint, screen_hint } =
      ctx.req.valid("query");

    ctx.set("log", "account");

    if (!isCimdClientId(client_id)) {
      await prefetchClientBundle(ctx, { client_id }).catch(() => {});
    }

    const client = await getEnrichedClient(
      env,
      client_id,
      cimdTenantHint(client_id, ctx.var.tenant_id),
    );
    ctx.set("client_id", client.client_id);
    setTenantId(ctx, client.tenant.id);

    const authParams: AuthParams = {
      redirect_uri: redirect_url || ctx.req.url,
      client_id,
      username: login_hint,
    };

    const origin = ctx.req.header("origin");
    if (origin && !verifyRequestOrigin(origin, client.web_origins || [])) {
      throw new HTTPException(403, {
        message: `Origin ${origin} not allowed`,
      });
    }

    // Without `redirect_url` the way back is this request's own URL, which
    // needs no check. A supplied one must be a callback of the client.
    if (redirect_url) {
      // Copy: pushing onto client.callbacks directly would mutate the client
      const validCallbacks = [...(client.callbacks || [])];
      if (ctx.var.host) {
        validCallbacks.push(
          ...getSelfCallbacks(ctx.env, ctx.var.custom_domain),
        );
      }

      if (
        !isValidRedirectUrl(redirect_url, validCallbacks, {
          allowPathWildcards: true,
          allowSubDomainWildcards: true,
        })
      ) {
        throw new HTTPException(400, {
          message: `Invalid redirect URI - ${redirect_url}`,
        });
      }
    }

    // Fetch the cookie to check for existing session
    const authCookie = getAuthCookie(
      client.tenant.id,
      ctx.req.header("cookie"),
    );

    const session = authCookie
      ? await env.data.sessions.get(client.tenant.id, authCookie)
      : undefined;
    let validSession =
      session && !session.revoked_at && !isReassignedSession(session)
        ? session
        : undefined;

    // If SSO is disabled for this client, ignore any existing session
    if (client.sso_disabled) {
      validSession = undefined;
    }

    // Nor may one be used that lacks the Google Workspace sign-in the
    // account's domain requires.
    if (
      validSession &&
      !(await isSessionAllowedByWorkspacePolicy(
        ctx,
        client.tenant.id,
        validSession,
      ))
    ) {
      validSession = undefined;
    }

    const url = new URL(ctx.req.url);
    if (ctx.var.custom_domain) {
      url.hostname = ctx.var.custom_domain;
    }

    const { ip, auth0_client, useragent } = ctx.var;

    // Convert structured auth0_client back to string for storage
    const auth0Client = stringifyAuth0Client(auth0_client);

    // Create a login session to store the authParams and redirectUrl
    const loginSession = await createLoginSessionWithData(
      env.data.loginSessions,
      client.tenant.id,
      {
        expires_at: new Date(
          Date.now() + UNIVERSAL_AUTH_SESSION_EXPIRES_IN_SECONDS * 1000,
        ).toISOString(),
        authParams,
        csrf_token: nanoid(),
        authorization_url: url.toString(),
        ip,
        useragent,
        auth0Client,
      },
      // Login completion reads this to open the account screen after a login
      // instead of answering redirect_url as an OAuth request would.
      { account: { screen: screen_hint } },
    );

    // If there's a valid session, connect it to the login session
    if (validSession) {
      // If login_hint is provided, check that the session user matches
      if (login_hint) {
        const user = await env.data.users.get(
          client.tenant.id,
          validSession.user_id,
        );

        // Only connect the session if the user email matches the login_hint
        if (user?.email !== login_hint) {
          // Session user doesn't match login_hint, redirect to login
          return ctx.redirect(
            `${getUniversalLoginUrl(ctx.env, ctx.var.custom_domain)}login/identifier?state=${encodeURIComponent(loginSession.id)}`,
          );
        }
      }

      // Connect the login session to the existing session
      await env.data.loginSessions.update(client.tenant.id, loginSession.id, {
        session_id: validSession.id,
      });

      // The change-email screen fires `pre-screen` when it renders, so an
      // Action can still send the user elsewhere or deny the change.
      const screenUrl = new URL(accountScreenPath(screen_hint), ctx.req.url);
      screenUrl.searchParams.set("state", loginSession.id);
      return ctx.redirect(screenUrl.toString());
    }

    // No valid session, redirect to login
    return ctx.redirect(
      `${getUniversalLoginUrl(ctx.env, ctx.var.custom_domain)}login/identifier?state=${encodeURIComponent(loginSession.id)}`,
    );
  },
});

export const accountRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>().openapiRoutes([getRoot] as const);
