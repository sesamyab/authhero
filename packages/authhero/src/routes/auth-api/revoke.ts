import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { Bindings, Variables } from "../../types";
import { JSONHTTPException } from "../../errors/json-http-exception";
import { getEnrichedClient } from "../../helpers/client";
import { prefetchClientBundle } from "../../helpers/prefetch-client-bundle";
import { isCimdClientId } from "../../helpers/cimd";
import { isGrantTypeAllowed } from "../../helpers/grant-types";
import {
  authenticateClientAssertion,
  peekAssertionClientId,
} from "../../helpers/authenticate-client-assertion";
import {
  findPresentedRefreshToken,
  isRefreshTokenClientAccepted,
  revokeRefreshTokenFamily,
} from "../../helpers/refresh-tokens";
import { logMessage } from "../../helpers/logging";
import { parseBasicAuthHeader } from "../../utils/auth-header";
import { setTenantId } from "../../helpers/set-tenant-id";
import { GrantType, LogTypes } from "@authhero/adapter-interfaces";

import { defineRoute } from "../../utils/define-route";
// RFC 7009 §2.1 — only refresh_token is currently revocable. Access tokens
// are stateless JWTs and are not tracked server-side, so the hint is accepted
// but ignored for access_token; the server still responds 200 per §2.2.
const revokeRequestSchema = z.object({
  token: z.string(),
  token_type_hint: z.enum(["refresh_token", "access_token"]).optional(),
  client_id: z.string().optional(),
  client_secret: z.string().optional(),
  client_assertion: z.string().optional(),
  client_assertion_type: z.string().optional(),
});
const postRoot = defineRoute({
  route: createRoute({
    tags: ["oauth2"],
    method: "post",
    path: "/",
    request: {
      body: {
        content: {
          "application/x-www-form-urlencoded": { schema: revokeRequestSchema },
          "application/json": { schema: revokeRequestSchema },
        },
      },
    },
    responses: {
      200: { description: "Token revoked (or no-op for unknown tokens)" },
      400: {
        description: "Bad Request",
        content: {
          "application/json": {
            schema: z.object({
              error: z.string(),
              error_description: z.string().optional(),
            }),
          },
        },
      },
      401: {
        description: "Unauthorized — client authentication failed",
        content: {
          "application/json": {
            schema: z.object({
              error: z.string(),
              error_description: z.string().optional(),
            }),
          },
        },
      },
    },
  }),
  handler: async (ctx) => {
    const contentType = ctx.req.header("Content-Type") || "";
    const body = contentType.includes("application/json")
      ? ctx.req.valid("json")
      : ctx.req.valid("form");

    const basicAuth = parseBasicAuthHeader(ctx.req.header("Authorization"));
    const params = { ...body, ...basicAuth };

    const requestedClientId =
      params.client_id ||
      (params.client_assertion
        ? peekAssertionClientId(params.client_assertion)
        : undefined);
    if (!requestedClientId) {
      throw new JSONHTTPException(400, {
        error: "invalid_request",
        error_description: "client_id is required",
      });
    }

    if (!isCimdClientId(requestedClientId)) {
      await prefetchClientBundle(ctx, {
        client_id: requestedClientId,
        tenant_id: ctx.var.tenant_id,
      }).catch(() => {});
    }

    // An assertion that was sent must verify, whatever the client could have
    // done without one.
    const clientId = params.client_assertion
      ? await authenticateClientAssertion(ctx, {
          client_assertion: params.client_assertion,
          client_assertion_type: params.client_assertion_type,
          client_id: requestedClientId,
          client_secret: params.client_secret,
        })
      : requestedClientId;
    ctx.set("client_id", clientId);

    // Mask "client not found" (403 from getEnrichedClient) as 401 invalid_client
    // so a request with credentials gets the same answer for an unknown
    // client_id as for a wrong client_secret.
    let client;
    try {
      client = await getEnrichedClient(ctx.env, clientId, ctx.var.tenant_id);
    } catch (err) {
      if (err instanceof JSONHTTPException && err.status === 403) {
        throw new JSONHTTPException(401, {
          error: "invalid_client",
          error_description: "Client authentication failed",
        });
      }
      throw err;
    }

    // RFC 7009 §2.1 leaves client authentication to the token endpoint's
    // terms, so this follows the refresh_token grant: the secret is checked
    // when it is sent, and a client that the grant accepts without one may
    // revoke without one too (a browser app signing out). Nothing here may
    // depend on the token, or the answer would tell whether it exists.
    if (
      !isRefreshTokenClientAccepted(client, params.client_secret) ||
      (params.client_secret && !client.client_secret)
    ) {
      throw new JSONHTTPException(401, {
        error: "invalid_client",
        error_description: "Client authentication failed",
      });
    }
    const authenticated =
      !!params.client_secret ||
      ctx.var.client_authenticated_via_assertion === true;
    if (
      !authenticated &&
      client.client_secret &&
      !isGrantTypeAllowed(client, GrantType.RefreshToken)
    ) {
      throw new JSONHTTPException(401, {
        error: "invalid_client",
        error_description: "Client authentication required",
      });
    }

    setTenantId(ctx, client.tenant.id);

    // Per §2.2 the server responds 200 whether or not the token exists, to
    // prevent token-scanning probes. We only act when the token belongs to the
    // requesting client; mismatches are silently ignored. A token that is
    // already rotated, expired or revoked still identifies its family, which
    // may have a live member.
    if (params.token_type_hint !== "access_token") {
      const refreshToken = await findPresentedRefreshToken(
        ctx.env.data,
        client.tenant.id,
        params.token,
      );

      if (refreshToken && refreshToken.client_id === client.client_id) {
        const revoked = await revokeRefreshTokenFamily(
          ctx.env.data,
          client.tenant.id,
          refreshToken,
        );
        if (revoked > 0) {
          logMessage(ctx, client.tenant.id, {
            type: LogTypes.SUCCESS_REVOCATION,
            description: `Revoked ${revoked} refresh token(s)`,
            userId: refreshToken.user_id,
          });
        }
      }
    }

    return ctx.body(null, 200, {
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    });
  },
});

export const revokeRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>().openapiRoutes([postRoot] as const);
