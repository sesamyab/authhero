import { LogTypes } from "@authhero/adapter-interfaces";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { logMessage } from "../../helpers/logging";
import { Bindings, Variables } from "../../types";
import { isValidRedirectUrl } from "../../utils/is-valid-redirect-url";
import { clearAuthCookie, getAllAuthCookies } from "../../utils/cookies";
import { setTenantId } from "../../helpers/set-tenant-id";
import { getEnrichedClient } from "../../helpers/client";
import { prefetchClientBundle } from "../../helpers/prefetch-client-bundle";
import { cimdTenantHint, isCimdClientId } from "../../helpers/cimd";
import { sendBackchannelLogout } from "../../helpers/backchannel-logout";
import { sessionImpersonationContext } from "../../helpers/impersonation";
import { ImpersonationContext } from "../../types/Variables";
import { defineRoute } from "../../utils/define-route";
import { renderInvalidLogoutUrlPage } from "../universal-login/branded-error-response";
const getRoot = defineRoute({
  route: createRoute({
    tags: ["oauth2"],
    method: "get",
    path: "/",
    request: {
      query: z.object({
        client_id: z.string(),
        returnTo: z.string().optional(),
      }),
      header: z.object({
        cookie: z.string().optional(),
      }),
    },
    responses: {
      200: {
        description:
          "Logged out; no returnTo and no allowed logout URL to redirect to",
      },
      302: {
        description: "Log the user out",
      },
      400: {
        description: "returnTo is not an allowed logout URL",
      },
    },
  }),
  handler: async (ctx) => {
    const { client_id, returnTo } = ctx.req.valid("query");

    if (!isCimdClientId(client_id)) {
      await prefetchClientBundle(ctx, { client_id }).catch(() => {});
    }

    let client;
    try {
      client = await getEnrichedClient(
        ctx.env,
        client_id,
        cimdTenantHint(client_id, ctx.var.tenant_id),
      );
    } catch {
      return ctx.text("OK");
    }

    // A temporary solution to handle cross tenant clients
    let defaultClient;
    try {
      defaultClient = await getEnrichedClient(ctx.env, "DEFAULT_CLIENT");
    } catch {
      // DEFAULT_CLIENT may not exist
    }

    ctx.set("client_id", client_id);
    setTenantId(ctx, client.tenant.id);

    const allowedLogoutUrls = [
      ...(client.allowed_logout_urls || []),
      ...(defaultClient?.allowed_logout_urls || []),
    ];
    const isAllowedLogoutUrl = (url: string) =>
      isValidRedirectUrl(url, allowedLogoutUrls, {
        allowPathWildcards: true,
        allowSubDomainWildcards: true,
      });

    // An explicit returnTo that isn't allowed fails the logout, as on Auth0.
    if (returnTo && !isAllowedLogoutUrl(returnTo)) {
      logMessage(ctx, client.tenant.id, {
        type: LogTypes.FAILED_LOGOUT,
        description: "Invalid redirect uri",
      });
      return renderInvalidLogoutUrlPage(ctx, client.tenant.id, returnTo);
    }

    // Without returnTo, Auth0 sends the user to the first of the application's
    // own Allowed Logout URLs. An allowed Referer is still honoured first, as
    // it always has been here; one that isn't allowed is ignored rather than
    // failing the logout. The stored client is read because the enriched one
    // also lists the control plane's URLs and the issuer, which the
    // application never registered. A pattern can't be redirected to, so
    // wildcard entries are skipped. With no target the logout still happens
    // and the response is a plain "OK".
    const fallbackRedirectUri = async (): Promise<string | undefined> => {
      const referer = ctx.req.header("referer");
      if (referer && isAllowedLogoutUrl(referer)) return referer;
      const storedClient = await ctx.env.data.clients
        .get(client.tenant.id, client_id)
        .catch(() => null);
      return (storedClient?.allowed_logout_urls || []).find(
        (url) => !url.includes("*"),
      );
    };
    const redirectUri = returnTo || (await fallbackRedirectUri());

    const cookie = ctx.req.header("cookie");

    let impersonation: ImpersonationContext | undefined;
    // The session cookie is set non-partitioned and partitioned, and the two
    // can point to different sessions; end every session this browser sent.
    for (const tokenState of new Set(
      getAllAuthCookies(client.tenant.id, cookie),
    )) {
      const session = await ctx.env.data.sessions.get(
        client.tenant.id,
        tokenState,
      );
      if (session) {
        const user = await ctx.env.data.users.get(
          client.tenant.id,
          session.user_id,
        );
        if (user) {
          ctx.set("user_id", user.user_id);
          ctx.set("connection", user.connection);
        }
        impersonation ??= await sessionImpersonationContext(
          ctx,
          client.tenant.id,
          session,
          client_id,
        );

        // Front-channel logout ends the browser session only. Refresh
        // tokens are grants, not sessions — the auth cookie is shared by
        // every client on the tenant, so cascading revocation here would
        // kill other clients' tokens (and this endpoint is an
        // unauthenticated GET). Auth0 behaves the same; clients revoke
        // their own tokens via POST /oauth/revoke (RFC 7009).
        await ctx.env.data.sessions.update(client.tenant.id, tokenState, {
          revoked_at: new Date().toISOString(),
        });

        sendBackchannelLogout(ctx, client.tenant.id, session);
      }
    }
    logMessage(ctx, client.tenant.id, {
      type: LogTypes.SUCCESS_LOGOUT,
      description: "User successfully logged out",
      // The session is the signed-in user's, also when they acted as another.
      ...(impersonation
        ? {
            impersonation,
            userId: impersonation.impersonator.user_id,
            connection: ctx.var.connection,
          }
        : {}),
    });

    const headers = new Headers();
    const clearCookies = clearAuthCookie(client.tenant.id, ctx.var.host);
    clearCookies.forEach((cookie) => {
      headers.append("set-cookie", cookie);
    });

    if (!redirectUri) {
      return new Response("OK", { status: 200, headers });
    }

    headers.set("location", redirectUri);

    return new Response("Redirecting", {
      status: 302,
      headers,
    });
  },
});

export const logoutRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>().openapiRoutes([getRoot] as const);
