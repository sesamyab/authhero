import { createRoute, z } from "@hono/zod-openapi";
import type { DataAdapters } from "@authhero/adapter-interfaces";
import { querySchema } from "../../types/auth0/Query";
import { defineRoute } from "../../utils/define-route";
import { managementError, notFound } from "../../errors/management-api-error";
import {
  resolveEffectivePermissions,
  resolveUserRoles,
} from "../../helpers/effective-authorization";
import { requireTenantId, withNext } from "./helpers";
import { strictTakeSchema } from "./groups";

/**
 * GET /users/{id}/effective-permissions and /effective-roles (#1883 phase 2).
 * AuthHero extensions: Auth0 has no equivalent. They answer "what would a
 * token for this user carry, and why": direct assignments plus everything
 * inherited through groups and the groups those are nested in, under the
 * same scope rule as token issuance (tenant-level assignments, plus those of
 * `organization_id` when it is set).
 */

const DEFAULT_TAKE = 50;

const effectiveQuerySchema = z.object({
  audience: z.string().min(1).optional().openapi({
    description:
      "Only permissions for this resource server identifier. Compared exactly (case-sensitive), as at token issuance.",
  }),
  organization_id: z.string().min(1).optional().openapi({
    description:
      "Also include assignments scoped to this organization, as in a token issued for it. Without it, only tenant-level assignments apply. Organization membership is not checked.",
  }),
  from: querySchema.shape.from,
  take: strictTakeSchema,
});

const permissionSourceSchema = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("direct") }),
    z.object({
      type: z.literal("role"),
      role_id: z.string(),
      group_id: z.string().optional().openapi({
        description:
          "The group the role is assigned to, when the role is inherited.",
      }),
      depth: z.number().int().optional().openapi({
        description:
          "How far `group_id` is above the user's own group: 0 for a group the user is a member of, 1 for its parent, and so on.",
      }),
    }),
  ])
  .openapi("EffectivePermissionSource");

const effectivePermissionSchema = z
  .object({
    resource_server_identifier: z.string(),
    permission_name: z.string(),
    sources: z.array(permissionSourceSchema),
  })
  .openapi("EffectivePermission");

const roleSourceSchema = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("direct") }),
    z.object({
      type: z.literal("group"),
      group_id: z.string(),
      depth: z.number().int().optional().openapi({
        description:
          "How far `group_id` is above the user's own group: 0 for a group the user is a member of, 1 for its parent, and so on.",
      }),
    }),
  ])
  .openapi("EffectiveRoleSource");

const effectiveRoleSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    sources: z.array(roleSourceSchema),
  })
  .openapi("EffectiveRole");

type PermissionSource = z.infer<typeof permissionSourceSchema>;
type RoleSource = z.infer<typeof roleSourceSchema>;

// --- checkpoint pagination over an in-memory, sorted list -----------------

type SortKey = [string, string];

/** Ordinal (UTF-16 code unit) order on the key tuple. */
function compareKeys(a: SortKey, b: SortKey): number {
  for (let i = 0; i < 2; i++) {
    const x = a[i] ?? "";
    const y = b[i] ?? "";
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

const cursorSchema = z.tuple([z.string(), z.string()]);

function encodeCursor(key: SortKey): string {
  const bytes = new TextEncoder().encode(JSON.stringify(key));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeCursor(from: string): SortKey {
  try {
    const binary = atob(from.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const parsed = cursorSchema.safeParse(
      JSON.parse(new TextDecoder().decode(bytes)),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // fall through
  }
  throw managementError(
    400,
    "Query validation error: 'from' is not a valid checkpoint",
    "invalid_query_string",
  );
}

/**
 * One page of `items` (sorted by `keyOf`) after the checkpoint `from`. The
 * cursor is the key of the last item returned, so a page boundary stays
 * stable when items are added or removed between requests.
 */
function paginate<T>(
  items: T[],
  keyOf: (item: T) => SortKey,
  from: string | undefined,
  take: number | undefined,
): { page: T[]; next?: string } {
  const sorted = [...items].sort((a, b) => compareKeys(keyOf(a), keyOf(b)));
  const after = from ? decodeCursor(from) : undefined;
  const remaining = after
    ? sorted.filter((item) => compareKeys(keyOf(item), after) > 0)
    : sorted;
  const size = take ?? DEFAULT_TAKE;
  const page = remaining.slice(0, size);
  const last = page[page.length - 1];
  return remaining.length > size && last
    ? { page, next: encodeCursor(keyOf(last)) }
    : { page };
}

/** Group `rows` by `keyOf`, keeping each distinct source once. */
function groupSources<Row, Source>(
  rows: Row[],
  keyOf: (row: Row) => SortKey,
  sourceOf: (row: Row) => Source,
): Map<string, { key: SortKey; sources: Map<string, Source> }> {
  const out = new Map<string, { key: SortKey; sources: Map<string, Source> }>();
  for (const row of rows) {
    const key = keyOf(row);
    const id = JSON.stringify(key);
    let entry = out.get(id);
    if (!entry) {
      entry = { key, sources: new Map() };
      out.set(id, entry);
    }
    const source = sourceOf(row);
    entry.sources.set(JSON.stringify(source), source);
  }
  return out;
}

/** Direct first, then nearest group first, then by id. */
function sourceRank(source: PermissionSource | RoleSource): string {
  if (source.type === "direct") return "0";
  const roleId = source.type === "role" ? source.role_id : "";
  const depth = source.depth === undefined ? "" : String(source.depth);
  return [
    source.group_id === undefined ? "1" : "2",
    depth.padStart(4, "0"),
    roleId,
    source.group_id ?? "",
  ].join("\u0000");
}

function sortSources<S extends PermissionSource | RoleSource>(
  sources: Iterable<S>,
): S[] {
  return [...sources].sort((a, b) => {
    const x = sourceRank(a);
    const y = sourceRank(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

async function requireUserAndOrganization(
  data: DataAdapters,
  tenantId: string,
  userId: string,
  organizationId: string | undefined,
) {
  const [user, organization] = await Promise.all([
    data.users.get(tenantId, userId),
    organizationId
      ? data.organizations.get(tenantId, organizationId)
      : Promise.resolve(undefined),
  ]);
  if (!user) throw notFound.user();
  if (organizationId && !organization) throw notFound.organization();
}

// --- routes -----------------------------------------------------------------

export const getByUser_idEffectivePermissions = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "get",
    path: "/{user_id}/effective-permissions",
    summary: "Get a user's effective permissions (AuthHero extension)",
    description:
      "AuthHero extension. The permissions a token for this user would carry: direct permissions, permissions of directly assigned roles, and permissions of roles assigned to the user's groups and to the groups those are nested in. Each permission lists every source it comes from. Ordered by `resource_server_identifier`, then `permission_name` (ordinal), with checkpoint pagination. Unlike a token, the list is not capped and not limited to the client's grant.",
    request: {
      params: z.object({ user_id: z.string() }),
      query: effectiveQuerySchema,
      headers: z.object({ "tenant-id": z.string().optional() }),
    },
    security: [{ Bearer: ["read:users", "auth:read"] }],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: withNext({
              permissions: z.array(effectivePermissionSchema),
            }),
          },
        },
        description: "Effective permissions of the user",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const { audience, organization_id, from, take } = ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);
    await requireUserAndOrganization(
      ctx.env.data,
      tenantId,
      user_id,
      organization_id,
    );

    const rows = await resolveEffectivePermissions(ctx.env.data, {
      tenantId,
      userId: user_id,
      organizationId: organization_id,
      audience,
    });
    const grouped = groupSources(
      rows,
      (row): SortKey => [row.resource_server_identifier, row.permission_name],
      (row): PermissionSource =>
        row.role_id
          ? {
              type: "role",
              role_id: row.role_id,
              ...(row.group_id ? { group_id: row.group_id } : {}),
              ...(row.group_id && row.depth !== undefined
                ? { depth: row.depth }
                : {}),
            }
          : { type: "direct" },
    );
    const { page, next } = paginate(
      [...grouped.values()],
      (entry) => entry.key,
      from,
      take,
    );
    return ctx.json({
      permissions: page.map(({ key, sources }) => ({
        resource_server_identifier: key[0],
        permission_name: key[1],
        sources: sortSources(sources.values()),
      })),
      ...(next ? { next } : {}),
    });
  },
});

export const getByUser_idEffectiveRoles = defineRoute({
  route: createRoute({
    tags: ["users"],
    method: "get",
    path: "/{user_id}/effective-roles",
    summary: "Get a user's effective roles (AuthHero extension)",
    description:
      "AuthHero extension. The roles that apply to the user in a token: assigned directly, or inherited from the user's groups and the groups those are nested in. Each role lists every source it comes from. With `audience`, only roles that grant at least one permission on that resource server. Ordered by `name`, then `id` (ordinal), with checkpoint pagination.",
    request: {
      params: z.object({ user_id: z.string() }),
      query: effectiveQuerySchema,
      headers: z.object({ "tenant-id": z.string().optional() }),
    },
    security: [{ Bearer: ["read:users", "auth:read"] }],
    responses: {
      200: {
        content: {
          "application/json": {
            schema: withNext({ roles: z.array(effectiveRoleSchema) }),
          },
        },
        description: "Effective roles of the user",
      },
    },
  }),
  handler: async (ctx) => {
    const { user_id } = ctx.req.valid("param");
    const { audience, organization_id, from, take } = ctx.req.valid("query");
    const tenantId = requireTenantId(ctx);
    await requireUserAndOrganization(
      ctx.env.data,
      tenantId,
      user_id,
      organization_id,
    );

    const params = {
      tenantId,
      userId: user_id,
      organizationId: organization_id,
    };
    const [roles, audienceRoleIds] = await Promise.all([
      resolveUserRoles(ctx.env.data, params),
      audience === undefined
        ? Promise.resolve(undefined)
        : resolveEffectivePermissions(ctx.env.data, {
            ...params,
            audience,
          }).then(
            (rows) =>
              new Set(
                rows.flatMap((row) => (row.role_id ? [row.role_id] : [])),
              ),
          ),
    ]);

    const grouped = groupSources(
      roles.filter((role) => !audienceRoleIds || audienceRoleIds.has(role.id)),
      (role): SortKey => [role.name, role.id],
      (role): RoleSource =>
        role.group_id
          ? {
              type: "group",
              group_id: role.group_id,
              ...(role.depth !== undefined ? { depth: role.depth } : {}),
            }
          : { type: "direct" },
    );
    const { page, next } = paginate(
      [...grouped.values()],
      (entry) => entry.key,
      from,
      take,
    );
    return ctx.json({
      roles: page.map(({ key, sources }) => ({
        name: key[0],
        id: key[1],
        sources: sortSources(sources.values()),
      })),
      ...(next ? { next } : {}),
    });
  },
});
