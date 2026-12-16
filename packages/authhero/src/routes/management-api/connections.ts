import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  conflict,
  managementError,
  managementValidationHook,
  notFound,
} from "../../errors/management-api-error";
import { Context } from "hono";
import { Bindings, Variables } from "../../types";
import { HTTPException } from "hono/http-exception";
import { logMessage } from "../../helpers/logging";
import { querySchema } from "../../types";
import {
  Connection,
  connectionInsertSchema,
  connectionSchema,
  LogTypes,
  Strategy,
} from "@authhero/adapter-interfaces";
import { parseSort } from "../../utils/sort";
import { generateConnectionId } from "../../utils/entity-id";
import {
  ensureTryConnectionClient,
  getTryConnectionResultUrl,
} from "../../helpers/try-connection-client";
import { getEnrichedClient } from "../../helpers/client";
import { getTenantCustomDomain } from "../../helpers/custom-domain";
import { getAuthUrl } from "../../variables";
import { passwordGrant } from "../../authentication-flows/password";
import { isDatabaseConnectionStrategy } from "../../utils/username-password-provider";
import { userIdIncludesConnection } from "../../helpers/federated-user-id";
import { nanoid } from "nanoid";

import { defineRoute } from "../../utils/define-route";
import {
  requireTenantId,
  withTotals,
  listResponse,
  providedFields,
} from "./helpers";
import {
  keepStoredSecrets,
  normalizeSecretWrites,
  secretDestinationChanges,
  redactSecretOptions,
  stripConnectionSecrets,
} from "../../helpers/connection-secrets";
import {
  assertEnforcementSupported,
  assertGoogleWorkspaceIdentity,
  resolveGoogleWorkspaceOptions,
  withSetupUrls,
} from "../../helpers/google-workspace-connection";
import { removeDirectoryProvisioning } from "../../helpers/directory-sync/remove-provisioning";
import { resolveSamlConnectionOptions } from "../../helpers/saml-connection-options";
import { isSystemClient } from "../../helpers/system-clients";

/** How this router returns connections. */
async function toPublicConnections(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  tenantId: string,
  connections: Connection[],
): Promise<Connection[]> {
  return (await withSetupUrls(ctx, tenantId, connections)).map(
    stripConnectionSecrets,
  );
}

async function toPublicConnection(
  ctx: Context<{ Bindings: Bindings; Variables: Variables }>,
  tenantId: string,
  connection: Connection,
): Promise<Connection> {
  const [result] = await toPublicConnections(ctx, tenantId, [connection]);
  return result ?? stripConnectionSecrets(connection);
}

const connectionsWithTotalsSchema = withTotals({
  connections: z.array(connectionSchema),
});

// Checkpoint (keyset) pagination response: items plus an opaque cursor.
const connectionsWithNextSchema = z.object({
  connections: z.array(connectionSchema),
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});

// Schema for the connection clients response
const connectionClientsResponseSchema = z.object({
  enabled_clients: z.array(
    z.object({
      client_id: z.string(),
      name: z.string(),
    }),
  ),
});

// Schema for updating connection clients
const updateConnectionClientsSchema = z.array(
  z.object({
    client_id: z.string(),
    status: z.boolean(),
  }),
);
const getRoot = defineRoute({
  route: createRoute({
    tags: ["connections"],
    method: "get",
    path: "/",
    request: {
      query: querySchema,
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },

    security: [
      {
        Bearer: ["read:connections"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              z.array(connectionSchema),
              connectionsWithTotalsSchema,
              connectionsWithNextSchema,
            ]),
          },
        },
        description: "List of connections",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const {
      page,
      per_page,
      include_totals = false,
      sort,
      q,
      from,
      take,
    } = ctx.req.valid("query");

    const result = await ctx.env.data.connections.list(tenantId, {
      page,
      per_page,
      include_totals,
      sort: parseSort(sort),
      q,
      from,
      take,
    });

    const connections = await toPublicConnections(
      ctx,
      tenantId,
      result.connections,
    );

    // Keyset (checkpoint) pagination: return Auth0's { items, next } shape so
    // callers can walk past the first page with the opaque cursor. The offset
    // mode below (page/per_page + include_totals) is untouched.
    if (from !== undefined || take !== undefined) {
      return ctx.json({ connections, next: result.next });
    }

    return ctx.json(
      listResponse(include_totals, { ...result, connections }, "connections"),
    );
  },
});

const getById = defineRoute({
  route: createRoute({
    tags: ["connections"],
    method: "get",
    path: "/{id}",
    request: {
      params: z.object({
        id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },

    security: [
      {
        Bearer: ["read:connections"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: connectionSchema,
          },
        },
        description: "A connection",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");

    const connection = await ctx.env.data.connections.get(tenantId, id);

    if (!connection) {
      throw notFound.connection();
    }

    return ctx.json(await toPublicConnection(ctx, tenantId, connection));
  },
});

const deleteById = defineRoute({
  route: createRoute({
    tags: ["connections"],
    method: "delete",
    path: "/{id}",
    request: {
      params: z.object({
        id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["delete:connections"],
      },
    ],
    responses: {
      200: {
        description: "Status",
      },
      204: {
        description: "The connection does not exist",
      },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const tenantId = requireTenantId(ctx);

    const result = await ctx.env.data.connections.remove(tenantId, id);
    // Also when the connection is gone already: a retry then finishes a
    // cleanup that failed before. Nothing is removed when there is nothing.
    await removeDirectoryProvisioning(ctx.env.data, tenantId, id);
    // Auth0 answers 204 for deleting a connection that doesn't exist.
    if (!result) {
      return ctx.body(null, 204);
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Delete a Connection",
      targetType: "connection",
      targetId: id,
    });

    return ctx.text("OK");
  },
});

const patchById = defineRoute({
  route: createRoute({
    tags: ["connections"],
    method: "patch",
    path: "/{id}",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object(connectionInsertSchema.shape).partial(),
          },
        },
      },
      params: z.object({
        id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["update:connections"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: connectionSchema,
          },
        },
        description: "The updated connection",
      },
      400: {
        description:
          "A secret must be provided again because a field that decides where it is sent changed",
      },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const { provisioning_ticket_url: _responseOnly, ...body } =
      await providedFields(ctx, ctx.req.valid("json"));
    const tenantId = requireTenantId(ctx);

    const connectionBefore = await ctx.env.data.connections.get(tenantId, id);

    const renamed =
      !!connectionBefore &&
      body.name !== undefined &&
      body.name !== connectionBefore.name;

    // User identities retain this name for the self-service domain trust check.
    if (renamed && connectionBefore.self_service) {
      throw new HTTPException(400, {
        message: "Self-service connections cannot be renamed",
      });
    }

    // Users of these connections store the connection's name, and their user
    // ids include it (`oidc|{connection}|{sub}`), as in Auth0, where a
    // connection's name cannot be changed.
    if (renamed && userIdIncludesConnection(connectionBefore.strategy)) {
      throw new HTTPException(400, {
        message: `The name of a ${connectionBefore.strategy} connection cannot be changed`,
      });
    }

    if (connectionBefore) {
      assertGoogleWorkspaceIdentity(connectionBefore, body);
    }

    // GET responses strip secrets, so a read→edit→PATCH round-trip would
    // otherwise wipe them. Preserve existing secret fields when the caller
    // didn't send a new value, matching Auth0's "missing = keep" contract.
    // Build a separate patch payload so the original `body` stays free of
    // backfilled secrets for audit logging.
    let patchBody = body;
    // A write that changes the strategy without sending options keeps every
    // stored secret, so the same rule applies to it.
    const options =
      body.options ??
      (connectionBefore?.options &&
      body.strategy !== undefined &&
      body.strategy !== connectionBefore.strategy
        ? redactSecretOptions(connectionBefore.options)
        : undefined);
    if (options) {
      const { options: mergedOptions, kept } = keepStoredSecrets(
        normalizeSecretWrites(options),
        connectionBefore?.options,
      );

      // A kept secret must be sent again when the write changes where it is
      // sent (an endpoint, issuer, domain, tenant or account).
      if (connectionBefore) {
        const destination = secretDestinationChanges({
          strategyBefore: connectionBefore.strategy,
          strategyAfter: body.strategy ?? connectionBefore.strategy,
          before: connectionBefore.options ?? {},
          after: mergedOptions,
          kept,
        });
        if (destination) {
          throw managementError(
            400,
            `${destination.missing.join(", ")} must be provided when ${destination.changed.join(", ")} changes`,
            "invalid_body",
          );
        }
      }

      const strategy = body.strategy ?? connectionBefore?.strategy;
      if (strategy) assertEnforcementSupported(strategy, mergedOptions);
      let resolved = mergedOptions;
      if (strategy === Strategy.SAMLP) {
        resolved = await resolveSamlConnectionOptions(
          ctx,
          mergedOptions,
          connectionBefore?.options,
        );
      } else if (strategy === Strategy.GOOGLE_APPS) {
        resolved = await resolveGoogleWorkspaceOptions(
          ctx,
          tenantId,
          mergedOptions,
          connectionBefore ?? undefined,
        );
      }
      patchBody = { ...body, options: resolved };
    }

    // The options were merged with the stored ones, so they are written only
    // while the connection is as it was read: a concurrent write, such as the
    // tokens of a Google Workspace setup, is not undone.
    const result = await ctx.env.data.connections.update(
      tenantId,
      id,
      patchBody,
      patchBody.options && connectionBefore?.updated_at
        ? { updated_at: connectionBefore.updated_at }
        : undefined,
    );
    if (!result) {
      if (
        connectionBefore &&
        (await ctx.env.data.connections.get(tenantId, id))
      ) {
        throw conflict.other(
          "The connection was changed while it was updated. Try again.",
        );
      }
      throw notFound.connection();
    }

    const connection = await ctx.env.data.connections.get(tenantId, id);

    if (!connection) {
      throw notFound.connection();
    }

    // Secrets are kept out of API responses, so they must stay out of the
    // audit log too — it would otherwise store them in plaintext.
    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update a Connection",
      beforeState: connectionBefore
        ? (stripConnectionSecrets(connectionBefore) as Record<string, unknown>)
        : undefined,
      afterState: stripConnectionSecrets(connection) as Record<string, unknown>,
      targetType: "connection",
      targetId: id,
      body: body.options
        ? { ...body, options: redactSecretOptions(body.options) }
        : body,
    });

    return ctx.json(await toPublicConnection(ctx, tenantId, connection));
  },
});

const postRoot = defineRoute({
  route: createRoute({
    tags: ["connections"],
    method: "post",
    path: "/",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object(connectionInsertSchema.shape),
          },
        },
      },
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["create:connections"],
      },
    ],
    responses: {
      201: {
        content: {
          "application/json": {
            schema: connectionSchema,
          },
        },
        description: "A connection",
      },
    },
  }),
  handler: async (ctx) => {
    const { provisioning_ticket_url: _responseOnly, ...body } =
      ctx.req.valid("json");
    const tenantId = requireTenantId(ctx);

    // Generate ID if not provided
    const connectionId = body.id || generateConnectionId();

    let options = body.options
      ? normalizeSecretWrites(body.options)
      : body.options;
    assertEnforcementSupported(body.strategy, options);
    if (body.strategy === "samlp" && options) {
      options = await resolveSamlConnectionOptions(ctx, options);
    }
    if (body.strategy === Strategy.GOOGLE_APPS) {
      options = await resolveGoogleWorkspaceOptions(
        ctx,
        tenantId,
        options ?? {},
      );
    }

    const connection = await ctx.env.data.connections.create(tenantId, {
      ...body,
      id: connectionId,
      options,
    });

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Create a Connection",
      afterState: stripConnectionSecrets(connection) as Record<string, unknown>,
      targetType: "connection",
      targetId: connection.id,
    });

    return ctx.json(await toPublicConnection(ctx, tenantId, connection), {
      status: 201,
    });
  },
});

const getByIdClients = defineRoute({
  route: createRoute({
    tags: ["connections"],
    method: "get",
    path: "/{id}/clients",
    request: {
      params: z.object({
        id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["read:connections"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: connectionClientsResponseSchema,
          },
        },
        description: "List of clients enabled for this connection",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");

    // First verify the connection exists
    const connection = await ctx.env.data.connections.get(tenantId, id);

    if (!connection) {
      throw notFound.connection();
    }

    // Filter to clients that have this connection enabled. Page through the
    // full client list — a single capped page would silently drop clients on
    // tenants with more than one page's worth.
    const enabledClients: { client_id: string; name: string }[] = [];
    const per_page = 1000;
    for (let page = 0; ; page++) {
      const { clients } = await ctx.env.data.clients.list(tenantId, {
        page,
        per_page,
      });
      enabledClients.push(
        ...clients
          .filter((client) => client.connections?.includes(id))
          .map((client) => ({
            client_id: client.client_id,
            name: client.name,
          })),
      );
      if (clients.length < per_page) break;
    }

    return ctx.json({ enabled_clients: enabledClients });
  },
});

const patchByIdClients = defineRoute({
  route: createRoute({
    tags: ["connections"],
    method: "patch",
    path: "/{id}/clients",
    request: {
      body: {
        content: {
          "application/json": {
            schema: updateConnectionClientsSchema,
          },
        },
      },
      params: z.object({
        id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["update:connections"],
      },
    ],
    responses: {
      204: {
        description: "Clients updated successfully (No Content)",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const body = ctx.req.valid("json");

    // First verify the connection exists
    const connection = await ctx.env.data.connections.get(tenantId, id);

    if (!connection) {
      throw notFound.connection();
    }

    // Apply the updates in request order to each client's current list, so a
    // client listed twice ends up as its last entry says, then write the
    // clients whose membership changed. Respond 204 to match Auth0's contract.
    const finalStates = new Map<
      string,
      { before: string[]; after: string[] }
    >();
    for (const clientUpdate of body) {
      let state = finalStates.get(clientUpdate.client_id);
      if (!state) {
        const client = await ctx.env.data.clients.get(
          tenantId,
          clientUpdate.client_id,
        );
        // Skip non-existent clients, and platform-managed ones, which the
        // management API treats as non-existent (as the client endpoints do).
        if (!client || isSystemClient(client)) {
          continue;
        }
        const before = client.connections || [];
        state = { before, after: before };
        finalStates.set(clientUpdate.client_id, state);
      }
      if (clientUpdate.status) {
        if (!state.after.includes(id)) {
          state.after = [...state.after, id];
        }
      } else {
        state.after = state.after.filter((c) => c !== id);
      }
    }

    for (const [clientId, { before, after }] of finalStates) {
      if (before.includes(id) !== after.includes(id)) {
        await ctx.env.data.clients.update(tenantId, clientId, {
          connections: after,
        });
      }
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update Connection Clients",
      targetType: "connection_client",
      targetId: id,
    });

    return ctx.body(null, 204);
  },
});

const postByIdTry = defineRoute({
  route: createRoute({
    tags: ["connections"],
    method: "post",
    path: "/{id}/try",
    request: {
      params: z.object({ id: z.string() }),
      headers: z.object({ "tenant-id": z.string().optional() }),
      body: {
        content: {
          "application/json": {
            schema: z
              .object({
                username: z.string().optional(),
                password: z.string().optional(),
              })
              .optional(),
          },
        },
      },
    },
    security: [{ Bearer: ["update:connections"] }],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              z.object({
                mode: z.literal("redirect"),
                authorize_url: z.string(),
                state: z.string(),
                result_url: z.string(),
                client_id: z.string(),
                connection: z.object({
                  id: z.string(),
                  name: z.string(),
                  strategy: z.string(),
                }),
              }),
              z.object({
                mode: z.literal("inline"),
                status: z.enum(["success", "error"]),
                connection_id: z.string(),
                connection_name: z.string(),
                strategy: z.string(),
                userinfo: z.record(z.string(), z.unknown()).optional(),
                raw: z.record(z.string(), z.unknown()).nullable().optional(),
                error: z.string().optional(),
                error_description: z.string().optional(),
              }),
            ]),
          },
        },
        description:
          "Test outcome (inline) or how to drive the test (redirect)",
      },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const tenantId = requireTenantId(ctx);

    const connection = await ctx.env.data.connections.get(tenantId, id);
    if (!connection) {
      throw notFound.connection();
    }
    const connectionId: string = connection.id ?? id;

    const clientId = await ensureTryConnectionClient(ctx.env, tenantId);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Try Connection initiated",
      targetType: "connection",
      targetId: id,
    });

    // Database connections complete inline — no browser round-trip needed.
    if (isDatabaseConnectionStrategy(connection.strategy)) {
      const body = ctx.req.valid("json") ?? {};
      if (!body.username || !body.password) {
        throw new HTTPException(400, {
          message:
            "username and password are required for database connections",
        });
      }

      const client = await getEnrichedClient(ctx.env, clientId, tenantId);
      try {
        const result = await passwordGrant(
          ctx,
          client,
          {
            username: body.username,
            password: body.password,
            client_id: clientId,
          },
          undefined,
          connection.name,
        );
        const { user } = result;
        return ctx.json({
          mode: "inline" as const,
          status: "success" as const,
          connection_id: connectionId,
          connection_name: connection.name,
          strategy: connection.strategy,
          userinfo: user as unknown as Record<string, unknown>,
          raw: user as unknown as Record<string, unknown>,
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Password login failed";
        const code =
          err && typeof err === "object" && "code" in err
            ? String((err as { code: unknown }).code)
            : "error";
        return ctx.json({
          mode: "inline" as const,
          status: "error" as const,
          connection_id: connectionId,
          connection_name: connection.name,
          strategy: connection.strategy,
          error: code,
          error_description: message,
        });
      }
    }

    // Browser-driven flow: build the /authorize URL pinned to this
    // connection and the internal test client. The state is generated
    // here so the portal can correlate the popup result.
    // Prefer the tenant's custom domain so the whole popup flow — including
    // the result page that posts back to the opener — runs on the same
    // origin the end user's real logins use.
    const customDomain = await getTenantCustomDomain(ctx.env, tenantId);

    const state = nanoid();
    const resultUrlObj = new URL(
      getTryConnectionResultUrl(ctx.env, customDomain),
    );
    // Propagate the caller's origin so the result screen can post the
    // outcome back to the exact opener instead of broadcasting with '*'.
    const requestOrigin = ctx.req.header("origin");
    if (requestOrigin) {
      try {
        const parsedOrigin = new URL(requestOrigin);
        if (parsedOrigin.origin === requestOrigin) {
          resultUrlObj.searchParams.set("opener_origin", requestOrigin);
        }
      } catch {
        // ignore malformed Origin header
      }
    }
    const resultUrl = resultUrlObj.toString();
    const authUrl = getAuthUrl(ctx.env, customDomain);
    const authorizeUrl = new URL(`${authUrl}authorize`);
    authorizeUrl.searchParams.set("client_id", clientId);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("scope", "openid profile email");
    authorizeUrl.searchParams.set("connection", connection.name);
    authorizeUrl.searchParams.set("redirect_uri", resultUrl);
    authorizeUrl.searchParams.set("state", state);

    return ctx.json({
      mode: "redirect" as const,
      authorize_url: authorizeUrl.toString(),
      state,
      result_url: resultUrl,
      client_id: clientId,
      connection: {
        id: connectionId,
        name: connection.name,
        strategy: connection.strategy,
      },
    });
  },
});

export const connectionRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  getRoot,
  getById,
  deleteById,
  patchById,
  postRoot,
  getByIdClients,
  patchByIdClients,
  postByIdTry,
] as const);
