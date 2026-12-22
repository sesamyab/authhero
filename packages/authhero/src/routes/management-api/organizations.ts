import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  authErrors,
  conflict,
  managementValidationHook,
  notFound,
} from "../../errors/management-api-error";
import {
  organizationSchema,
  organizationInsertSchema,
  organizationConnectionSchema,
  organizationConnectionInsertSchema,
  roleListSchema,
  roleSchema,
  inviteSchema,
  inviteInsertSchema,
  LogTypes,
  escapeLuceneValue,
  DataAdapters,
  Organization,
  Group,
  decodeCursor,
  encodeCursor,
} from "@authhero/adapter-interfaces";
import { isUniqueConstraintError } from "../../errors/is-unique-constraint-error";
import { Bindings, Variables } from "../../types";
import { HTTPException } from "hono/http-exception";
import {
  generateOrganizationId,
  generateInviteId,
} from "../../utils/entity-id";
import { querySchema } from "../../types/auth0/Query";
import { parseSort } from "../../utils/sort";
import { logMessage } from "../../helpers/logging";
import {
  buildTenantUrl,
  getTenantBaseUrl,
} from "../../helpers/tenant-base-url";
import { getDefaultUserPicture } from "../../helpers/avatar";
import { sendInvitation } from "../../emails";

import { defineRoute } from "../../utils/define-route";
import { scopeForms } from "../../middlewares/authentication";
import { ACCESS_ALL_ORGANIZATIONS_PERMISSION } from "../../helpers/scopes-permissions";
import { JSONHTTPException } from "../../errors/json-http-exception";
import {
  requireTenantId,
  withTotals,
  listResponse,
  findInPagedList,
  providedFields,
} from "./helpers";
import {
  checkpointOnlyQuerySchema,
  groupResponseSchema,
  groupRolesWithNextSchema,
  groupsWithNextSchema,
  requireGroupAdapters,
  requireRoles,
  roleIdsBodySchema,
  toGroupResponse,
} from "./groups";
import { LOGIN_PATH_SEGMENT } from "../../login-path";

// Exact, case-sensitive name lookup across every page (names are unique per
// tenant). The `name:` filter narrows the scan; the comparison is redone here
// because adapters differ in how exact that filter is.
async function findOrganizationByName(
  data: DataAdapters,
  tenantId: string,
  name: string,
): Promise<Organization | undefined> {
  return findInPagedList(
    async (page, per_page) =>
      (
        await data.organizations.list(tenantId, {
          q: `name:${escapeLuceneValue(name)}`,
          page,
          per_page,
        })
      ).organizations,
    (org) => org.name === name,
  );
}
// Query schema for invitations list endpoint
const invitationsQuerySchema = z.object({
  page: z
    .string()
    .optional()
    .default("0")
    .transform((p) => parseInt(p, 10))
    .openapi({
      description: "Page index of the results to return. First page is 0.",
    }),
  per_page: z
    .string()
    .optional()
    .default("50")
    .transform((p) => parseInt(p, 10))
    .openapi({
      description: "Number of results per page. Defaults to 50.",
    }),
  include_totals: z
    .string()
    .optional()
    .default("false")
    .transform((it) => it === "true")
    .openapi({
      description:
        "When true, return results inside an object that also contains the start and limit. When false (default), a direct array of results is returned.",
    }),
  fields: z.string().optional().openapi({
    description:
      "Comma-separated list of fields to include or exclude (based on value provided for include_fields) in the result. Leave empty to retrieve all fields.",
  }),
  include_fields: z
    .string()
    .optional()
    .default("true")
    .transform((it) => it === "true")
    .openapi({
      description:
        "Whether specified fields are to be included (true) or excluded (false). Defaults to true.",
    }),
  from: z.string().optional().openapi({
    description: "Optional opaque cursor from which to start selection.",
  }),
  take: z
    .string()
    .optional()
    .transform((t) => (t ? parseInt(t, 10) : undefined))
    .openapi({
      description:
        "Number of results per page in checkpoint mode. Defaults to 50.",
    }),
  sort: z.string().optional().default("created_at:-1").openapi({
    description:
      "Field to sort by. Use field:order where order is 1 for ascending and -1 for descending. Defaults to created_at:-1.",
  }),
});

// Response schema for invitations list (with totals)
const invitationsListWithTotalsSchema = z.object({
  invitations: z.array(inviteSchema),
  start: z.number(),
  limit: z.number(),
  length: z.number(),
});

// Checkpoint (keyset) pagination response for invitations.
const invitationsListWithNextSchema = z.object({
  invitations: z.array(inviteSchema),
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});

// Checkpoint (keyset) pagination response for organization member roles.
const memberRolesWithNextSchema = z.object({
  roles: roleListSchema,
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});

// Request schema for creating invitations (organization_id and invitation_url come from API layer)
const inviteCreateRequestSchema = inviteInsertSchema.omit({
  organization_id: true,
  invitation_url: true,
});

const organizationsWithTotalsSchema = withTotals({
  organizations: z.array(organizationSchema),
});

// Checkpoint (keyset) pagination response: items plus an opaque cursor.
const organizationsWithNextSchema = z.object({
  organizations: z.array(organizationSchema),
  next: z.string().optional().openapi({
    description: "Opaque cursor for the next page; absent on the last page.",
  }),
});

// Schema for organization member as per Auth0 API spec
const organizationMemberSchema = z.object({
  user_id: z.string().openapi({
    description: "ID of this user",
  }),
  email: z.string().email().optional().openapi({
    description: "Email address of this user",
    format: "email",
  }),
  name: z.string().optional().openapi({
    description: "Name of this user",
  }),
  picture: z.string().optional().openapi({
    description: "Picture URL for this user",
  }),
  roles: z.array(roleSchema).default([]).openapi({
    description: "Array of roles assigned to this user in the organization",
  }),
});

// Schema for paginated members response
const organizationMembersWithPaginationSchema = z.object({
  start: z.number().openapi({
    description: "Start index of the current page",
  }),
  limit: z.number().openapi({
    description: "Number of items per page",
  }),
  total: z.number().openapi({
    description: "Total number of members",
  }),
  members: z.array(organizationMemberSchema).openapi({
    description: "Array of organization members",
  }),
});

// Schema for members response with next token
const organizationMembersWithNextSchema = z.object({
  next: z.string().optional().openapi({
    description: "Checkpoint ID to be used to retrieve the next set of results",
  }),
  members: z.array(organizationMemberSchema).openapi({
    description: "Array of organization members",
  }),
});

const addMembersRequestSchema = z.object({
  members: z.array(z.string()).openapi({
    description: "Array of user IDs to add to the organization",
  }),
});

const removeMembersRequestSchema = z.object({
  members: z.array(z.string()).openapi({
    description: "Array of user IDs to remove from the organization",
  }),
});
const listCallerClaimsSchema = z
  .object({
    // The auth middleware accepts both a space-separated string and an array.
    scope: z.union([z.string(), z.array(z.string())]).optional(),
    permissions: z.array(z.string()).optional(),
  })
  .passthrough();

const getRoot = defineRoute({
  route: createRoute({
    tags: ["organizations"],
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
        // `access:all_organizations` may list every org without the broader
        // read:organizations (members, invitations). See handler guard.
        Bearer: ["read:organizations", ACCESS_ALL_ORGANIZATIONS_PERMISSION],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              organizationsWithTotalsSchema,
              organizationsWithNextSchema,
              z.array(organizationSchema),
            ]),
          },
        },
        description: "List of organizations",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { page, per_page, include_totals, sort, q, from, take } =
      ctx.req.valid("query");

    // `access:all_organizations` only counts at global scope. An org-scoped
    // token carrying it got it from an org role, so it must also hold
    // read:organizations to list (#1437).
    if (ctx.var.organization_id) {
      const claims = listCallerClaimsSchema.safeParse(ctx.var.user);
      const granted = claims.success
        ? [
            ...(claims.data.permissions ?? []),
            ...(typeof claims.data.scope === "string"
              ? claims.data.scope.split(" ").filter(Boolean)
              : (claims.data.scope ?? [])),
          ]
        : [];
      const canRead = scopeForms("read:organizations").some((scope) =>
        granted.includes(scope),
      );
      if (!canRead) {
        throw new JSONHTTPException(403, { message: "Unauthorized" });
      }
    }

    const result = await ctx.env.data.organizations.list(tenant_id, {
      page,
      per_page,
      include_totals,
      sort: parseSort(sort),
      q,
      from,
      take,
    });

    // Keyset (checkpoint) pagination: return Auth0's { items, next } shape so
    // clients can page past the first page via the opaque cursor.
    if (from !== undefined || take !== undefined) {
      return ctx.json({
        organizations: result.organizations,
        next: result.next,
      });
    }

    return ctx.json(listResponse(include_totals, result, "organizations"));
  },
});

const getById = defineRoute({
  route: createRoute({
    tags: ["organizations"],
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
        Bearer: ["read:organizations"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: organizationSchema,
          },
        },
        description: "An organization",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");

    const organization = await ctx.env.data.organizations.get(tenant_id, id);

    if (!organization) {
      throw notFound.organization();
    }

    return ctx.json(organization);
  },
});

const deleteById = defineRoute({
  route: createRoute({
    tags: ["organizations"],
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
        Bearer: ["delete:organizations"],
      },
    ],
    responses: {
      200: {
        description: "Organization deleted successfully",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");

    const result = await ctx.env.data.organizations.remove(tenant_id, id);
    if (!result) {
      throw notFound.organization();
    }

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Delete an Organization",
      targetType: "organization",
      targetId: id,
    });

    return ctx.text("OK");
  },
});

const patchById = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "patch",
    path: "/{id}",
    request: {
      body: {
        content: {
          "application/json": {
            schema: organizationInsertSchema.partial(),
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
        Bearer: ["update:organizations"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: organizationSchema,
          },
        },
        description: "The updated organization",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id } = ctx.req.valid("param");
    const body = await providedFields(ctx, ctx.req.valid("json"));

    const beforeOrg = await ctx.env.data.organizations.get(tenant_id, id);

    if (!beforeOrg) {
      throw notFound.organization();
    }

    if (body.name !== undefined && body.name !== beforeOrg.name) {
      const clash = await findOrganizationByName(
        ctx.env.data,
        tenant_id,
        body.name,
      );
      if (clash && clash.id !== beforeOrg.id) {
        throw conflict.organizationName();
      }
    }

    let updated: boolean;
    try {
      updated = await ctx.env.data.organizations.update(tenant_id, id, body);
    } catch (err) {
      // The (tenant_id, name) unique index is the only one an update can
      // trip: a concurrent request took the name after the check above.
      if (isUniqueConstraintError(err) && body.name !== undefined) {
        throw conflict.organizationName();
      }
      throw err;
    }

    if (!updated) {
      throw notFound.organization();
    }

    const organization = await ctx.env.data.organizations.get(tenant_id, id);

    if (!organization) {
      throw notFound.organization();
    }

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update an Organization",
      targetType: "organization",
      targetId: id,
      beforeState: beforeOrg as unknown as Record<string, unknown>,
      afterState: organization as unknown as Record<string, unknown>,
    });

    return ctx.json(organization);
  },
});

const postRoot = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "post",
    path: "/",
    request: {
      body: {
        content: {
          "application/json": {
            schema: organizationInsertSchema,
          },
        },
      },
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["create:organizations"],
      },
    ],
    responses: {
      201: {
        content: {
          "application/json": {
            schema: organizationSchema,
          },
        },
        description: "The created organization",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const body = ctx.req.valid("json");

    if (await findOrganizationByName(ctx.env.data, tenant_id, body.name)) {
      throw conflict.organizationName();
    }

    const organizationData = {
      ...body,
      id: body.id || generateOrganizationId(),
    };

    let organization: Organization;
    try {
      organization = await ctx.env.data.organizations.create(
        tenant_id,
        organizationData,
      );
    } catch (err) {
      // A concurrent create took the name after the check above. Only report
      // it as a name conflict if that is what it was: a caller-supplied `id`
      // that already exists is a different 409.
      if (
        isUniqueConstraintError(err) &&
        (await findOrganizationByName(ctx.env.data, tenant_id, body.name))
      ) {
        throw conflict.organizationName();
      }
      throw err;
    }

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Create an Organization",
      targetType: "organization",
      targetId: organization.id,
      afterState: organization as unknown as Record<string, unknown>,
    });

    return ctx.json(organization, { status: 201 });
  },
});

const getByIdMembers = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "get",
    path: "/{id}/members",
    request: {
      params: z.object({
        id: z.string(),
      }),
      query: querySchema,
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["read:organizations"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              z.array(organizationMemberSchema),
              organizationMembersWithPaginationSchema,
              organizationMembersWithNextSchema,
            ]),
          },
        },
        description: "List of organization members",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organizationId } = ctx.req.valid("param");
    const { page, per_page, include_totals, sort, from, take } =
      ctx.req.valid("query");

    // First verify organization exists
    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organizationId,
    );
    if (!organization) {
      throw notFound.organization();
    }

    // Get user-organization relationships. Pass through checkpoint pagination
    // (from/take) as well as page/per_page so clients using either style —
    // e.g. the Auth0 SDK, which sends from/take — page correctly instead of
    // being capped at the per_page default.
    const userOrgsResult = await ctx.env.data.userOrganizations.list(
      tenant_id,
      {
        page,
        per_page,
        include_totals,
        sort: parseSort(sort),
        q: `organization_id:${escapeLuceneValue(organization.id)}`,
        from,
        take,
      },
    );

    // Get user details and org-scoped roles for each member
    // Default avatars are served on any host; use the tenant's own.
    const avatarBase = (
      await getTenantBaseUrl(ctx, tenant_id, { fallback: "issuer" })
    ).url;
    const members = await Promise.all(
      userOrgsResult.userOrganizations.map(async (userOrg) => {
        const user = await ctx.env.data.users.get(tenant_id, userOrg.user_id);
        if (!user) return null;
        const roles = await ctx.env.data.userRoles.list(
          tenant_id,
          user.user_id,
          undefined,
          organization.id,
        );
        return {
          user_id: user.user_id,
          email: user.email || undefined,
          name: user.name || undefined,
          picture: user.picture || getDefaultUserPicture(avatarBase, user),
          roles,
        };
      }),
    ).then((rows) =>
      rows.filter((r): r is NonNullable<typeof r> => r !== null),
    );

    // Keyset (checkpoint) pagination: return Auth0's { members, next } shape so
    // clients can page past the first page via the opaque cursor.
    if (from !== undefined || take !== undefined) {
      return ctx.json({ members, next: userOrgsResult.next });
    }

    // Return different formats based on query parameters
    if (include_totals) {
      // Return with pagination info
      return ctx.json({
        start: userOrgsResult.start,
        limit: userOrgsResult.limit,
        total: userOrgsResult.length,
        members,
      });
    }

    // Return simple array
    return ctx.json(members);
  },
});

const postByIdMembers = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "post",
    path: "/{id}/members",
    request: {
      params: z.object({
        id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: addMembersRequestSchema,
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:organizations"],
      },
    ],
    responses: {
      204: {
        description: "Members added successfully",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organizationId } = ctx.req.valid("param");
    const { members } = ctx.req.valid("json");

    // First verify organization exists. `organizations.get` falls back to
    // name lookup for Auth0 compat, so always use the resolved `.id` below
    // — never the path param — when persisting user-organization rows.
    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organizationId,
    );
    if (!organization) {
      throw notFound.organization();
    }

    // Validate every id before writing anything so a bad id can't leave the
    // batch partially applied.
    const uniqueMembers = [...new Set(members)];
    const found: unknown[] = [];
    // Bounded fan-out: look users up in chunks rather than all at once.
    for (let i = 0; i < uniqueMembers.length; i += 25) {
      const chunk = uniqueMembers.slice(i, i + 25);
      found.push(
        ...(await Promise.all(
          chunk.map((userId) => ctx.env.data.users.get(tenant_id, userId)),
        )),
      );
    }
    if (found.some((user) => !user)) {
      throw new HTTPException(400, { message: "Some users do not exist" });
    }

    for (const userId of uniqueMembers) {
      // Page through all of the user's organizations: they may belong to
      // others too, so a single-row lookup can miss this one.
      let alreadyMember = false;
      for (let page = 0; !alreadyMember; page++) {
        const existing =
          await ctx.env.data.userOrganizations.listUserOrganizations(
            tenant_id,
            userId,
            { page, per_page: 100 },
          );
        alreadyMember = existing.organizations.some(
          (org) => org.id === organization.id,
        );
        // Adapters may drop rows whose organization no longer exists, so a
        // short page doesn't prove it is the last one; stop on an empty page.
        if (existing.organizations.length === 0 || page >= 99) break;
      }

      if (!alreadyMember) {
        await ctx.env.data.userOrganizations.create(tenant_id, {
          user_id: userId,
          organization_id: organization.id,
        });
      }
    }

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Add Members to an Organization",
      targetType: "organization_member",
      targetId: organization.id,
    });

    return new Response(null, { status: 204 });
  },
});

const deleteByIdMembers = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "delete",
    path: "/{id}/members",
    request: {
      params: z.object({
        id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: removeMembersRequestSchema,
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:organizations"],
      },
    ],
    responses: {
      200: {
        description: "Members removed successfully",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organizationId } = ctx.req.valid("param");
    const { members } = ctx.req.valid("json");

    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organizationId,
    );
    if (!organization) {
      throw notFound.organization();
    }

    // Remove each user from the organization
    for (const userId of members) {
      const userOrgs = await ctx.env.data.userOrganizations.list(tenant_id, {
        q: `user_id:${escapeLuceneValue(userId)}`,
        per_page: 100, // Should be enough for most cases
      });

      const membershipToRemove = userOrgs.userOrganizations.find(
        (uo) => uo.organization_id === organization.id,
      );

      if (membershipToRemove) {
        await ctx.env.data.userOrganizations.remove(
          tenant_id,
          membershipToRemove.id,
        );
      }
    }

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Remove Members from an Organization",
      targetType: "organization_member",
      targetId: organization.id,
    });

    return ctx.json({ message: "Members removed successfully" });
  },
});

const getByIdMembersByUser_idRoles = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "get",
    path: "/{id}/members/{user_id}/roles",
    request: {
      params: z.object({
        id: z.string(),
        user_id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      query: querySchema,
    },
    security: [
      {
        Bearer: ["read:organization_member_roles"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([roleListSchema, memberRolesWithNextSchema]),
          },
        },
        description: "User roles in organization",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organizationId, user_id } = ctx.req.valid("param");
    const { from, take } = ctx.req.valid("query");

    // First verify organization exists
    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organizationId,
    );
    if (!organization) {
      throw notFound.organization();
    }

    // Verify user exists
    const user = await ctx.env.data.users.get(tenant_id, user_id);
    if (!user) {
      throw notFound.user();
    }

    // Checkpoint (from/take) is an authhero extension here; Auth0 pages this
    // endpoint by offset only.
    if (from !== undefined || take !== undefined) {
      const adapter = ctx.env.data.userRoles;
      if (!adapter.listCheckpoint) {
        throw new HTTPException(501, {
          message:
            "Checkpoint pagination is not supported for organization member roles by this data adapter",
        });
      }
      const result = await adapter.listCheckpoint(
        tenant_id,
        user_id,
        { from, take },
        organization.id,
      );
      return ctx.json({ roles: result.roles, next: result.next });
    }

    // Get user roles in this organization
    const roles = await ctx.env.data.userRoles.list(
      tenant_id,
      user_id,
      undefined,
      organization.id,
    );

    return ctx.json(roles);
  },
});

const postByIdMembersByUser_idRoles = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "post",
    path: "/{id}/members/{user_id}/roles",
    request: {
      params: z.object({
        id: z.string(),
        user_id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: z.object({
              roles: z.array(z.string()).openapi({
                description: "List of role IDs to associate with the user",
              }),
            }),
          },
        },
      },
    },
    security: [
      {
        Bearer: ["create:organization_member_roles"],
      },
    ],
    responses: {
      204: {
        description: "Roles assigned successfully",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organizationId, user_id } = ctx.req.valid("param");
    const { roles } = ctx.req.valid("json");

    // First verify organization exists
    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organizationId,
    );
    if (!organization) {
      throw notFound.organization();
    }

    // Verify user exists
    const user = await ctx.env.data.users.get(tenant_id, user_id);
    if (!user) {
      throw notFound.user();
    }

    // Idempotent like Auth0: skip roles the member already has so retries and
    // "ensure these N roles" batch calls don't race on the unique constraint.
    const existing = await ctx.env.data.userRoles.list(
      tenant_id,
      user_id,
      undefined,
      organization.id,
    );
    const alreadyAssigned = new Set(existing.map((r) => r.id));

    for (const roleId of roles) {
      if (alreadyAssigned.has(roleId)) continue;

      // Verify role exists
      const role = await ctx.env.data.roles.get(tenant_id, roleId);
      if (!role) {
        throw new HTTPException(400, { message: `Role ${roleId} not found` });
      }

      const success = await ctx.env.data.userRoles.create(
        tenant_id,
        user_id,
        roleId,
        organization.id,
      );
      if (!success) {
        throw new HTTPException(500, {
          message: `Failed to assign role ${roleId} to user`,
        });
      }
    }

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Assign Roles to an Organization Member",
      targetType: "organization_member_role",
      targetId: user_id,
    });

    return ctx.body(null, 204);
  },
});

const deleteByIdMembersByUser_idRoles = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "delete",
    path: "/{id}/members/{user_id}/roles",
    request: {
      params: z.object({
        id: z.string(),
        user_id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      body: {
        content: {
          "application/json": {
            schema: z.object({
              roles: z.array(z.string()).openapi({
                description: "List of role IDs to remove from the user",
              }),
            }),
          },
        },
      },
    },
    security: [
      {
        Bearer: ["delete:organization_member_roles"],
      },
    ],
    responses: {
      200: {
        description: "Roles removed successfully",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organizationId, user_id } = ctx.req.valid("param");
    const { roles } = ctx.req.valid("json");

    // First verify organization exists
    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organizationId,
    );
    if (!organization) {
      throw notFound.organization();
    }

    // Verify user exists
    const user = await ctx.env.data.users.get(tenant_id, user_id);
    if (!user) {
      throw notFound.user();
    }

    // Remove roles from user in this organization
    for (const roleId of roles) {
      const success = await ctx.env.data.userRoles.remove(
        tenant_id,
        user_id,
        roleId,
        organization.id,
      );
      if (!success) {
        throw new HTTPException(500, {
          message: `Failed to remove role ${roleId} from user`,
        });
      }
    }

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Remove Roles from an Organization Member",
      targetType: "organization_member_role",
      targetId: user_id,
    });

    return ctx.json({ message: "Roles removed successfully" });
  },
});

const getByIdRoles = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "get",
    path: "/{id}/roles",
    request: {
      params: z.object({
        id: z.string(),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
      query: querySchema,
    },
    security: [
      {
        Bearer: ["read:organizations"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: roleListSchema,
          },
        },
        description: "List of roles available in organization",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organizationId } = ctx.req.valid("param");
    const { page, per_page, sort, q } = ctx.req.valid("query");

    // First verify organization exists
    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organizationId,
    );
    if (!organization) {
      throw notFound.organization();
    }

    // For now, return all roles in the tenant
    // TODO: In the future, organizations might have their own roles
    const result = await ctx.env.data.roles.list(tenant_id, {
      page,
      per_page,
      sort: parseSort(sort),
      q,
    });

    return ctx.json(result.roles);
  },
});

const getByIdInvitations = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "get",
    path: "/{id}/invitations",
    request: {
      params: z.object({
        id: z.string().openapi({
          description: "Organization ID",
          param: { name: "id", in: "path" },
        }),
      }),
      query: invitationsQuerySchema,
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["read:organizations"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              z.array(inviteSchema),
              invitationsListWithTotalsSchema,
              invitationsListWithNextSchema,
            ]),
          },
        },
        description: "List of organization invitations",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organization_id } = ctx.req.valid("param");
    const {
      page,
      per_page,
      include_totals,
      fields,
      include_fields,
      sort,
      from,
      take,
    } = ctx.req.valid("query");

    // Verify organization exists
    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organization_id,
    );
    if (!organization) {
      throw notFound.organization();
    }

    // Checkpoint (from/take) is an authhero extension here; Auth0 pages this
    // endpoint by offset only. The organization filter is applied in the
    // query, and the order is fixed (newest first), so `sort` is ignored.
    if (from !== undefined || take !== undefined) {
      const keyset = await ctx.env.data.invites.list(tenant_id, {
        from,
        take,
        q: `organization_id:${escapeLuceneValue(organization.id)}`,
      });
      // Defensive: adapters that ignore `q` (DynamoDB) must not hand back
      // other organizations' invitations.
      return ctx.json({
        invitations: keyset.invites.filter(
          (invite) => invite.organization_id === organization.id,
        ),
        next: keyset.next,
      });
    }

    const result = await ctx.env.data.invites.list(tenant_id, {
      page,
      per_page,
    });

    // Filter by organization_id
    let filteredInvites = result.invites.filter(
      (invite) => invite.organization_id === organization.id,
    );

    // Apply sorting
    if (sort) {
      const sortConfig = parseSort(sort);
      if (sortConfig) {
        const { sort_by, sort_order } = sortConfig;
        filteredInvites.sort((a, b) => {
          const aValue = a[sort_by as keyof typeof a];
          const bValue = b[sort_by as keyof typeof b];
          if (aValue === undefined || bValue === undefined) return 0;
          if (aValue === bValue) return 0;
          const comparison = aValue < bValue ? -1 : 1;
          return sort_order === "asc" ? comparison : -comparison;
        });
      }
    }

    // Apply field filtering
    if (fields) {
      const fieldList = fields.split(",").map((f) => f.trim());
      filteredInvites = filteredInvites.map((invite) => {
        const filtered: any = {};
        for (const key of Object.keys(invite)) {
          const shouldInclude = include_fields
            ? fieldList.includes(key)
            : !fieldList.includes(key);
          if (shouldInclude) {
            filtered[key] = invite[key as keyof typeof invite];
          }
        }
        return filtered;
      });
    }

    // Return with totals if requested
    if (include_totals) {
      return ctx.json({
        invitations: filteredInvites,
        start: page * per_page,
        limit: per_page,
        length: filteredInvites.length,
      });
    }

    return ctx.json(filteredInvites);
  },
});

const getByIdInvitationsByInvitation_id = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "get",
    path: "/{id}/invitations/{invitation_id}",
    request: {
      params: z.object({
        id: z.string().openapi({
          description: "Organization ID",
          param: { name: "id", in: "path" },
        }),
        invitation_id: z.string().openapi({
          description: "Invitation ID",
          param: { name: "invitation_id", in: "path" },
        }),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["read:organizations"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: inviteSchema,
          },
        },
        description: "An invitation",
      },
      404: {
        description: "Invitation not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organization_id, invitation_id } = ctx.req.valid("param");

    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organization_id,
    );
    if (!organization) {
      throw notFound.organization();
    }

    const invite = await ctx.env.data.invites.get(tenant_id, invitation_id);

    if (!invite || invite.organization_id !== organization.id) {
      throw notFound.invitation();
    }

    return ctx.json(invite);
  },
});

const postByIdInvitations = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "post",
    path: "/{id}/invitations",
    request: {
      params: z.object({
        id: z.string().openapi({
          description: "Organization ID",
          param: { name: "id", in: "path" },
        }),
      }),
      body: {
        content: {
          "application/json": {
            schema: inviteCreateRequestSchema,
          },
        },
      },
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["update:organizations"],
      },
    ],
    responses: {
      201: {
        content: {
          "application/json": {
            schema: inviteSchema,
          },
        },
        description: "The created invitation",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organization_id } = ctx.req.valid("param");
    const body = ctx.req.valid("json");

    // Verify organization exists
    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organization_id,
    );
    if (!organization) {
      throw notFound.organization();
    }

    // Generate invitation ID and URL
    const inviteId = generateInviteId();
    // On the tenant's own host. On the shared host `tenant_id` is the only
    // thing GET /u/accept-invitation can resolve the tenant from.
    const invitationUrl = await buildTenantUrl(
      ctx,
      tenant_id,
      `${LOGIN_PATH_SEGMENT}/accept-invitation`,
      { invitation: inviteId, organization: organization.id },
      { fallback: "issuer" },
    );

    const inviteData = {
      ...body,
      id: inviteId,
      organization_id: organization.id,
      invitation_url: invitationUrl,
    };

    const invite = await ctx.env.data.invites.create(tenant_id, inviteData);

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Create an Organization Invitation",
      targetType: "invitation",
      targetId: invite.id,
      afterState: invite as unknown as Record<string, unknown>,
    });

    // Send the invitation email if requested. Defaults to true per schema.
    // Failures here must not fail the create — Auth0 returns the invite even
    // when delivery fails. Errors are already logged via sendEmail's hook.
    if (body.send_invitation_email !== false && body.invitee?.email) {
      try {
        await sendInvitation(ctx, {
          to: body.invitee.email,
          invitationUrl,
          inviterName: body.inviter?.name,
          organizationName:
            organization.display_name || organization.name || organization.id,
          ttlSec: body.ttl_sec ?? 604800,
        });
      } catch (err) {
        console.error(
          `[invitations] failed to send invitation email for ${invite.id}:`,
          err,
        );
      }
    }

    return ctx.json(invite, { status: 201 });
  },
});

const deleteByIdInvitationsByInvitation_id = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "delete",
    path: "/{id}/invitations/{invitation_id}",
    request: {
      params: z.object({
        id: z.string().openapi({
          description: "Organization ID",
          param: { name: "id", in: "path" },
        }),
        invitation_id: z.string().openapi({
          description: "Invitation ID",
          param: { name: "invitation_id", in: "path" },
        }),
      }),
      headers: z.object({
        "tenant-id": z.string().optional(),
      }),
    },
    security: [
      {
        Bearer: ["update:organizations"],
      },
    ],
    responses: {
      204: {
        description: "Invitation deleted successfully",
      },
      404: {
        description: "Invitation not found",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organization_id, invitation_id } = ctx.req.valid("param");

    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organization_id,
    );
    if (!organization) {
      throw notFound.organization();
    }

    // Verify the invitation exists and belongs to the organization
    const invite = await ctx.env.data.invites.get(tenant_id, invitation_id);
    if (!invite || invite.organization_id !== organization.id) {
      throw notFound.invitation();
    }

    const result = await ctx.env.data.invites.remove(tenant_id, invitation_id);
    if (!result) {
      throw notFound.invitation();
    }

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Delete an Organization Invitation",
      targetType: "invitation",
      targetId: invitation_id,
    });

    return ctx.body(null, { status: 204 });
  },
});

const getByIdEnabledConnections = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "get",
    path: "/{id}/enabled_connections",
    request: {
      params: z.object({ id: z.string() }),
      headers: z.object({ "tenant-id": z.string().optional() }),
      query: z.object({
        include_totals: z
          .string()
          .optional()
          .transform((v) => v === "true")
          .openapi({
            deprecated: true,
            description:
              "Ignored for compatibility; the connections/total/start/limit/length wrapper is always returned.",
          }),
        page: z
          .string()
          .optional()
          .transform((v) => (v ? parseInt(v, 10) : 0)),
        per_page: z
          .string()
          .optional()
          .transform((v) => (v ? parseInt(v, 10) : 50)),
        from: z.string().optional().openapi({
          description: "Optional opaque cursor from which to start selection.",
        }),
        take: z
          .string()
          .optional()
          .transform((t) => (t ? parseInt(t, 10) : undefined))
          .openapi({
            description:
              "Number of results per page in checkpoint mode. Defaults to 50.",
          }),
      }),
    },
    security: [
      {
        Bearer: ["read:organization_connections"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.union([
              withTotals({
                connections: z.array(organizationConnectionSchema),
              }),
              z.object({
                connections: z.array(organizationConnectionSchema),
                next: z.string().optional().openapi({
                  description:
                    "Opaque cursor for the next page; absent on the last page.",
                }),
              }),
            ]),
          },
        },
        description: "Connections enabled for the organization",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organization_id } = ctx.req.valid("param");
    const { include_totals, page, per_page, from, take } =
      ctx.req.valid("query");

    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organization_id,
    );
    if (!organization) {
      throw notFound.organization();
    }

    // Checkpoint (from/take) is an authhero extension here; Auth0 pages this
    // endpoint by offset only.
    if (from !== undefined || take !== undefined) {
      const adapter = ctx.env.data.organizationConnections;
      if (!adapter.listCheckpoint) {
        throw new HTTPException(501, {
          message:
            "Checkpoint pagination is not supported for organization connections by this data adapter",
        });
      }
      const result = await adapter.listCheckpoint(tenant_id, organization.id, {
        from,
        take,
      });
      return ctx.json({ connections: result.connections, next: result.next });
    }

    const connections = await ctx.env.data.organizationConnections.list(
      tenant_id,
      organization.id,
    );
    // Adapter returns the full unpaginated list; slice in memory.
    const start = page * per_page;
    const paginated = connections.slice(start, start + per_page);
    // Auth0 wraps this list endpoint by default — the go-auth0 SDK decodes
    // into an OrganizationConnectionList struct which always expects the
    // `connections` key, regardless of the include_totals flag. Always wrap.
    void include_totals;
    return ctx.json({
      connections: paginated,
      total: connections.length,
      start,
      limit: per_page,
      length: paginated.length,
    });
  },
});

const postByIdEnabledConnections = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "post",
    path: "/{id}/enabled_connections",
    request: {
      params: z.object({ id: z.string() }),
      headers: z.object({ "tenant-id": z.string().optional() }),
      body: {
        content: {
          "application/json": {
            schema: organizationConnectionInsertSchema,
          },
        },
      },
    },
    security: [
      {
        Bearer: ["create:organization_connections"],
      },
    ],
    responses: {
      201: {
        content: {
          "application/json": {
            schema: organizationConnectionSchema,
          },
        },
        description: "Connection enabled for the organization",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organization_id } = ctx.req.valid("param");
    const body = ctx.req.valid("json");

    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organization_id,
    );
    if (!organization) {
      throw notFound.organization();
    }

    const connection = await ctx.env.data.connections.get(
      tenant_id,
      body.connection_id,
    );
    if (!connection) {
      throw new HTTPException(400, {
        message: `Connection ${body.connection_id} not found`,
      });
    }

    const existing = await ctx.env.data.organizationConnections.get(
      tenant_id,
      organization.id,
      body.connection_id,
    );
    if (existing) {
      throw conflict.other("Connection already enabled for this organization");
    }

    const created = await ctx.env.data.organizationConnections.create(
      tenant_id,
      organization.id,
      body,
    );

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Enable an Organization Connection",
      targetType: "organization_connection",
      targetId: `${organization.id}:${body.connection_id}`,
    });

    return ctx.json(created, { status: 201 });
  },
});

const getByIdEnabledConnectionsByConnection_id = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "get",
    path: "/{id}/enabled_connections/{connection_id}",
    request: {
      params: z.object({
        id: z.string(),
        connection_id: z.string(),
      }),
      headers: z.object({ "tenant-id": z.string().optional() }),
    },
    security: [
      {
        Bearer: ["read:organization_connections"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: organizationConnectionSchema,
          },
        },
        description: "An enabled organization connection",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organization_id, connection_id } = ctx.req.valid("param");

    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organization_id,
    );
    if (!organization) {
      throw notFound.organization();
    }

    const orgConn = await ctx.env.data.organizationConnections.get(
      tenant_id,
      organization.id,
      connection_id,
    );
    if (!orgConn) {
      throw notFound.connection();
    }
    return ctx.json(orgConn);
  },
});

const patchByIdEnabledConnectionsByConnection_id = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "patch",
    path: "/{id}/enabled_connections/{connection_id}",
    request: {
      params: z.object({
        id: z.string(),
        connection_id: z.string(),
      }),
      headers: z.object({ "tenant-id": z.string().optional() }),
      body: {
        content: {
          "application/json": {
            schema: organizationConnectionInsertSchema
              .omit({ connection_id: true })
              .partial(),
          },
        },
      },
    },
    security: [
      {
        Bearer: ["update:organization_connections"],
      },
    ],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: organizationConnectionSchema,
          },
        },
        description: "Updated organization connection",
      },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organization_id, connection_id } = ctx.req.valid("param");
    const body = await providedFields(ctx, ctx.req.valid("json"));

    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organization_id,
    );
    if (!organization) {
      throw notFound.organization();
    }

    const updated = await ctx.env.data.organizationConnections.update(
      tenant_id,
      organization.id,
      connection_id,
      body,
    );
    if (!updated) {
      throw notFound.connection();
    }

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Update an Organization Connection",
      targetType: "organization_connection",
      targetId: `${organization.id}:${connection_id}`,
    });

    return ctx.json(updated);
  },
});

const deleteByIdEnabledConnectionsByConnection_id = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "delete",
    path: "/{id}/enabled_connections/{connection_id}",
    request: {
      params: z.object({
        id: z.string(),
        connection_id: z.string(),
      }),
      headers: z.object({ "tenant-id": z.string().optional() }),
    },
    security: [
      {
        Bearer: ["delete:organization_connections"],
      },
    ],
    responses: {
      204: { description: "Connection disabled" },
    },
  }),
  handler: async (ctx) => {
    const tenant_id = requireTenantId(ctx);
    const { id: organization_id, connection_id } = ctx.req.valid("param");

    const organization = await ctx.env.data.organizations.get(
      tenant_id,
      organization_id,
    );
    if (!organization) {
      throw notFound.organization();
    }

    const removed = await ctx.env.data.organizationConnections.remove(
      tenant_id,
      organization.id,
      connection_id,
    );
    if (!removed) {
      throw notFound.connection();
    }

    await logMessage(ctx, tenant_id, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Disable an Organization Connection",
      targetType: "organization_connection",
      targetId: `${organization.id}:${connection_id}`,
    });

    return ctx.body(null, { status: 204 });
  },
});

// ---------------------------------------------------------------------------
// Groups (#1883). A role assigned to a group within an organization only
// applies in that organization's tokens.
// ---------------------------------------------------------------------------

async function requireOrganization(
  data: DataAdapters,
  tenantId: string,
  organizationId: string,
) {
  const organization = await data.organizations.get(tenantId, organizationId);
  if (!organization) {
    throw notFound.organization();
  }
  return organization;
}

/** True when the caller's token holds `scope` in `permissions` or `scope`. */
function callerHolds(user: unknown, scope: string): boolean {
  const claims = listCallerClaimsSchema.safeParse(user);
  if (!claims.success) return false;
  const granted = [
    ...(claims.data.permissions ?? []),
    ...(typeof claims.data.scope === "string"
      ? claims.data.scope.split(" ").filter(Boolean)
      : (claims.data.scope ?? [])),
  ];
  return scopeForms(scope).some((form) => granted.includes(form));
}

// Groups of an organization: groups with at least one role assigned in it,
// plus the connection groups of its enabled connections. Ordered by id.
const getByIdGroups = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "get",
    path: "/{id}/groups",
    request: {
      params: z.object({ id: z.string() }),
      headers: z.object({ "tenant-id": z.string().optional() }),
      query: checkpointOnlyQuerySchema,
    },
    security: [{ Bearer: ["read:organization_groups"] }],
    responses: {
      200: {
        content: { "application/json": { schema: groupsWithNextSchema } },
        description: "Groups of the organization",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id: organizationParam } = ctx.req.valid("param");
    const { from, take } = ctx.req.valid("query");
    const { groups, groupRoles } = requireGroupAdapters(ctx.env.data);
    // `organizations.get` also matches by name; always use the resolved id.
    const { id: organizationId } = await requireOrganization(
      ctx.env.data,
      tenantId,
      organizationParam,
    );

    const connections = await ctx.env.data.organizationConnections.list(
      tenantId,
      organizationId,
    );

    // Every source is ordered by group id, so one bounded page per source,
    // starting after the incoming checkpoint, is enough: the first `limit`
    // distinct ids of the merge are each within the first `limit + 1` ids of
    // their own source. The adapters' id-ordered checkpoint lists accept
    // `encodeCursor({ i: <group id> })` as "start after this id".
    const limit = take ?? 50;
    const after = from ? decodeCursor(from)?.i : undefined;
    const sourceParams = {
      from: after !== undefined ? encodeCursor({ i: after }) : undefined,
      take: limit + 1,
    };
    const sources = await Promise.all([
      groupRoles.listOrganizationGroups(tenantId, organizationId, sourceParams),
      ...connections.map((connection) =>
        groups.list(tenantId, {
          connection_id: connection.connection_id,
          type: "connection",
          ...sourceParams,
        }),
      ),
    ]);
    const byId = new Map<string, Group>();
    for (const source of sources) {
      for (const group of source.groups) {
        if (after === undefined || group.id > after) {
          byId.set(group.id, group);
        }
      }
    }
    const merged = [...byId.values()].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    const page = merged.slice(0, limit);
    const last = page[page.length - 1];
    const hasMore =
      merged.length > limit || sources.some((source) => source.next);
    const next = hasMore && last ? encodeCursor({ i: last.id }) : undefined;

    return ctx.json({
      groups: page.map((group) => toGroupResponse(group, tenantId)),
      next,
    });
  },
});

const groupRolesParams = z.object({ id: z.string(), group_id: z.string() });

const getByIdGroupsByGroupIdRoles = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "get",
    path: "/{id}/groups/{group_id}/roles",
    request: {
      params: groupRolesParams,
      headers: z.object({ "tenant-id": z.string().optional() }),
      query: checkpointOnlyQuerySchema,
    },
    security: [{ Bearer: ["read:organization_group_roles"] }],
    responses: {
      200: {
        content: { "application/json": { schema: groupRolesWithNextSchema } },
        description: "Roles of the group in the organization",
      },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id: organizationParam, group_id } = ctx.req.valid("param");
    const { from, take } = ctx.req.valid("query");
    const { groups, groupRoles } = requireGroupAdapters(ctx.env.data);
    // `organizations.get` also matches by name; always use the resolved id.
    const { id: organizationId } = await requireOrganization(
      ctx.env.data,
      tenantId,
      organizationParam,
    );
    if (!(await groups.get(tenantId, group_id))) {
      throw notFound.group();
    }

    const result = await groupRoles.listRoles(
      tenantId,
      group_id,
      { from, take: take ?? 50 },
      organizationId,
    );
    return ctx.json({ roles: result.roles, next: result.next });
  },
});

const postByIdGroupsByGroupIdRoles = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "post",
    path: "/{id}/groups/{group_id}/roles",
    request: {
      params: groupRolesParams,
      headers: z.object({ "tenant-id": z.string().optional() }),
      body: { content: { "application/json": { schema: roleIdsBodySchema } } },
    },
    security: [{ Bearer: ["create:organization_group_roles"] }],
    responses: {
      204: { description: "Roles assigned to the group in the organization" },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id: organizationParam, group_id } = ctx.req.valid("param");
    const { roles } = ctx.req.valid("json");
    const { groups, groupRoles } = requireGroupAdapters(ctx.env.data);
    // `organizations.get` also matches by name; always use the resolved id.
    const { id: organizationId } = await requireOrganization(
      ctx.env.data,
      tenantId,
      organizationParam,
    );
    if (!(await groups.get(tenantId, group_id))) {
      throw notFound.group();
    }
    await requireRoles(ctx.env.data, tenantId, roles);

    await groupRoles.assign(tenantId, group_id, roles, organizationId);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Assign Roles to a Group in an Organization",
      targetType: "group_role",
      targetId: group_id,
    });

    return ctx.body(null, 204);
  },
});

const deleteByIdGroupsByGroupIdRoles = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "delete",
    path: "/{id}/groups/{group_id}/roles",
    request: {
      params: groupRolesParams,
      headers: z.object({ "tenant-id": z.string().optional() }),
      body: { content: { "application/json": { schema: roleIdsBodySchema } } },
    },
    security: [{ Bearer: ["delete:organization_group_roles"] }],
    responses: {
      204: { description: "Roles removed from the group in the organization" },
    },
  }),
  handler: async (ctx) => {
    const tenantId = requireTenantId(ctx);
    const { id: organizationParam, group_id } = ctx.req.valid("param");
    const { roles } = ctx.req.valid("json");
    const { groups, groupRoles } = requireGroupAdapters(ctx.env.data);
    // `organizations.get` also matches by name; always use the resolved id.
    const { id: organizationId } = await requireOrganization(
      ctx.env.data,
      tenantId,
      organizationParam,
    );
    if (!(await groups.get(tenantId, group_id))) {
      throw notFound.group();
    }

    await groupRoles.remove(tenantId, group_id, roles, organizationId);

    await logMessage(ctx, tenantId, {
      type: LogTypes.SUCCESS_API_OPERATION,
      description: "Remove Roles from a Group in an Organization",
      targetType: "group_role",
      targetId: group_id,
    });

    return ctx.body(null, 204);
  },
});

const organizationRoleGroupSchema = groupResponseSchema.extend({
  organization_id: z.string(),
});

// Auth0 requires both read:roles and read:organization_groups here. The auth
// middleware accepts any one scope of a route, so the second is checked in
// the handler.
const getByIdRolesByRoleIdGroups = defineRoute({
  route: createRoute({
    tags: ["organizations"],
    method: "get",
    path: "/{id}/roles/{role_id}/groups",
    request: {
      params: z.object({ id: z.string(), role_id: z.string() }),
      headers: z.object({ "tenant-id": z.string().optional() }),
      query: checkpointOnlyQuerySchema,
    },
    security: [{ Bearer: ["read:organization_groups"] }],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: z.object({
              groups: z.array(organizationRoleGroupSchema),
              next: z.string().optional(),
            }),
          },
        },
        description: "Groups the role is assigned to in the organization",
      },
    },
  }),
  handler: async (ctx) => {
    if (!callerHolds(ctx.var.user, "read:roles")) {
      throw authErrors.insufficientScope([
        "read:roles",
        "read:organization_groups",
      ]);
    }
    const tenantId = requireTenantId(ctx);
    const { id: organizationParam, role_id } = ctx.req.valid("param");
    const { from, take } = ctx.req.valid("query");
    const { groupRoles } = requireGroupAdapters(ctx.env.data);
    // `organizations.get` also matches by name; always use the resolved id.
    const { id: organizationId } = await requireOrganization(
      ctx.env.data,
      tenantId,
      organizationParam,
    );
    if (!(await ctx.env.data.roles.get(tenantId, role_id))) {
      throw notFound.role();
    }

    const result = await groupRoles.listGroups(
      tenantId,
      role_id,
      { from, take: take ?? 50 },
      organizationId,
    );
    return ctx.json({
      groups: result.groups.map((group) => ({
        ...toGroupResponse(group, tenantId),
        organization_id: organizationId,
      })),
      next: result.next,
    });
  },
});

export const organizationRoutes = new OpenAPIHono<{
  Bindings: Bindings;
  Variables: Variables;
}>({ defaultHook: managementValidationHook }).openapiRoutes([
  getRoot,
  getById,
  deleteById,
  patchById,
  postRoot,
  getByIdMembers,
  postByIdMembers,
  deleteByIdMembers,
  getByIdMembersByUser_idRoles,
  postByIdMembersByUser_idRoles,
  deleteByIdMembersByUser_idRoles,
  getByIdRoles,
  getByIdInvitations,
  getByIdInvitationsByInvitation_id,
  postByIdInvitations,
  deleteByIdInvitationsByInvitation_id,
  getByIdEnabledConnections,
  postByIdEnabledConnections,
  getByIdEnabledConnectionsByConnection_id,
  patchByIdEnabledConnectionsByConnection_id,
  deleteByIdEnabledConnectionsByConnection_id,
  getByIdGroups,
  getByIdGroupsByGroupIdRoles,
  postByIdGroupsByGroupIdRoles,
  deleteByIdGroupsByGroupIdRoles,
  getByIdRolesByRoleIdGroups,
] as const);
