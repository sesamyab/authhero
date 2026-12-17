import { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  Connection,
  DataAdapters,
  DirectoryProvisioning,
  LogTypes,
  SynchronizedGroup,
  decodeCursor,
  directoryMappingEntrySchema,
  directorySyncStatusSchema,
  synchronizeGroupsSchema,
} from "@authhero/adapter-interfaces";
import {
  conflict,
  managementError,
  managementValidationHook,
  notFound,
} from "../../errors/management-api-error";
import {
  SYNC_INTERVAL_MS,
  createSynchronizationId,
} from "../../helpers/directory-sync/engine";
import {
  GOOGLE_DEFAULT_MAPPING,
  isValidMapping,
} from "../../helpers/directory-sync/mapping";
import { DIRECTORY_SYNC_OPERATION_KIND } from "../../helpers/directory-sync/operation";
import { directoryRequirementError } from "../../helpers/directory-sync/requirements";
import {
  DEFAULT_MAX_WRITES,
  runOneSync,
} from "../../helpers/directory-sync/run-directory-sync";
import { newSyncState } from "../../helpers/directory-sync/state";
import { logMessage } from "../../helpers/logging";
import { getBaseData } from "../../helpers/request-data";
import { waitUntil } from "../../helpers/wait-until";
import { AuthHeroConfig, Bindings, Variables } from "../../types";
import { defineRoute } from "../../utils/define-route";
import { requireTenantId, withNext } from "./helpers";

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

/** A sync without any sign of life for this long can be replaced. */
const STALE_SYNC_MS = 60 * 60 * 1000;
/** What a manual sync does itself before it leaves the rest to the cron. */
const MANUAL_SYNC_BUDGET = { ms: 10_000, writes: DEFAULT_MAX_WRITES };

// ---------------------------------------------------------------------------
// Schemas (Auth0's)
// ---------------------------------------------------------------------------

const mappingSchema = z.array(directoryMappingEntrySchema).min(1).max(100);

const provisioningBodySchema = z
  .strictObject({
    mapping: mappingSchema.optional().openapi({
      description:
        "The mapping between AuthHero and the directory's user attributes. Defaults to the strategy's default mapping.",
    }),
    synchronize_automatically: z.boolean().optional().openapi({
      description:
        "Whether the directory is synchronized again 30 minutes after the previous synchronization",
    }),
    synchronize_groups: synchronizeGroupsSchema.optional().openapi({
      description:
        "Which groups are synchronized: all, the selected ones, or none",
    }),
  })
  // Auth0 accepts a body of `null`, which Terraform sends.
  .nullable();

const provisioningResponseSchema = z.object({
  connection_id: z.string(),
  connection_name: z.string(),
  strategy: z.string(),
  mapping: z.array(directoryMappingEntrySchema),
  synchronize_automatically: z.boolean(),
  synchronize_groups: synchronizeGroupsSchema,
  created_at: z.string(),
  updated_at: z.string(),
  last_synchronization_at: z.string().optional(),
  last_synchronization_status: directorySyncStatusSchema.optional(),
  last_synchronization_error: z.string().optional(),
});

const groupIdSchema = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[A-Za-z0-9]+$/);

const groupSchema = z.strictObject({
  id: groupIdSchema.openapi({ description: "The group's id in the directory" }),
  name: z.string().max(150).optional(),
  email: z.string().max(254).pipe(z.email()).optional(),
  direct_members_count: z.number().int().min(0).max(2147483647).optional(),
});

const checkpointQuery = {
  from: z
    .string()
    .refine((from) => decodeCursor(from) !== null, "Invalid pagination cursor")
    .optional()
    .openapi({ description: "The `next` of the previous page" }),
  take: z.coerce.number().int().min(1).max(100).default(50),
};

const headers = z.object({ "tenant-id": z.string().optional() });
const params = z.object({ id: z.string() });

const json = <T extends z.ZodTypeAny>(schema: T) => ({
  content: { "application/json": { schema } },
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function requireProvisionings(data: DataAdapters) {
  if (!data.directoryProvisionings) {
    throw new HTTPException(501, {
      message: "Directory provisioning is not supported by this deployment",
    });
  }
  return data.directoryProvisionings;
}

const badRequest = (message: string) => managementError(400, message);

async function requireConnection(
  ctx: Ctx,
  tenantId: string,
  id: string,
): Promise<Connection> {
  const connection = await ctx.env.data.connections.get(tenantId, id);
  if (!connection) throw notFound.connection();
  return connection;
}

async function requireProvisioning(ctx: Ctx, tenantId: string, id: string) {
  const connection = await requireConnection(ctx, tenantId, id);
  const provisioning = await requireProvisionings(ctx.env.data).get(
    tenantId,
    id,
  );
  if (!provisioning) {
    throw managementError(
      404,
      "Directory provisioning configuration not found",
    );
  }
  return { connection, provisioning };
}

/**
 * After a write to the selected groups: the configuration can be deleted,
 * with its selection, between the check and the write. The groups written
 * then are removed again, so a later configuration doesn't inherit them.
 */
async function assertStillProvisioned(
  ctx: Ctx,
  tenantId: string,
  id: string,
  groups: { id: string }[],
): Promise<void> {
  const provisionings = requireProvisionings(ctx.env.data);
  if (await provisionings.get(tenantId, id)) return;
  if (groups.length > 0) {
    await provisionings.removeGroups(
      tenantId,
      id,
      groups.map((group) => group.id),
    );
  }
  throw managementError(404, "Directory provisioning configuration not found");
}

function toResponse(
  provisioning: DirectoryProvisioning,
  connection: Connection,
): z.infer<typeof provisioningResponseSchema> {
  return {
    connection_id: provisioning.connection_id,
    connection_name: connection.name,
    strategy: provisioning.strategy,
    mapping: provisioning.mapping,
    synchronize_automatically: provisioning.synchronize_automatically,
    synchronize_groups: provisioning.synchronize_groups,
    created_at: provisioning.created_at,
    updated_at: provisioning.updated_at,
    last_synchronization_at: provisioning.last_synchronization_at,
    last_synchronization_status: provisioning.last_synchronization_status,
    last_synchronization_error: provisioning.last_synchronization_error,
  };
}

/**
 * Sign-in and sync would keep overwriting each other's values. Auth0's body
 * has no place for a warning, so it is a header.
 */
function warnAboutRootAttributes(ctx: Ctx, connection: Connection): void {
  if (connection.options.set_user_root_attributes === "never_on_login") return;
  ctx.header(
    "warning",
    '299 authhero "Set options.set_user_root_attributes to never_on_login on the connection. Otherwise each sign-in overwrites the profile that directory provisioning has set."',
  );
}

/** When the next automatic sync is due if it is turned on now. */
function nextSynchronization(previous?: string): string {
  const now = Date.now();
  const next = previous ? Date.parse(previous) + SYNC_INTERVAL_MS : now;
  return new Date(Math.max(next, now)).toISOString();
}

function log(
  ctx: Ctx,
  tenantId: string,
  connection: Connection,
  description: string,
) {
  return logMessage(ctx, tenantId, {
    type: LogTypes.SUCCESS_API_OPERATION,
    description,
    targetType: "directory_provisioning",
    targetId: connection.id,
  });
}

/** `name:engineering*`, `email:eng*`, or both. */
function parseGroupQuery(q: string | undefined) {
  const prefixes: { name_prefix?: string; email_prefix?: string } = {};
  for (const term of q?.match(/\S+:(?:"[^"]*"\*?|\S+)|\S+/g) ?? []) {
    const match = /^(name|email):("?)([^"*]+)\2\*$/.exec(term);
    const value = match?.[3];
    if (!match || value === undefined) {
      throw badRequest(
        "Invalid q. Only prefix searches on name and email are supported, for example name:engineering*",
      );
    }
    if (match[1] === "name") prefixes.name_prefix = value;
    else prefixes.email_prefix = value;
  }
  return prefixes;
}

/** Once per id; the last one wins. */
function uniqueGroups(groups: SynchronizedGroup[]): SynchronizedGroup[] {
  return [...new Map(groups.map((group) => [group.id, group])).values()];
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const CONFIGURATION_PATH = "/{id}/directory-provisioning";
const tags = ["directory-provisioning"];

const getConfiguration = defineRoute({
  route: createRoute({
    tags,
    method: "get",
    path: CONFIGURATION_PATH,
    request: { headers, params },
    security: [{ Bearer: ["read:directory_provisionings"] }],
    responses: {
      200: {
        ...json(provisioningResponseSchema),
        description: "The connection's directory provisioning configuration",
      },
    },
  }),
  handler: async (ctx) => {
    const { provisioning, connection } = await requireProvisioning(
      ctx,
      requireTenantId(ctx),
      ctx.req.valid("param").id,
    );
    return ctx.json(toResponse(provisioning, connection), 200);
  },
});

const createConfiguration = defineRoute({
  route: createRoute({
    tags,
    method: "post",
    path: CONFIGURATION_PATH,
    request: { headers, params, body: json(provisioningBodySchema) },
    security: [{ Bearer: ["create:directory_provisionings"] }],
    responses: {
      201: {
        ...json(provisioningResponseSchema),
        description: "The created configuration",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const body = ctx.req.valid("json") ?? {};
    const provisionings = requireProvisionings(ctx.env.data);
    const connection = await requireConnection(ctx, tenantId, id);

    const synchronize_automatically = body.synchronize_automatically ?? false;
    const synchronize_groups = body.synchronize_groups ?? "off";
    const problem = directoryRequirementError(connection, {
      synchronize_groups,
      sync: synchronize_automatically,
    });
    if (problem) throw badRequest(problem);
    const mapping = body.mapping ?? [...GOOGLE_DEFAULT_MAPPING];
    if (!isValidMapping(mapping)) throw badRequest("Invalid mapping provided");
    // Both keep one external id per user of the connection.
    if (await ctx.env.data.scimConfigurations?.get(tenantId, id)) {
      throw conflict.other(
        "SCIM is configured on the connection. Remove it before enabling directory provisioning.",
      );
    }

    const provisioning = await provisionings.create(tenantId, {
      connection_id: id,
      strategy: connection.strategy,
      mapping,
      synchronize_automatically,
      synchronize_groups,
      ...(synchronize_automatically
        ? { next_synchronization_at: nextSynchronization() }
        : {}),
    });
    if (!provisioning) {
      throw conflict.other(
        "Directory provisioning is already enabled on the specified connection",
      );
    }
    // The connection can be deleted, with its cleanup, between the check and
    // the write. Then nothing would remove the configuration again.
    if (!(await ctx.env.data.connections.get(tenantId, id))) {
      await provisionings.remove(tenantId, id);
      throw notFound.connection();
    }

    await log(ctx, tenantId, connection, "Directory provisioning created");
    warnAboutRootAttributes(ctx, connection);
    return ctx.json(toResponse(provisioning, connection), 201);
  },
});

const updateConfiguration = defineRoute({
  route: createRoute({
    tags,
    method: "patch",
    path: CONFIGURATION_PATH,
    request: { headers, params, body: json(provisioningBodySchema) },
    security: [{ Bearer: ["update:directory_provisionings"] }],
    responses: {
      200: {
        ...json(provisioningResponseSchema),
        description: "The updated configuration",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const body = ctx.req.valid("json") ?? {};
    const { connection, provisioning } = await requireProvisioning(
      ctx,
      tenantId,
      id,
    );

    // Only what is being turned on, so that anything can be turned off.
    const problem = directoryRequirementError(connection, {
      synchronize_groups: body.synchronize_groups ?? "off",
      sync: body.synchronize_automatically ?? false,
    });
    if (problem) throw badRequest(problem);
    if (body.mapping && !isValidMapping(body.mapping)) {
      throw badRequest("Invalid mapping provided");
    }

    const turnsOn =
      body.synchronize_automatically && !provisioning.synchronize_automatically;
    await requireProvisionings(ctx.env.data).update(tenantId, id, {
      ...body,
      ...(turnsOn
        ? {
            next_synchronization_at: nextSynchronization(
              provisioning.last_synchronization_at,
            ),
          }
        : {}),
    });

    await log(ctx, tenantId, connection, "Directory provisioning updated");
    warnAboutRootAttributes(ctx, connection);
    const updated = await requireProvisioning(ctx, tenantId, id);
    return ctx.json(toResponse(updated.provisioning, connection), 200);
  },
});

const deleteConfiguration = defineRoute({
  route: createRoute({
    tags,
    method: "delete",
    path: CONFIGURATION_PATH,
    request: { headers, params },
    security: [{ Bearer: ["delete:directory_provisionings"] }],
    responses: { 204: { description: "The configuration was deleted" } },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const { connection } = await requireProvisioning(ctx, tenantId, id);
    await requireProvisionings(ctx.env.data).remove(tenantId, id);
    await log(ctx, tenantId, connection, "Directory provisioning deleted");
    return ctx.body(null, 204);
  },
});

const getDefaultMapping = defineRoute({
  route: createRoute({
    tags,
    method: "get",
    path: `${CONFIGURATION_PATH}/default-mapping`,
    request: { headers, params },
    security: [{ Bearer: ["read:directory_provisionings"] }],
    responses: {
      200: {
        ...json(z.object({ mapping: z.array(directoryMappingEntrySchema) })),
        description: "The default mapping of the connection's strategy",
      },
    },
  }),
  handler: async (ctx) => {
    const connection = await requireConnection(
      ctx,
      requireTenantId(ctx),
      ctx.req.valid("param").id,
    );
    const problem = directoryRequirementError(
      // Needs no API to be enabled yet.
      { ...connection, options: { api_enable_users: true } },
      { synchronize_groups: "off", sync: false },
    );
    if (problem) throw badRequest(problem);
    return ctx.json({ mapping: [...GOOGLE_DEFAULT_MAPPING] }, 200);
  },
});

// ---------------------------------------------------------------------------
// Selected groups
// ---------------------------------------------------------------------------

const GROUPS_PATH = `${CONFIGURATION_PATH}/synchronized-groups` as const;

const listGroups = defineRoute({
  route: createRoute({
    tags,
    method: "get",
    path: GROUPS_PATH,
    request: {
      headers,
      params,
      query: z.object({
        ...checkpointQuery,
        q: z.string().max(515).optional().openapi({
          description:
            "Prefix search on `name` and `email`, for example `name:engineering*`",
        }),
      }),
    },
    security: [{ Bearer: ["read:directory_provisionings"] }],
    responses: {
      200: {
        ...json(withNext({ groups: z.array(groupSchema) })),
        description: "The groups that are selected for synchronization",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const { q, from, take } = ctx.req.valid("query");
    await requireProvisioning(ctx, tenantId, id);
    const { groups, next } = await requireProvisionings(
      ctx.env.data,
    ).listGroups(tenantId, id, { from, take, ...parseGroupQuery(q) });
    return ctx.json({ groups, ...(next ? { next } : {}) }, 200);
  },
});

const groupsBodySchema = z.strictObject({ groups: z.array(groupSchema) });

const replaceGroups = defineRoute({
  route: createRoute({
    tags,
    method: "put",
    path: GROUPS_PATH,
    request: { headers, params, body: json(groupsBodySchema) },
    security: [{ Bearer: ["update:directory_provisionings"] }],
    responses: { 204: { description: "The selection was replaced" } },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const { connection } = await requireProvisioning(ctx, tenantId, id);
    const groups = uniqueGroups(ctx.req.valid("json").groups);
    await requireProvisionings(ctx.env.data).replaceGroups(
      tenantId,
      id,
      groups,
    );
    await assertStillProvisioned(ctx, tenantId, id, groups);
    await log(ctx, tenantId, connection, "Synchronized groups replaced");
    return ctx.body(null, 204);
  },
});

const addGroups = defineRoute({
  route: createRoute({
    tags,
    method: "post",
    path: GROUPS_PATH,
    request: { headers, params, body: json(groupsBodySchema) },
    security: [{ Bearer: ["update:directory_provisionings"] }],
    responses: { 204: { description: "The groups were added" } },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const { connection } = await requireProvisioning(ctx, tenantId, id);
    const groups = uniqueGroups(ctx.req.valid("json").groups);
    await requireProvisionings(ctx.env.data).addGroups(tenantId, id, groups);
    await assertStillProvisioned(ctx, tenantId, id, groups);
    await log(ctx, tenantId, connection, "Synchronized groups added");
    return ctx.body(null, 204);
  },
});

const removeGroups = defineRoute({
  route: createRoute({
    tags,
    method: "delete",
    path: GROUPS_PATH,
    request: {
      headers,
      params,
      body: json(
        z.strictObject({
          groups: z.array(z.strictObject({ id: groupIdSchema })).min(1),
        }),
      ),
    },
    security: [{ Bearer: ["update:directory_provisionings"] }],
    responses: { 204: { description: "The groups were removed" } },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const { connection } = await requireProvisioning(ctx, tenantId, id);
    await requireProvisionings(ctx.env.data).removeGroups(
      tenantId,
      id,
      ctx.req.valid("json").groups.map((group) => group.id),
    );
    await log(ctx, tenantId, connection, "Synchronized groups removed");
    return ctx.body(null, 204);
  },
});

// ---------------------------------------------------------------------------
// Manual synchronization
// ---------------------------------------------------------------------------

const synchronize = (config: AuthHeroConfig) =>
  defineRoute({
    route: createRoute({
      tags,
      method: "post",
      path: `${CONFIGURATION_PATH}/synchronizations`,
      request: { headers, params },
      security: [{ Bearer: ["create:directory_provisionings"] }],
      responses: {
        201: {
          ...json(
            z.object({
              connection_id: z.string(),
              synchronization_id: z.string(),
              status: z.string(),
            }),
          ),
          description: "The synchronization was requested",
        },
      },
    }),
    handler: async (ctx) => {
      const tenantId = requireTenantId(ctx);
      const { id } = ctx.req.valid("param");
      const { connection, provisioning } = await requireProvisioning(
        ctx,
        tenantId,
        id,
      );
      const problem = directoryRequirementError(connection, {
        synchronize_groups: provisioning.synchronize_groups,
        sync: true,
      });
      if (problem) throw badRequest(problem);

      const now = Date.now();
      const { last_synchronization_at } = provisioning;
      if (
        last_synchronization_at &&
        now - Date.parse(last_synchronization_at) < SYNC_INTERVAL_MS
      ) {
        throw badRequest(
          "Connection has been synchronized in the last 30 minutes. Please wait before synchronizing it again.",
        );
      }

      const synchronization_id = createSynchronizationId();
      const created_at = new Date(now).toISOString();
      const accepted = await requireProvisionings(ctx.env.data).requestSync(
        tenantId,
        id,
        {
          synchronization_id,
          state: newSyncState({ scheduled: false, created_at }),
          now: created_at,
          stale_before: new Date(now - STALE_SYNC_MS).toISOString(),
        },
      );
      if (!accepted) {
        throw conflict.other(
          "A synchronization has already been requested or is in progress for the connection",
        );
      }
      await log(ctx, tenantId, connection, "Synchronization requested");

      waitUntil(
        ctx,
        continueSync(ctx, config, tenantId, id, synchronization_id),
      );
      return ctx.json(
        { connection_id: id, synchronization_id, status: "pending" },
        201,
      );
    },
  });

/**
 * Run the requested sync. An executor that lists the `directory-sync`
 * operation (a durable engine, such as Cloudflare Workflows) runs it to the
 * end. Without one, or when enqueueing fails, this request does one slice,
 * which is enough for a small directory, and the scheduled job
 * (`runDirectorySync`) does the rest.
 */
async function continueSync(
  ctx: Ctx,
  config: AuthHeroConfig,
  tenant_id: string,
  connection_id: string,
  synchronization_id: string,
): Promise<void> {
  const executor = ctx.env.tenantOperationExecutor;
  if (executor?.kinds?.includes(DIRECTORY_SYNC_OPERATION_KIND)) {
    try {
      await executor.enqueue({
        kind: DIRECTORY_SYNC_OPERATION_KIND,
        tenant_id,
        initiated_by: ctx.var.user?.sub,
        input: { connection_id, synchronization_id },
      });
      return;
    } catch (err) {
      console.error(
        `Enqueueing the directory sync of ${connection_id} (${tenant_id}) failed; running one slice instead:`,
        err,
      );
    }
  }
  await startSync(ctx, config, tenant_id, connection_id);
}

async function startSync(
  ctx: Ctx,
  config: AuthHeroConfig,
  tenant_id: string,
  connection_id: string,
): Promise<void> {
  let executionCtx: Ctx["executionCtx"] | undefined;
  try {
    executionCtx = ctx.executionCtx;
  } catch {
    // Not on Workers.
  }
  await runOneSync({
    config: { ...config, dataAdapter: getBaseData(ctx, config.dataAdapter) },
    env: ctx.env,
    executionCtx,
    tenant_id,
    connection_id,
    budget: {
      deadline: Date.now() + MANUAL_SYNC_BUDGET.ms,
      writes: MANUAL_SYNC_BUDGET.writes,
    },
  });
}

/** Under `/connections`. */
export function createDirectoryProvisioningRoutes(config: AuthHeroConfig) {
  return new OpenAPIHono<{ Bindings: Bindings; Variables: Variables }>({
    defaultHook: managementValidationHook,
  }).openapiRoutes([
    getConfiguration,
    createConfiguration,
    updateConfiguration,
    deleteConfiguration,
    getDefaultMapping,
    listGroups,
    replaceGroups,
    addGroups,
    removeGroups,
    synchronize(config),
  ] as const);
}

// ---------------------------------------------------------------------------
// All of the tenant's configurations
// ---------------------------------------------------------------------------

const listConfigurations = defineRoute({
  route: createRoute({
    tags,
    method: "get",
    path: "/",
    request: { headers, query: z.object(checkpointQuery) },
    security: [{ Bearer: ["read:directory_provisionings"] }],
    responses: {
      200: {
        ...json(
          withNext({
            directory_provisionings: z.array(provisioningResponseSchema),
          }),
        ),
        description: "The directory provisioning configurations of the tenant",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const page = await requireProvisionings(ctx.env.data).list(
      tenantId,
      ctx.req.valid("query"),
    );
    const directory_provisionings = await Promise.all(
      page.directory_provisionings.map(async (provisioning) => {
        const connection = await ctx.env.data.connections.get(
          tenantId,
          provisioning.connection_id,
        );
        return connection ? [toResponse(provisioning, connection)] : [];
      }),
    );
    return ctx.json(
      {
        directory_provisionings: directory_provisionings.flat(),
        ...(page.next ? { next: page.next } : {}),
      },
      200,
    );
  },
});

/** At `/connections-directory-provisionings`. */
export const connectionsDirectoryProvisioningsRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  listConfigurations,
] as const);
