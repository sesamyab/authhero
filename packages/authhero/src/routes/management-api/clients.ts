import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  authErrors,
  managementError,
  managementValidationHook,
  notFound,
} from "../../errors/management-api-error";
import {
  clientSchema,
  clientInsertSchema,
  connectionSchema,
  LogTypes,
  SESSION_TRANSFER_DEFAULTS,
  SessionTransfer,
} from "@authhero/adapter-interfaces";
import { Bindings, Variables } from "../../types";
import { HTTPException } from "hono/http-exception";
import { logMessage } from "../../helpers/logging";
import { nanoid } from "nanoid";
import { querySchema } from "../../types/auth0/Query";
import { parseSort } from "../../utils/sort";
import { isCimdClientId } from "../../helpers/cimd";
import { isTryConnectionClientId } from "../../constants";

import { defineRoute } from "../../utils/define-route";
import { requireTenantId, withTotals } from "./helpers";
import { stripConnectionSecrets } from "../../helpers/connection-secrets";
import { orderFallbackDatabaseConnections } from "../../helpers/database-connection-scope";
import {
  canReadClientKeys,
  filtersOnClientKeyField,
  missingClientKeyWriteScopes,
  sortsOnClientKeyField,
  withoutBlankClientSecret,
  withoutClientKeys,
} from "../../helpers/client-key-fields";

// Auth0 serves a client to `read:clients` and to `read:client_keys`; its
// write-only fields (see CLIENT_KEY_FIELDS) only to the latter.
const READ_CLIENT_SCOPES = ["read:clients", "read:client_keys"];

// Platform-managed clients with no business meaning to admins (e.g. the
// per-tenant "AuthHero Try Connection" stub created by ensureTryConnectionClient).
// Hide from the listing and block destructive writes — the row is recreated
// on demand and admins can't usefully manage it.
function isSystemClient(
  client: {
    client_id?: string;
    client_metadata?: Record<string, string> | null;
  } | null,
): boolean {
  if (!client?.client_id) return false;
  if (client.client_metadata?.system_purpose === "try_connection") return true;
  return isTryConnectionClientId(client.client_id);
}

// CIMD clients are managed via their metadata document URL, not the management
// API. Any locally-stored fields the document controls (name, callbacks,
// grant_types, token_endpoint_auth_method, jwks_uri) get overwritten on the
// next /authorize, so accepting writes here would be misleading. Detect via
// the `client_metadata.cimd === "true"` marker set by ensureCimdStubClient.
function isCimdClient(
  client: {
    client_id?: string;
    client_metadata?: Record<string, string> | null;
  } | null,
): boolean {
  if (client?.client_metadata?.cimd !== "true") return false;
  if (!client.client_id) return false;
  return isCimdClientId(client.client_id);
}

// `session_transfer` is written as a whole object, so a write that names only
// some of its fields is completed from what is stored and then from Auth0's
// defaults. A client that never configured it keeps its empty object, also
// when a write sends that empty object back, as the admin UI does on every
// save of a client.
function mergeSessionTransfer(
  update: SessionTransfer | undefined,
  stored?: SessionTransfer,
): SessionTransfer | undefined {
  if (!update || Object.keys(update).length === 0) return undefined;
  return { ...SESSION_TRANSFER_DEFAULTS, ...stored, ...update };
}

// The fields of a validated body that the caller actually sent, so the
// schema's defaults never overwrite stored values on a partial update.
function pickProvided<T extends object>(parsed: T, raw: unknown): Partial<T> {
  const provided: Partial<T> = {};
  if (typeof raw !== "object" || raw === null) return provided;
  for (const key in parsed) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      provided[key] = parsed[key];
    }
  }
  return provided;
}

// External callers must not be able to forge the CIMD marker via
// client_metadata.cimd. Only ensureCimdStubClient (internal) should set it.
function stripCimdMetadata<
  T extends { client_metadata?: Record<string, string> | null },
>(body: T): T {
  if (!body.client_metadata) return body;
  const { cimd: _cimd, ...rest } = body.client_metadata;
  return { ...body, client_metadata: rest };
}

// Auth0-parity defaults: when a client is created with an `app_type` but no
// explicit `token_endpoint_auth_method` / `grant_types`, derive them from the
// type. Native and SPA are public (PKCE-only, no secret); Regular Web is
// confidential with code+refresh; Machine-to-Machine (non_interactive) is
// confidential with client_credentials only. Explicit values from the caller
// always win — defaults only fill gaps.
const APP_TYPE_DEFAULTS: Record<
  string,
  {
    token_endpoint_auth_method:
      | "none"
      | "client_secret_post"
      | "client_secret_basic"
      | "client_secret_jwt"
      | "private_key_jwt";
    grant_types: string[];
  }
> = {
  native: {
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
  },
  spa: {
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
  },
  regular_web: {
    token_endpoint_auth_method: "client_secret_post",
    grant_types: ["authorization_code", "refresh_token"],
  },
  non_interactive: {
    token_endpoint_auth_method: "client_secret_post",
    grant_types: ["client_credentials"],
  },
};

// Zod fills `app_type`, `token_endpoint_auth_method`, and `grant_types` with
// schema defaults before we see the body, so we can't tell from the validated
// value whether the caller meant it. Inspect the raw JSON keys to detect
// explicit intent, and only derive from app_type when the caller chose one.
function applyAppTypeDefaults<
  T extends {
    app_type?: string;
    token_endpoint_auth_method?: string;
    grant_types?: string[];
  },
>(body: T, raw: Record<string, unknown>): T {
  const rawAppType = raw.app_type;
  // Treat an absent app_type as the implicit "regular_web" default so callers
  // who omit it get the same token_endpoint_auth_method / grant_types as
  // callers who pass it explicitly — otherwise Zod's per-field defaults
  // (client_secret_basic, []) win and the two paths diverge.
  const appTypeKey =
    typeof rawAppType === "string" ? rawAppType : "regular_web";
  const defaults = APP_TYPE_DEFAULTS[appTypeKey];
  if (!defaults) return body;
  return {
    ...body,
    token_endpoint_auth_method:
      "token_endpoint_auth_method" in raw
        ? body.token_endpoint_auth_method
        : defaults.token_endpoint_auth_method,
    grant_types: "grant_types" in raw ? body.grant_types : defaults.grant_types,
  };
}
const clientWithTotalsSchema = withTotals({
  clients: z.array(clientSchema),
});

// Checkpoint (keyset) pagination response: items plus an opaque cursor.
const clientsWithNextSchema = z.object({
  clients: z.array(clientSchema),
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});

// Schema for client connections response
const clientConnectionsResponseSchema = z.object({
  enabled_connections: z.array(
    z.object({
      connection_id: z.string(),
      connection: connectionSchema.optional(),
    }),
  ),
});

// Schema for updating client connections - ordered array of connection IDs
const updateClientConnectionsSchema = z.array(z.string());
const getRoot = defineRoute({
  route: createRoute({
    tags: ["clients"],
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
        Bearer: READ_CLIENT_SCOPES,
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              clientWithTotalsSchema,
              z.array(clientSchema),
              clientsWithNextSchema,
            ]),
          },
        },
        description: "List of clients",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { page, per_page, include_totals, sort, q, from, take } =
      ctx.req.valid("query");

    // Filtering or sorting on a write-only field would reveal its value
    // without returning it, so it needs the same scope as reading it.
    const readKeys = canReadClientKeys(ctx.var.user);
    if (
      !readKeys &&
      (filtersOnClientKeyField(q) || sortsOnClientKeyField(sort))
    ) {
      throw managementError(
        400,
        "Query validation error: 'Filtering or sorting on client_secret, encryption_key, signing_keys or client_authentication_methods requires the read:client_keys scope'.",
        "invalid_query_string",
      );
    }

    const result = await ctx.env.data.clients.list(tenant_id, {
      page,
      per_page,
      include_totals,
      sort: parseSort(sort),
      q,
      from,
      take,
    });

    // Strip platform-managed clients (e.g. the try-connection stub) from the
    // admin-facing listing. Totals are intentionally left as the adapter
    // reported them — we don't know how many system rows exist across all
    // pages without a separate query, and the inflation is at most ~1 per
    // tenant. `length` reflects the filtered page so the client can render
    // the slice it received.
    const clients = result.clients
      .filter((c) => !isSystemClient(c))
      .map((c) => (readKeys ? c : withoutClientKeys(c)));

    // Keyset (checkpoint) pagination: return Auth0's { items, next } shape so
    // clients can page past the first page via the opaque cursor. The cursor
    // is taken from the adapter's unfiltered last row, so stripping system
    // clients above can shorten a page but never breaks the walk.
    if (from !== undefined || take !== undefined) {
      return ctx.json({
        clients,
        next: result.totals?.next,
      });
    }

    if (include_totals) {
      return ctx.json({
        clients,
        start: result.totals?.start ?? 0,
        limit: result.totals?.limit ?? per_page,
        length: clients.length,
        total: result.totals?.total,
      });
    }

    return ctx.json(clients);
  },
});

const getById = defineRoute({
  route: createRoute({
    tags: ["clients"],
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
        Bearer: READ_CLIENT_SCOPES,
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: clientSchema,
          },
        },
        description: "A client",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");

    const client = await ctx.env.data.clients.get(tenant_id, id);

    if (!client) {
      throw notFound.client();
    }

    return ctx.json(
      canReadClientKeys(ctx.var.user) ? client : withoutClientKeys(client),
    );
  },
});

const deleteById = defineRoute({
  route: createRoute({
    tags: ["clients"],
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
        Bearer: ["delete:clients"],
      },
    ],
    responses: {
      200: {
        description: "Status",
      },
      204: {
        description: "The client does not exist",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");

    // Auth0 answers 204 for deleting a client that doesn't exist. System
    // clients are hidden from the tenant, so they read as missing too.
    const existing = await ctx.env.data.clients.get(tenant_id, id);
    if (!existing || isSystemClient(existing)) {
      return ctx.body(null, 204);
    }

    const result = await ctx.env.data.clients.remove(tenant_id, id);
    if (!result) {
      return ctx.body(null, 204);
    }

    // Registration access tokens and developer edit links of the client
    // must not outlive it.
    await ctx.env.data.clientRegistrationTokens?.revokeByClient(
      tenant_id,
      id,
      new Date().toISOString(),
    );

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Delete a Client",
      targetType: "client",
      targetId: id,
    });

    return ctx.text("OK");
  },
});

const patchById = defineRoute({
  route: createRoute({
    tags: ["clients"],
    method: "patch",
    path: "/{id}",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object(clientInsertSchema.shape).partial(),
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
        Bearer: ["update:clients"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: clientSchema,
          },
        },
        description: "The updated client",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const body = ctx.req.valid("json");

    // Zod fills the insert schema's defaults into the partial body, which
    // would reset every field the caller left out (and generate a new
    // secret). Only the fields present in the request are written.
    const rawBody: unknown = await ctx.req.json().catch(() => ({}));
    const clientUpdate = withoutBlankClientSecret(
      stripCimdMetadata(pickProvided(body, rawBody)),
    );

    const clientBefore = await ctx.env.data.clients.get(tenant_id, id);
    if (isCimdClient(clientBefore)) {
      throw new HTTPException(400, {
        message: `Client is managed via its Client ID Metadata Document at ${id}. Update the document instead.`,
      });
    }
    if (!clientBefore || isSystemClient(clientBefore)) {
      throw notFound.clientOnUpdate();
    }
    // Changing a key field needs update:client_keys (or, for
    // client_authentication_methods, update:client_credentials) on top of
    // update:clients. Sending back the stored value is not a change.
    const missingKeyScopes = missingClientKeyWriteScopes(
      ctx.var.user,
      clientUpdate,
      clientBefore,
      "update",
    );
    if (missingKeyScopes) {
      throw authErrors.insufficientScope(missingKeyScopes);
    }
    const sessionTransfer = mergeSessionTransfer(
      clientUpdate.session_transfer,
      clientBefore?.session_transfer,
    );
    await ctx.env.data.clients.update(
      tenant_id,
      id,
      sessionTransfer
        ? { ...clientUpdate, session_transfer: sessionTransfer }
        : clientUpdate,
    );
    const client = await ctx.env.data.clients.get(tenant_id, id);

    if (!client) {
      throw notFound.clientOnUpdate();
    }

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update a Client",
      beforeState: clientBefore as Record<string, unknown>,
      afterState: client as Record<string, unknown>,
      targetType: "client",
      targetId: id,
      body,
    });

    return ctx.json(
      canReadClientKeys(ctx.var.user) ? client : withoutClientKeys(client),
    );
  },
});

const postRoot = defineRoute({
  route: createRoute({
    tags: ["clients"],
    method: "post",
    path: "/",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object(clientInsertSchema.shape),
          },
        },
      },
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["create:clients"],
      },
    ],
    responses: {
      201: {
        content: {
          "application/json": {
            schema: z.object(clientSchema.shape),
          },
        },
        description: "A client",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const body = stripCimdMetadata(ctx.req.valid("json"));
    const rawBody = (await ctx.req.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;

    if (body.client_id && isCimdClientId(body.client_id)) {
      throw new HTTPException(400, {
        message:
          "Cannot create a Client ID Metadata Document client via the management API. CIMD clients are registered automatically on first /authorize.",
      });
    }
    if (body.client_id && isTryConnectionClientId(body.client_id)) {
      throw new HTTPException(400, {
        message:
          "Cannot create a client with a reserved 'authhero-try-connection-' prefix.",
      });
    }

    // A caller-chosen key field needs create:client_keys (or, for
    // client_authentication_methods, create:client_credentials). A generated
    // secret needs nothing extra.
    const missingKeyScopes = missingClientKeyWriteScopes(
      ctx.var.user,
      pickProvided(body, rawBody),
      undefined,
      "create",
    );
    if (missingKeyScopes) {
      throw authErrors.insufficientScope(missingKeyScopes);
    }

    const withDefaults = applyAppTypeDefaults(body, rawBody);
    const isPublic = withDefaults.token_endpoint_auth_method === "none";

    const sessionTransfer = mergeSessionTransfer(withDefaults.session_transfer);

    const clientCreate = {
      ...withDefaults,
      // `{}` for a client that configures nothing, which is what the adapters
      // store and what every later read returns.
      session_transfer: sessionTransfer ?? {},
      client_id: withDefaults.client_id || nanoid(),
      // Public clients (SPA, Native) authenticate via PKCE and have no secret.
      // Only generate a secret when the caller will actually use it.
      client_secret: isPublic
        ? undefined
        : withDefaults.client_secret || nanoid(),
    };

    const client = await ctx.env.data.clients.create(tenant_id, clientCreate);

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Create a Client",
      afterState: client as Record<string, unknown>,
      targetType: "client",
      targetId: client.client_id,
    });

    return ctx.json(client, { status: 201 });
  },
});

const getByIdConnections = defineRoute({
  route: createRoute({
    tags: ["clients"],
    method: "get",
    path: "/{id}/connections",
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
        Bearer: ["read:clients"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: clientConnectionsResponseSchema,
          },
        },
        description: "List of connections enabled for this client",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");

    const client = await ctx.env.data.clients.get(tenant_id, id);

    if (!client) {
      throw notFound.client();
    }

    // If no connections are defined, return all available connections
    const hasDefinedConnections =
      client.connections && client.connections.length > 0;

    let enabledConnections: Array<{
      connection_id: string;
      connection?: (typeof connectionSchema)["_output"];
    }>;

    if (hasDefinedConnections) {
      // Fetch full connection details for each enabled connection
      enabledConnections = await Promise.all(
        client.connections!.map(async (connectionId) => {
          const connection = await ctx.env.data.connections.get(
            tenant_id,
            connectionId,
          );
          return {
            connection_id: connectionId,
            connection: connection
              ? stripConnectionSecrets(connection)
              : undefined,
          };
        }),
      );
    } else {
      // No connections defined - return all available connections, database
      // connections oldest first: the order login uses for this client (#1703).
      const { connections: allConnections } =
        await ctx.env.data.connections.list(tenant_id, {});
      enabledConnections = orderFallbackDatabaseConnections(allConnections)
        .filter((connection) => connection.id)
        .map((connection) => ({
          connection_id: connection.id!,
          connection: stripConnectionSecrets(connection),
        }));
    }

    return ctx.json({ enabled_connections: enabledConnections });
  },
});

const patchByIdConnections = defineRoute({
  route: createRoute({
    tags: ["clients"],
    method: "patch",
    path: "/{id}/connections",
    request: {
      body: {
        content: {
          "application/json": {
            schema: updateClientConnectionsSchema,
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
        Bearer: ["update:clients"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: clientConnectionsResponseSchema,
          },
        },
        description: "Updated list of connections for this client",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const connectionIds = ctx.req.valid("json");

    const client = await ctx.env.data.clients.get(tenant_id, id);

    if (!client) {
      throw notFound.client();
    }
    if (isSystemClient(client)) {
      throw notFound.client();
    }

    // Validate all connection IDs exist and filter out invalid ones
    const validConnectionIds: string[] = [];
    for (const connectionId of connectionIds) {
      const connection = await ctx.env.data.connections.get(
        tenant_id,
        connectionId,
      );
      if (connection) {
        validConnectionIds.push(connectionId);
      }
    }

    // Update the client with the new ordered connections array
    // Use clientConnections.updateByClient which also invalidates the
    // clientConnections cache (clients.update alone only invalidates the
    // clients cache, not clientConnections — important on Cloudflare where
    // deleteByPrefix is a no-op).
    await ctx.env.data.clientConnections.updateByClient(
      tenant_id,
      id,
      validConnectionIds,
    );

    // Fetch and return the updated connections
    const enabledConnections = await Promise.all(
      validConnectionIds.map(async (connectionId) => {
        const connection = await ctx.env.data.connections.get(
          tenant_id,
          connectionId,
        );
        return {
          connection_id: connectionId,
          connection: connection
            ? stripConnectionSecrets(connection)
            : undefined,
        };
      }),
    );

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update Client Connections",
      targetType: "client_connection",
      targetId: id,
    });

    return ctx.json({ enabled_connections: enabledConnections });
  },
});

export const clientRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  getRoot,
  getById,
  deleteById,
  patchById,
  postRoot,
  getByIdConnections,
  patchByIdConnections,
] as const);
