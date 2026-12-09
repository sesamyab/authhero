import { HTTPException } from "hono/http-exception";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  DataAdapters,
  Group,
  GroupRolesAdapter,
  GroupsAdapter,
  LogTypes,
  UserGroup,
  UserGroupsAdapter,
  groupSchema,
  groupUpdateSchema,
  groupInsertSchema,
  roleSchema,
} from "@authhero/adapter-interfaces";
import {
  managementValidationHook,
  notFound,
} from "../../errors/management-api-error";
import { Bindings, Variables } from "../../types";
import { querySchema } from "../../types/auth0/Query";
import { logMessage } from "../../helpers/logging";
import { defineRoute } from "../../utils/define-route";
import { requireTenantId, listResponse, withNext, withTotals } from "./helpers";

// ---------------------------------------------------------------------------
// Shared with the group endpoints in users.ts, roles.ts and organizations.ts.
// ---------------------------------------------------------------------------

export interface GroupAdapters {
  groups: GroupsAdapter;
  userGroups: UserGroupsAdapter;
  groupRoles: GroupRolesAdapter;
}

/**
 * The group adapters, or the management API's 501 when the data adapter has
 * no groups (they are optional on `DataAdapters`).
 */
export function requireGroupAdapters(data: DataAdapters): GroupAdapters {
  const { groups, userGroups, groupRoles } = data;
  if (!groups || !userGroups || !groupRoles) {
    throw new HTTPException(501, {
      message: "Groups are not supported by this data adapter",
    });
  }
  return { groups, userGroups, groupRoles };
}

/** Auth0's group shape: the stored group plus `tenant_name`. */
export const groupResponseSchema = groupSchema.extend({
  tenant_name: z.string().openapi({ description: "Name of the tenant" }),
});

export function toGroupResponse<T extends Group>(group: T, tenantId: string) {
  return { ...group, tenant_name: tenantId };
}

// `take` must be all digits (the shared schema reads "2junk" as 2) and is
// 1–100, as in Auth0. An empty value stays undefined.
export const strictTakeSchema = z
  .string()
  .optional()
  .refine((t) => !t || /^\d+$/.test(t), {
    message: "take must be a positive integer",
  })
  .transform((t) => (t ? Number(t) : undefined))
  .pipe(z.number().int().min(1).max(100).optional())
  .openapi({ description: "Number of results per page. Defaults to 50." });

/** Checkpoint-only list query (`from`/`take`), as Auth0's group sub-lists. */
export const checkpointOnlyQuerySchema = z.object({
  from: querySchema.shape.from,
  take: strictTakeSchema,
});

/** Offset or checkpoint list query, as `GET /groups` and `/users/{id}/groups`. */
export const groupListQuerySchema = querySchema
  .pick({ page: true, include_totals: true, from: true })
  .extend({
    per_page: querySchema.shape.per_page.pipe(z.number().int().min(1).max(100)),
    take: strictTakeSchema,
  });

export const roleIdsBodySchema = z.object({
  roles: z.array(z.string().min(1)).min(1).max(10).openapi({
    description: "Role ids. 1–10 per request, as in Auth0.",
  }),
});

/** 404 unless every role exists. */
export async function requireRoles(
  data: DataAdapters,
  tenantId: string,
  roleIds: string[],
) {
  const roles = await Promise.all(
    roleIds.map((roleId) => data.roles.get(tenantId, roleId)),
  );
  if (roles.some((role) => !role)) {
    throw notFound.role();
  }
}

export const groupRolesWithNextSchema = withNext({
  roles: z.array(roleSchema),
});

export const groupsWithNextSchema = withNext({
  groups: z.array(groupResponseSchema),
});

// ---------------------------------------------------------------------------

const groupMemberSchema = z.object({
  id: z.string().openapi({ description: "Id of the member (a user id)" }),
  member_type: z.enum(["user", "group"]),
  type: z.enum(["connection", "organization", "tenant"]),
  connection_id: z.string().optional(),
  created_at: z.string(),
});

const membersBodySchema = z.object({
  members: z.array(z.string().min(1)).min(1).max(100).openapi({
    description: "User ids. 1–100 per request.",
  }),
});

const listQuerySchema = groupListQuerySchema.extend({
  connection_id: z.string().optional().openapi({
    description: "Only groups of this connection.",
  }),
  name: z.string().optional().openapi({ description: "Exact group name." }),
  external_id: z.string().optional().openapi({
    description: "Exact external id.",
  }),
  search: z.string().optional().openapi({
    description: "Case-insensitive match on the name or external id.",
  }),
  fields: z.string().optional().openapi({
    description:
      "Comma-separated list of fields to include or exclude (see include_fields).",
  }),
  include_fields: z
    .string()
    .optional()
    .default("true")
    .transform((value) => value === "true")
    .openapi({
      description:
        "Whether the fields are included (true) or excluded (false). Defaults to true.",
    }),
});

const groupIdParams = z.object({ id: z.string() });
const tenantHeader = z.object({ "tenant-id": z.string().optional() });

function selectFields(
  group: z.infer<typeof groupResponseSchema>,
  fields: string | undefined,
  include: boolean,
): Record<string, unknown> {
  if (!fields) return group;
  const names = new Set(fields.split(",").map((field) => field.trim()));
  return Object.fromEntries(
    Object.entries(group).filter(([key]) => names.has(key) === include),
  );
}

async function requireGroup(
  groups: GroupsAdapter,
  tenantId: string,
  groupId: string,
): Promise<Group> {
  const group = await groups.get(tenantId, groupId);
  if (!group) {
    throw notFound.group();
  }
  return group;
}

/** SCIM owns the members (and name) of connection groups. */
function requireTenantGroup(group: Group) {
  if (group.type !== "tenant") {
    throw new HTTPException(400, {
      message:
        "The members of a connection group are managed through SCIM by its connection",
    });
  }
}

function toMember(membership: UserGroup, group: Group) {
  return {
    id: membership.user_id,
    member_type: "user" as const,
    type: group.type,
    ...(group.connection_id ? { connection_id: group.connection_id } : {}),
    created_at: membership.created_at,
  };
}

const getRoot = defineRoute({
  route: createRoute({
    tags: ["groups"],
    method: "get",
    path: "/",
    request: { query: listQuerySchema, headers: tenantHeader },
    security: [{ Bearer: ["read:groups"] }],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              z.array(groupResponseSchema.partial()),
              withTotals({ groups: z.array(groupResponseSchema.partial()) }),
              withNext({ groups: z.array(groupResponseSchema.partial()) }),
            ]),
          },
        },
        description: "Groups",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { groups } = requireGroupAdapters(ctx.env.data);
    const {
      page,
      per_page,
      include_totals,
      from,
      take,
      connection_id,
      name,
      external_id,
      search,
      fields,
      include_fields,
    } = ctx.req.valid("query");
    const checkpoint = from !== undefined || take !== undefined;

    const result = await groups.list(tenantId, {
      connection_id,
      name,
      external_id,
      search,
      ...(checkpoint
        ? { from, take: take ?? 50 }
        : { page, per_page, include_totals }),
    });
    const items = result.groups.map((group) =>
      selectFields(toGroupResponse(group, tenantId), fields, include_fields),
    );

    if (checkpoint) {
      return ctx.json({ groups: items, next: result.next });
    }
    return ctx.json(
      listResponse(include_totals, { ...result, groups: items }, "groups"),
    );
  },
});

const getById = defineRoute({
  route: createRoute({
    tags: ["groups"],
    method: "get",
    path: "/{id}",
    request: { params: groupIdParams, headers: tenantHeader },
    security: [{ Bearer: ["read:groups"] }],
    responses: {
      200: {
        content: { "application/json": { schema: groupResponseSchema } },
        description: "A group",
      },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const tenantId = requireTenantId(ctx);
    const { groups } = requireGroupAdapters(ctx.env.data);
    const group = await requireGroup(groups, tenantId, id);
    return ctx.json(toGroupResponse(group, tenantId));
  },
});

// AuthHero extension: Auth0 only creates groups through inbound SCIM.
const postRoot = defineRoute({
  route: createRoute({
    tags: ["groups"],
    method: "post",
    path: "/",
    request: {
      headers: tenantHeader,
      body: {
        content: {
          "application/json": {
            schema: groupInsertSchema.pick({
              id: true,
              name: true,
              description: true,
              metadata: true,
              external_id: true,
            }),
          },
        },
      },
    },
    security: [{ Bearer: ["create:groups"] }],
    responses: {
      201: {
        content: { "application/json": { schema: groupResponseSchema } },
        description:
          "Group created (`type: tenant`). AuthHero extension: Auth0 creates groups only through SCIM.",
      },
    },
  }),
  handler: async (ctx) => {
    const body = ctx.req.valid("json");
    const tenantId = requireTenantId(ctx);
    const { groups } = requireGroupAdapters(ctx.env.data);

    const group = await groups.create(tenantId, { ...body, type: "tenant" });

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Create a Group",
      targetType: "group",
      targetId: group.id,
      afterState: { ...group },
    });

    return ctx.json(toGroupResponse(group, tenantId), { status: 201 });
  },
});

// AuthHero extension.
const patchById = defineRoute({
  route: createRoute({
    tags: ["groups"],
    method: "patch",
    path: "/{id}",
    request: {
      params: groupIdParams,
      headers: tenantHeader,
      body: {
        content: { "application/json": { schema: groupUpdateSchema } },
      },
    },
    security: [{ Bearer: ["update:groups"] }],
    responses: {
      200: {
        content: { "application/json": { schema: groupResponseSchema } },
        description: "Updated group",
      },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const body = ctx.req.valid("json");
    const tenantId = requireTenantId(ctx);
    const { groups } = requireGroupAdapters(ctx.env.data);

    const existing = await requireGroup(groups, tenantId, id);
    if (
      existing.type === "connection" &&
      (body.name !== undefined || body.external_id !== undefined)
    ) {
      throw new HTTPException(400, {
        message:
          "The name and external_id of a connection group are managed through SCIM by its connection",
      });
    }

    if (!(await groups.update(tenantId, id, body))) {
      throw notFound.group();
    }
    const group = await requireGroup(groups, tenantId, id);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update a Group",
      targetType: "group",
      targetId: id,
      beforeState: { ...existing },
      afterState: { ...group },
    });

    return ctx.json(toGroupResponse(group, tenantId));
  },
});

const deleteById = defineRoute({
  route: createRoute({
    tags: ["groups"],
    method: "delete",
    path: "/{id}",
    request: { params: groupIdParams, headers: tenantHeader },
    security: [{ Bearer: ["delete:groups"] }],
    responses: {
      204: { description: "Group deleted" },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const tenantId = requireTenantId(ctx);
    const { groups } = requireGroupAdapters(ctx.env.data);

    const existing = await groups.get(tenantId, id);
    if (!existing || !(await groups.remove(tenantId, id))) {
      throw notFound.group();
    }

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Delete a Group",
      targetType: "group",
      targetId: id,
      beforeState: { ...existing },
    });

    return ctx.body(null, 204);
  },
});

const getMembers = defineRoute({
  route: createRoute({
    tags: ["groups"],
    method: "get",
    path: "/{id}/members",
    request: {
      params: groupIdParams,
      headers: tenantHeader,
      query: checkpointOnlyQuerySchema,
    },
    security: [{ Bearer: ["read:group_members"] }],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: withNext({ members: z.array(groupMemberSchema) }),
          },
        },
        description: "Members of the group",
      },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const { from, take } = ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);
    const { groups, userGroups } = requireGroupAdapters(ctx.env.data);
    const group = await requireGroup(groups, tenantId, id);

    const result = await userGroups.listMembers(tenantId, id, {
      from,
      take: take ?? 50,
    });
    return ctx.json({
      members: result.members.map((member) => toMember(member, group)),
      next: result.next,
    });
  },
});

// AuthHero extension: tenant groups only, SCIM manages connection groups.
const postMembers = defineRoute({
  route: createRoute({
    tags: ["groups"],
    method: "post",
    path: "/{id}/members",
    request: {
      params: groupIdParams,
      headers: tenantHeader,
      body: { content: { "application/json": { schema: membersBodySchema } } },
    },
    security: [{ Bearer: ["create:group_members"] }],
    responses: {
      204: { description: "Members added" },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const { members } = ctx.req.valid("json");
    const tenantId = requireTenantId(ctx);
    const { groups, userGroups } = requireGroupAdapters(ctx.env.data);
    const group = await requireGroup(groups, tenantId, id);
    requireTenantGroup(group);

    const users = await Promise.all(
      members.map((userId) => ctx.env.data.users.get(tenantId, userId)),
    );
    if (users.some((user) => !user)) {
      throw notFound.users();
    }

    await userGroups.assign(tenantId, id, members);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Add Members to a Group",
      targetType: "group_member",
      targetId: id,
    });

    return ctx.body(null, 204);
  },
});

// AuthHero extension.
const deleteMembers = defineRoute({
  route: createRoute({
    tags: ["groups"],
    method: "delete",
    path: "/{id}/members",
    request: {
      params: groupIdParams,
      headers: tenantHeader,
      body: { content: { "application/json": { schema: membersBodySchema } } },
    },
    security: [{ Bearer: ["delete:group_members"] }],
    responses: {
      204: { description: "Members removed" },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const { members } = ctx.req.valid("json");
    const tenantId = requireTenantId(ctx);
    const { groups, userGroups } = requireGroupAdapters(ctx.env.data);
    const group = await requireGroup(groups, tenantId, id);
    requireTenantGroup(group);

    await userGroups.remove(tenantId, id, members);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Remove Members from a Group",
      targetType: "group_member",
      targetId: id,
    });

    return ctx.body(null, 204);
  },
});

const getRoles = defineRoute({
  route: createRoute({
    tags: ["groups"],
    method: "get",
    path: "/{id}/roles",
    request: {
      params: groupIdParams,
      headers: tenantHeader,
      query: checkpointOnlyQuerySchema,
    },
    security: [{ Bearer: ["read:group_roles"] }],
    responses: {
      200: {
        content: { "application/json": { schema: groupRolesWithNextSchema } },
        description: "Tenant-level roles of the group",
      },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const { from, take } = ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);
    const { groups, groupRoles } = requireGroupAdapters(ctx.env.data);
    await requireGroup(groups, tenantId, id);

    const result = await groupRoles.listRoles(
      tenantId,
      id,
      { from, take: take ?? 50 },
      "",
    );
    return ctx.json({ roles: result.roles, next: result.next });
  },
});

const postRoles = defineRoute({
  route: createRoute({
    tags: ["groups"],
    method: "post",
    path: "/{id}/roles",
    request: {
      params: groupIdParams,
      headers: tenantHeader,
      body: { content: { "application/json": { schema: roleIdsBodySchema } } },
    },
    security: [{ Bearer: ["create:group_roles"] }],
    responses: {
      204: { description: "Roles assigned to the group" },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const { roles } = ctx.req.valid("json");
    const tenantId = requireTenantId(ctx);
    const { groups, groupRoles } = requireGroupAdapters(ctx.env.data);
    await requireGroup(groups, tenantId, id);
    await requireRoles(ctx.env.data, tenantId, roles);

    await groupRoles.assign(tenantId, id, roles, "");

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Assign Roles to a Group",
      targetType: "group_role",
      targetId: id,
    });

    return ctx.body(null, 204);
  },
});

const deleteRoles = defineRoute({
  route: createRoute({
    tags: ["groups"],
    method: "delete",
    path: "/{id}/roles",
    request: {
      params: groupIdParams,
      headers: tenantHeader,
      body: { content: { "application/json": { schema: roleIdsBodySchema } } },
    },
    security: [{ Bearer: ["delete:group_roles"] }],
    responses: {
      204: { description: "Roles removed from the group" },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const { roles } = ctx.req.valid("json");
    const tenantId = requireTenantId(ctx);
    const { groups, groupRoles } = requireGroupAdapters(ctx.env.data);
    await requireGroup(groups, tenantId, id);

    await groupRoles.remove(tenantId, id, roles, "");

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Remove Roles from a Group",
      targetType: "group_role",
      targetId: id,
    });

    return ctx.body(null, 204);
  },
});

export const groupRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  getRoot,
  postRoot,
  getById,
  patchById,
  deleteById,
  getMembers,
  postMembers,
  deleteMembers,
  getRoles,
  postRoles,
  deleteRoles,
] as const);
