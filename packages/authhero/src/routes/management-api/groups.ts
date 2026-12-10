import { HTTPException } from "hono/http-exception";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  DataAdapters,
  DEFAULT_GROUP_MAX_DEPTH,
  decodeCursor,
  GROUP_ID_PATTERN,
  Group,
  GroupRolesAdapter,
  GroupsAdapter,
  LogTypes,
  UserGroup,
  UserGroupsAdapter,
  groupSchema,
  groupUpdateSchema,
  groupInsertSchema,
  groupTreeMessages,
  roleSchema,
} from "@authhero/adapter-interfaces";
import {
  conflict,
  managementError,
  managementValidationHook,
  notFound,
} from "../../errors/management-api-error";
import { isHTTPExceptionLike } from "../../errors/is-http-exception-like";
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
  id: z.string().openapi({
    description: "Id of the member: a user id, or a group id (`grp_…`)",
  }),
  member_type: z.enum(["user", "group"]).openapi({
    description:
      "`group` for a nested group (an AuthHero extension; Auth0 reserves the value).",
  }),
  type: z.enum(["connection", "organization", "tenant"]).openapi({
    description:
      "For a user, the type of this group. For a nested group, the type of that group.",
  }),
  connection_id: z.string().optional(),
  created_at: z.string().openapi({
    description:
      "When the user was added. For a nested group, when that group was created: AuthHero does not record when a group was nested.",
  }),
});

const membersBodySchema = z.object({
  members: z.array(z.string().min(1)).min(1).max(100).openapi({
    description:
      "User ids, and (an AuthHero extension) ids of groups to nest in this group. Ids in Auth0's group format (`grp_…`) are groups. 1–100 per request.",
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

const groupPatchSchema = groupUpdateSchema.extend({
  parent_id: z.string().min(1).nullable().optional().openapi({
    description:
      "AuthHero extension: nest the group (with its child groups) in this tenant group, or move it to the top level with null.",
  }),
});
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

// ---------------------------------------------------------------------------
// Nesting (#1883 phase 2, an AuthHero extension)
// ---------------------------------------------------------------------------

type GroupTree = Required<Pick<GroupsAdapter, "setParent" | "listChildren">>;

/** The nesting methods, or 501 when the data adapter can't nest groups. */
function requireGroupTree(groups: GroupsAdapter): GroupTree {
  const { setParent, listChildren } = groups;
  if (!setParent || !listChildren) {
    throw new HTTPException(501, {
      message: "Nested groups are not supported by this data adapter",
    });
  }
  return {
    setParent: setParent.bind(groups),
    listChildren: listChildren.bind(groups),
  };
}

/** Ids in Auth0's group format are groups; AuthHero user ids never match. */
function isGroupId(id: string): boolean {
  return GROUP_ID_PATTERN.test(id);
}

/** Nesting limit, set with init({ groupsMaxDepth }). */
function maxDepth(env: Bindings): number {
  return env.groupsMaxDepth ?? DEFAULT_GROUP_MAX_DEPTH;
}

/** Only tenant groups contain other groups: SCIM owns connection groups. */
function requireParentGroup(parent: Group | null): Group {
  if (!parent) {
    throw managementError(
      404,
      groupTreeMessages.parentNotFound,
      "inexistent_group",
    );
  }
  if (parent.type !== "tenant") {
    throw managementError(
      400,
      "Only tenant groups can contain other groups",
      "invalid_body",
    );
  }
  return parent;
}

/** The adapters' nesting errors (400, 404, 409) in Auth0's error shape. */
async function withTreeErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isHTTPExceptionLike(error) && error instanceof Error) {
      if (error.status === 404) {
        throw managementError(404, error.message, "inexistent_group");
      }
      if (error.status === 400) {
        throw managementError(400, error.message, "invalid_body");
      }
      if (error.status === 409) {
        throw conflict.other(error.message);
      }
    }
    throw error;
  }
}

/**
 * Cursor of the members list: child groups come first (by id), then users
 * (by user id). `c` is the cursor of the underlying list.
 */
const membersCursorSchema = z.object({
  s: z.enum(["groups", "users"]),
  c: z.string().optional(),
});
type MembersCursor = z.infer<typeof membersCursorSchema>;

function encodeMembersCursor(cursor: MembersCursor): string {
  return btoa(JSON.stringify(cursor))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeMembersCursor(from: string): MembersCursor {
  try {
    const base64 = from.replace(/-/g, "+").replace(/_/g, "/");
    const parsed = membersCursorSchema.safeParse(JSON.parse(atob(base64)));
    if (parsed.success) return parsed.data;
  } catch {
    // fall through
  }
  // Before nesting, `next` was the user list's own checkpoint. One issued
  // then still resumes the users, which come after every child group.
  if (decodeCursor(from)) return { s: "users", c: from };
  throw managementError(
    400,
    "Query validation error: 'from' is not a valid checkpoint",
    "invalid_query_string",
  );
}

function toGroupMember(child: Group) {
  return {
    id: child.id,
    member_type: "group" as const,
    type: child.type,
    ...(child.connection_id ? { connection_id: child.connection_id } : {}),
    created_at: child.created_at,
  };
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
        content: { "application/json": { schema: groupPatchSchema } },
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

    const { parent_id, ...fields } = body;
    const existing = await requireGroup(groups, tenantId, id);
    if (
      existing.type === "connection" &&
      (fields.name !== undefined || fields.external_id !== undefined)
    ) {
      throw new HTTPException(400, {
        message:
          "The name and external_id of a connection group are managed through SCIM by its connection",
      });
    }

    if (parent_id !== undefined) {
      const tree = requireGroupTree(groups);
      if (parent_id !== null) {
        requireParentGroup(await groups.get(tenantId, parent_id));
      }
      // The move and the other fields in one atomic write: a name conflict
      // (409) leaves the group where it was.
      await withTreeErrors(() =>
        tree.setParent(tenantId, id, parent_id, {
          maxDepth: maxDepth(ctx.env),
          updates: fields,
        }),
      );
    } else if (!(await groups.update(tenantId, id, fields))) {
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
    request: {
      params: groupIdParams,
      headers: tenantHeader,
      query: z.object({
        recursive: z.enum(["true", "false"]).optional().openapi({
          description:
            "Also delete every group nested below it. Without it, a group with child groups is not deleted (409).",
        }),
      }),
    },
    security: [{ Bearer: ["delete:groups"] }],
    responses: {
      204: { description: "Group deleted" },
      409: { description: "The group has child groups" },
    },
  }),
  handler: async (ctx) => {
    const { id } = ctx.req.valid("param");
    const { recursive } = ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);
    const { groups } = requireGroupAdapters(ctx.env.data);

    const existing = await groups.get(tenantId, id);
    if (
      !existing ||
      !(await withTreeErrors(() =>
        groups.remove(tenantId, id, { recursive: recursive === "true" }),
      ))
    ) {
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

    const pageSize = take ?? 50;
    let cursor: MembersCursor = from
      ? decodeMembersCursor(from)
      : { s: groups.listChildren ? "groups" : "users" };
    const members: z.infer<typeof groupMemberSchema>[] = [];

    // Child groups first (an AuthHero extension), then users.
    if (cursor.s === "groups") {
      const children = await requireGroupTree(groups).listChildren(
        tenantId,
        id,
        { from: cursor.c, take: pageSize },
      );
      members.push(...children.groups.map(toGroupMember));
      if (children.next) {
        return ctx.json({
          members,
          next: encodeMembersCursor({ s: "groups", c: children.next }),
        });
      }
      cursor = { s: "users" };
    }

    const remaining = pageSize - members.length;
    if (remaining === 0) {
      // The page is full of groups: only point at the users if there are any.
      const probe = await userGroups.listMembers(tenantId, id, { take: 1 });
      return ctx.json({
        members,
        next:
          probe.members.length > 0
            ? encodeMembersCursor({ s: "users" })
            : undefined,
      });
    }
    const result = await userGroups.listMembers(tenantId, id, {
      from: cursor.c,
      take: remaining,
    });
    members.push(...result.members.map((member) => toMember(member, group)));
    return ctx.json({
      members,
      next: result.next
        ? encodeMembersCursor({ s: "users", c: result.next })
        : undefined,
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

    const groupIds = [...new Set(members.filter(isGroupId))];
    const userIds = members.filter((member) => !isGroupId(member));

    const users = await Promise.all(
      userIds.map((userId) => ctx.env.data.users.get(tenantId, userId)),
    );
    if (users.some((user) => !user)) {
      throw notFound.users();
    }

    // Groups added as members are nested in this group (#1883 phase 2). A
    // group that already has another parent is rejected with 409; move it
    // with PATCH /groups/{id} instead. Each group is nested on its own, so a
    // failure leaves the groups before it nested.
    if (groupIds.length > 0) {
      const tree = requireGroupTree(groups);
      const children = await Promise.all(
        groupIds.map((groupId) => groups.get(tenantId, groupId)),
      );
      for (const child of children) {
        if (!child) throw notFound.group();
        if (child.parent_id === id) continue;
        await withTreeErrors(() =>
          tree.setParent(tenantId, child.id, id, {
            requireNoParent: true,
            maxDepth: maxDepth(ctx.env),
          }),
        );
      }
    }

    if (userIds.length > 0) {
      await userGroups.assign(tenantId, id, userIds);
    }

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

    const groupIds = [...new Set(members.filter(isGroupId))];
    const userIds = members.filter((member) => !isGroupId(member));

    // Nested groups move back to the top level. Ids that are not nested in
    // this group are ignored, as users that are not members are.
    if (groupIds.length > 0) {
      const tree = requireGroupTree(groups);
      for (const groupId of groupIds) {
        const child = await groups.get(tenantId, groupId);
        if (child?.parent_id !== id) continue;
        await withTreeErrors(() =>
          tree.setParent(tenantId, groupId, null, { ifParentId: id }),
        );
      }
    }

    if (userIds.length > 0) {
      await userGroups.remove(tenantId, id, userIds);
    }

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
