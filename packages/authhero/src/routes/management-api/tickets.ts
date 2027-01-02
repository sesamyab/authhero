/**
 * Auth0-compatible /api/v2/tickets endpoints.
 *
 * - POST /api/v2/tickets/email-verification — issue a single-use URL that
 *   marks the targeted user's email as verified when followed.
 * - POST /api/v2/tickets/password-change — issue a single-use URL that lets
 *   the targeted user set a new password.
 *
 * Tickets are persisted in the `codes` table with `code_type: "ticket"` and
 * the URL points at /u/tickets/<type>?ticket=<code_id>, where a follower
 * route consumes the code, performs the action, then redirects to either the
 * caller-supplied `result_url` or the screen for password set.
 */

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  managementValidationHook,
  notFound,
} from "../../errors/management-api-error";
import { nanoid } from "nanoid";
import {
  LogTypes,
  User,
  escapeLuceneValue,
} from "@authhero/adapter-interfaces";
import type { Context } from "hono";
import { Bindings, Variables } from "../../types";
import { isHTTPExceptionLike } from "../../errors/is-http-exception-like";
import { EnrichedClient, getEnrichedClient } from "../../helpers/client";
import { cimdTenantHint } from "../../helpers/cimd";
import { resolvePasswordResetTarget } from "../../helpers/password-reset-target";
import { HTTPException } from "hono/http-exception";
import { logMessage } from "../../helpers/logging";
import { isSameIdentifier, normalizeEmail } from "../../utils/email";
import { isUsernamePasswordProvider } from "../../utils/username-password-provider";
import { buildTicketUrl } from "../../helpers/self-service-tickets";

import { defineRoute } from "../../utils/define-route";
import { requireTenantId } from "./helpers";
import { LOGIN_PATH_SEGMENT } from "../../login-path";
const DEFAULT_TTL_SEC = 432000; // 5 days, matches Auth0 default

const emailVerificationTicketBodySchema = z.object({
  user_id: z.string(),
  result_url: z.string().url().optional(),
  ttl_sec: z.number().int().positive().max(2592000).optional(),
  client_id: z.string().optional(),
  organization_id: z.string().optional(),
  identity: z
    .object({
      user_id: z.string().optional(),
      provider: z.string().optional(),
    })
    .optional(),
  includeEmailInRedirect: z.boolean().optional(),
});

const passwordChangeTicketBodySchema = z.object({
  user_id: z.string().optional(),
  email: z.string().email().optional(),
  connection_id: z.string().optional(),
  result_url: z.string().url().optional(),
  ttl_sec: z.number().int().positive().max(2592000).optional(),
  client_id: z.string().optional(),
  organization_id: z.string().optional(),
  mark_email_as_verified: z.boolean().optional(),
  includeEmailInRedirect: z.boolean().optional(),
  new_password: z.string().optional(),
});

const ticketResponseSchema = z.object({
  ticket: z.string().openapi({
    description: "A URL representing the ticket. Single-use, time-limited.",
  }),
});

/**
 * The user whose password the ticket's link can change. With several database
 * users on one address (an `auth0` and a legacy `auth2` one, for example) that
 * is the one a password reset through the client finds. `undefined` when there
 * is none, or no such client: opening the link then says so.
 */
async function findPasswordUser(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  tenantId: string,
  requestedClientId: string | undefined,
  users: User[],
): Promise<User | undefined> {
  // The same default as the link itself.
  const clientId =
    requestedClientId ??
    (await ctx.env.data.clients.list(tenantId)).clients[0]?.client_id;
  if (!clientId) return undefined;

  let client: EnrichedClient;
  try {
    client = await getEnrichedClient(
      ctx.env,
      clientId,
      cimdTenantHint(clientId, tenantId),
    );
  } catch (error) {
    if (isHTTPExceptionLike(error) && error.status < 500) return undefined;
    throw error;
  }
  if (client.tenant.id !== tenantId) return undefined;

  const primariesFirst = [
    ...users.filter((user) => !user.linked_to),
    ...users.filter((user) => user.linked_to),
  ];
  for (const user of primariesFirst) {
    if (await resolvePasswordResetTarget(ctx.env, client, user)) return user;
  }
  return undefined;
}

const postEmailVerification = defineRoute({
  route: createRoute({
    tags: ["tickets"],
    method: "post",
    path: "/email-verification",
    request: {
      headers: z.object({ "tenant-id": z.string().optional() }),
      body: {
        content: {
          "application/json": {
            schema: emailVerificationTicketBodySchema,
          },
        },
      },
    },
    security: [{ Bearer: ["create:user_tickets"] }],
    responses: {
      201: {
        description: "Email verification ticket created",
        content: {
          "application/json": { schema: ticketResponseSchema },
        },
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const body = ctx.req.valid("json");

    const user = await ctx.env.data.users.get(tenantId, body.user_id);
    if (!user) {
      throw notFound.user();
    }

    const ticketId = nanoid();
    const ttl = body.ttl_sec ?? DEFAULT_TTL_SEC;
    const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();

    await ctx.env.data.codes.create(tenantId, {
      code_id: ticketId,
      code_type: "ticket",
      login_id: ticketId,
      user_id: user.user_id,
      expires_at: expiresAt,
      redirect_uri: body.result_url,
      state: JSON.stringify({
        purpose: "email_verification",
        client_id: body.client_id,
        organization_id: body.organization_id,
        result_url: body.result_url,
        includeEmailInRedirect: body.includeEmailInRedirect,
      }),
    });

    const ticketUrl = await buildTicketUrl(
      ctx,
      `${LOGIN_PATH_SEGMENT}/tickets/email-verification`,
      ticketId,
      tenantId,
    );

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Create Email Verification Ticket",
      targetType: "ticket",
      targetId: ticketId,
      userId: user.user_id,
    });

    return ctx.json({ ticket: ticketUrl }, { status: 201 });
  },
});

const postPasswordChange = defineRoute({
  route: createRoute({
    tags: ["tickets"],
    method: "post",
    path: "/password-change",
    request: {
      headers: z.object({ "tenant-id": z.string().optional() }),
      body: {
        content: {
          "application/json": {
            schema: passwordChangeTicketBodySchema,
          },
        },
      },
    },
    security: [{ Bearer: ["create:user_tickets"] }],
    responses: {
      201: {
        description: "Password change ticket created",
        content: {
          "application/json": { schema: ticketResponseSchema },
        },
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const body = ctx.req.valid("json");

    // Resolve user from user_id, or email + connection_id (Auth0 alternative).
    let userId = body.user_id;
    if (!userId) {
      if (!body.email) {
        throw new HTTPException(400, {
          message: "user_id or email is required",
        });
      }
      let connectionName: string | undefined;
      if (body.connection_id) {
        const connection = await ctx.env.data.connections.get(
          tenantId,
          body.connection_id,
        );
        if (!connection) {
          throw notFound.connection();
        }
        connectionName = connection.name;
      }
      const normalizedEmail = normalizeEmail(body.email);
      const q = connectionName
        ? `email:${escapeLuceneValue(normalizedEmail)} connection:${escapeLuceneValue(connectionName)}`
        : `email:${escapeLuceneValue(normalizedEmail)}`;
      const { users } = await ctx.env.data.users.list(tenantId, {
        q,
        per_page: 10,
      });
      // A linked user often has the email of its primary. Only a database user
      // can have its password changed, so one of those goes first, and a
      // primary goes before a linked user.
      const matches = users.filter((u) =>
        isSameIdentifier(u.email, normalizedEmail),
      );
      const databaseUsers = matches.filter((u) =>
        isUsernamePasswordProvider(u.provider),
      );
      const candidates = databaseUsers.length > 0 ? databaseUsers : matches;
      const user =
        (databaseUsers.length > 1
          ? await findPasswordUser(ctx, tenantId, body.client_id, databaseUsers)
          : undefined) ??
        candidates.find((u) => !u.linked_to) ??
        candidates[0];
      if (!user) {
        throw notFound.user();
      }
      userId = user.user_id;
    }

    const ticketId = nanoid();
    const ttl = body.ttl_sec ?? DEFAULT_TTL_SEC;
    const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();

    await ctx.env.data.codes.create(tenantId, {
      code_id: ticketId,
      code_type: "ticket",
      login_id: ticketId,
      user_id: userId,
      expires_at: expiresAt,
      redirect_uri: body.result_url,
      state: JSON.stringify({
        purpose: "password_change",
        client_id: body.client_id,
        organization_id: body.organization_id,
        connection_id: body.connection_id,
        result_url: body.result_url,
        mark_email_as_verified: body.mark_email_as_verified,
      }),
    });

    const ticketUrl = await buildTicketUrl(
      ctx,
      `${LOGIN_PATH_SEGMENT}/tickets/password-change`,
      ticketId,
      tenantId,
    );

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Create Password Change Ticket",
      targetType: "ticket",
      targetId: ticketId,
      userId,
    });

    return ctx.json({ ticket: ticketUrl }, { status: 201 });
  },
});

export const ticketsRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  postEmailVerification,
  postPasswordChange,
] as const);
