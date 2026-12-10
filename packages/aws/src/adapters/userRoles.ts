import {
  UserRolesAdapter,
  Role,
  ListParams,
  ListUserRolesCheckpointResponse,
  roleSchema,
  encodeCursor,
  decodeCursor,
} from "@authhero/adapter-interfaces";
import { DynamoDBContext, DynamoDBBaseItem } from "../types";
import { userRoleKeys, roleKeys } from "../keys";
import {
  putItem,
  deleteItem,
  queryAllItems,
  queryWithPagination,
  getItem,
  stripDynamoDBFields,
  removeNullProperties,
} from "../utils";

interface UserRoleItem extends DynamoDBBaseItem {
  user_id: string;
  tenant_id: string;
  organization_id?: string;
  role_id: string;
}

interface RoleItem extends DynamoDBBaseItem {
  id: string;
  tenant_id: string;
  name: string;
  description?: string;
}

function toRole(item: RoleItem): Role {
  const { tenant_id, ...rest } = stripDynamoDBFields(item);
  return roleSchema.parse(removeNullProperties(rest));
}

/**
 * Every role assignment the user holds, across the tenant-level partition and
 * all organization partitions. Items written before GSI1 was populated are not
 * in the index; the tenant-level partition is read directly and merged in so
 * those still show up.
 */
async function listAllScopes(
  ctx: DynamoDBContext,
  tenantId: string,
  userId: string,
): Promise<UserRoleItem[]> {
  const [indexed, tenantLevel] = await Promise.all([
    queryAllItems<UserRoleItem>(ctx, userRoleKeys.gsi1pk(tenantId, userId), {
      indexName: "GSI1",
      skPrefix: userRoleKeys.skPrefix(),
    }),
    queryAllItems<UserRoleItem>(ctx, userRoleKeys.pk(tenantId, userId), {
      skPrefix: userRoleKeys.skPrefix(),
    }),
  ]);
  const byKey = new Map<string, UserRoleItem>();
  for (const item of [...indexed, ...tenantLevel]) {
    // Tuple identity: ids may contain any separator.
    byKey.set(JSON.stringify([item.role_id, item.organization_id ?? ""]), item);
  }
  return [...byKey.values()].sort((a, b) =>
    a.role_id !== b.role_id
      ? a.role_id < b.role_id
        ? -1
        : 1
      : (a.organization_id ?? "") < (b.organization_id ?? "")
        ? -1
        : (a.organization_id ?? "") > (b.organization_id ?? "")
          ? 1
          : 0,
  );
}

async function loadRoles(
  ctx: DynamoDBContext,
  tenantId: string,
  roleIds: string[],
): Promise<Role[]> {
  const roles: Role[] = [];
  for (const roleId of roleIds) {
    const roleItem = await getItem<RoleItem>(
      ctx,
      roleKeys.pk(tenantId),
      roleKeys.sk(roleId),
    );
    if (roleItem) {
      roles.push(toRole(roleItem));
    }
  }
  return roles;
}

export function createUserRolesAdapter(ctx: DynamoDBContext): UserRolesAdapter {
  return {
    async create(
      tenantId: string,
      userId: string,
      roleId: string,
      organizationId?: string,
    ): Promise<boolean> {
      const now = new Date().toISOString();

      const scope = organizationId || "";
      const item: UserRoleItem = {
        PK: userRoleKeys.pk(tenantId, userId, scope),
        SK: userRoleKeys.sk(roleId),
        GSI1PK: userRoleKeys.gsi1pk(tenantId, userId),
        GSI1SK: userRoleKeys.gsi1sk(roleId, scope),
        entityType: "USER_ROLE",
        tenant_id: tenantId,
        user_id: userId,
        organization_id: scope || undefined,
        role_id: roleId,
        created_at: now,
        updated_at: now,
      };

      await putItem(ctx, item);

      return true;
    },

    async remove(
      tenantId: string,
      userId: string,
      roleId: string,
      organizationId?: string,
    ): Promise<boolean> {
      return deleteItem(
        ctx,
        userRoleKeys.pk(tenantId, userId, organizationId),
        userRoleKeys.sk(roleId),
      );
    },

    async listUsers() {
      // User-role items are keyed by (tenant, user, organization); there is no
      // index by role, so listing a role's users would require a full scan or
      // a new GSI. Throw so the gap is obvious rather than silently returning
      // empty results, mirroring the actions adapters.
      throw new Error(
        "userRoles.listUsers is not implemented in the AWS DynamoDB adapter. " +
          "Use a SQL-backed adapter (kysely/drizzle) for tenants that need to list a role's users.",
      );
    },

    // `organizationId`: undefined = every scope (one row per assignment),
    // "" = tenant-level only, "<id>" = that organization only.
    async list(
      tenantId: string,
      userId: string,
      _params: ListParams = {},
      organizationId?: string,
    ): Promise<Role[]> {
      const items =
        organizationId === undefined
          ? await listAllScopes(ctx, tenantId, userId)
          : await queryAllItems<UserRoleItem>(
              ctx,
              userRoleKeys.pk(tenantId, userId, organizationId),
              { skPrefix: userRoleKeys.skPrefix() },
            );

      return loadRoles(
        ctx,
        tenantId,
        items.map((item) => item.role_id),
      );
    },

    // A scoped read ("" or "<id>") pages one partition, ordered by the sort
    // key USER_ROLE#<role id>. An every-scope read (undefined) merges all
    // partitions in memory and pages the distinct role ids. A page can come
    // back shorter than `take` when an assignment points at a role that no
    // longer exists. `take` is defaulted so a bare call still runs in keyset
    // mode.
    async listCheckpoint(
      tenantId: string,
      userId: string,
      params: ListParams = {},
      organizationId?: string,
    ): Promise<ListUserRolesCheckpointResponse> {
      const take = params.take ?? 50;

      if (organizationId === undefined) {
        const cursor = params.from ? decodeCursor(params.from) : null;
        const roleIds = [
          ...new Set(
            (await listAllScopes(ctx, tenantId, userId)).map(
              (item) => item.role_id,
            ),
          ),
        ].sort();
        const remaining = cursor
          ? roleIds.filter((id) => id > cursor.i)
          : roleIds;
        const pageIds = remaining.slice(0, take);
        const lastId = pageIds[pageIds.length - 1];
        return {
          roles: await loadRoles(ctx, tenantId, pageIds),
          next:
            remaining.length > take && lastId
              ? encodeCursor({ i: lastId })
              : undefined,
        };
      }

      const result = await queryWithPagination<UserRoleItem>(
        ctx,
        userRoleKeys.pk(tenantId, userId, organizationId),
        { from: params.from, take },
        { skPrefix: userRoleKeys.skPrefix() },
      );

      return {
        roles: await loadRoles(
          ctx,
          tenantId,
          result.items.map((item) => item.role_id),
        ),
        next: result.next,
      };
    },
  };
}
