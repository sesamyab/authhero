import {
  UserPermissionsAdapter,
  UserPermissionInsert,
  UserPermissionWithDetailsList,
  UserPermissionWithDetails,
  ListParams,
  ListUserPermissionsCheckpointResponse,
  userPermissionWithDetailsSchema,
  encodeCursor,
  decodeCursor,
} from "@authhero/adapter-interfaces";
import { DynamoDBContext, DynamoDBBaseItem } from "../types";
import { userPermissionKeys } from "../keys";
import {
  putItem,
  deleteItem,
  queryAllItems,
  queryWithPagination,
  stripDynamoDBFields,
  removeNullProperties,
} from "../utils";

interface UserPermissionItem extends DynamoDBBaseItem {
  user_id: string;
  tenant_id: string;
  organization_id?: string;
  resource_server_identifier: string;
  permission_name: string;
  description?: string;
  resource_server_name?: string;
  sources?: string; // JSON array string
}

function toUserPermission(item: UserPermissionItem): UserPermissionWithDetails {
  const { tenant_id, sources, ...rest } = stripDynamoDBFields(item);
  const data = removeNullProperties({
    ...rest,
    resource_server_name:
      item.resource_server_name || item.resource_server_identifier,
    sources: sources ? JSON.parse(sources) : undefined,
  });

  return userPermissionWithDetailsSchema.parse(data);
}

// Sort/merge key across scopes. Matches the GSI1 sort key so in-memory order
// equals index order.
function scopeKey(item: UserPermissionItem): string {
  return userPermissionKeys.gsi1sk(
    item.resource_server_identifier,
    item.permission_name,
    item.organization_id ?? "",
  );
}

/**
 * Every assignment the user holds, across the tenant-level partition and all
 * organization partitions, sorted by scope key.
 *
 * Items written before GSI1 was populated are not in the index. The
 * tenant-level partition is read directly and merged in, so those still show
 * up; organization-scoped items from before that change appear once they are
 * written again.
 */
async function listAllScopes(
  ctx: DynamoDBContext,
  tenantId: string,
  userId: string,
): Promise<UserPermissionItem[]> {
  const [indexed, tenantLevel] = await Promise.all([
    queryAllItems<UserPermissionItem>(
      ctx,
      userPermissionKeys.gsi1pk(tenantId, userId),
      { indexName: "GSI1", skPrefix: userPermissionKeys.skPrefix() },
    ),
    queryAllItems<UserPermissionItem>(
      ctx,
      userPermissionKeys.pk(tenantId, userId),
      { skPrefix: userPermissionKeys.skPrefix() },
    ),
  ]);
  const byKey = new Map<string, UserPermissionItem>();
  for (const item of [...indexed, ...tenantLevel]) {
    byKey.set(scopeKey(item), item);
  }
  return [...byKey.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, item]) => item);
}

export function createUserPermissionsAdapter(
  ctx: DynamoDBContext,
): UserPermissionsAdapter {
  return {
    async create(
      tenantId: string,
      userId: string,
      permission: UserPermissionInsert,
      organizationId?: string,
    ): Promise<boolean> {
      const now = new Date().toISOString();
      // The argument wins; otherwise fall back to the permission's own scope
      // (tenant import passes it only on the permission).
      const scope = organizationId || permission.organization_id || "";

      const item: UserPermissionItem = {
        PK: userPermissionKeys.pk(tenantId, userId, scope),
        SK: userPermissionKeys.sk(
          permission.resource_server_identifier,
          permission.permission_name,
        ),
        GSI1PK: userPermissionKeys.gsi1pk(tenantId, userId),
        GSI1SK: userPermissionKeys.gsi1sk(
          permission.resource_server_identifier,
          permission.permission_name,
          scope,
        ),
        entityType: "USER_PERMISSION",
        tenant_id: tenantId,
        user_id: userId,
        organization_id: scope || undefined,
        resource_server_identifier: permission.resource_server_identifier,
        permission_name: permission.permission_name,
        created_at: now,
        updated_at: now,
      };

      await putItem(ctx, item);

      return true;
    },

    async remove(
      tenantId: string,
      userId: string,
      permission: Pick<
        UserPermissionInsert,
        "resource_server_identifier" | "permission_name"
      >,
      organizationId?: string,
    ): Promise<boolean> {
      return deleteItem(
        ctx,
        userPermissionKeys.pk(tenantId, userId, organizationId),
        userPermissionKeys.sk(
          permission.resource_server_identifier,
          permission.permission_name,
        ),
      );
    },

    // `organizationId`: undefined = every scope, "" = tenant-level only,
    // "<id>" = that organization only.
    async list(
      tenantId: string,
      userId: string,
      params: ListParams = {},
      organizationId?: string,
    ): Promise<UserPermissionWithDetailsList> {
      if (organizationId === undefined) {
        const items = await listAllScopes(ctx, tenantId, userId);
        return items.map(toUserPermission);
      }

      const result = await queryWithPagination<UserPermissionItem>(
        ctx,
        userPermissionKeys.pk(tenantId, userId, organizationId),
        params,
        { skPrefix: userPermissionKeys.skPrefix() },
      );

      return result.items.map(toUserPermission);
    },

    // A scoped read ("" or "<id>") pages one partition, ordered by the sort
    // key USER_PERMISSION#<resource server>#<permission>. An every-scope read
    // (undefined) merges all partitions in memory and pages that, ordered by
    // (resource server, permission, organization). `take` is defaulted so a
    // bare call still runs in keyset mode.
    async listCheckpoint(
      tenantId: string,
      userId: string,
      params: ListParams = {},
      organizationId?: string,
    ): Promise<ListUserPermissionsCheckpointResponse> {
      const take = params.take ?? 50;

      if (organizationId === undefined) {
        const cursor = params.from ? decodeCursor(params.from) : null;
        const all = await listAllScopes(ctx, tenantId, userId);
        const remaining = cursor
          ? all.filter((item) => scopeKey(item) > cursor.i)
          : all;
        const page = remaining.slice(0, take);
        const last = page[page.length - 1];
        return {
          permissions: page.map(toUserPermission),
          next:
            remaining.length > take && last
              ? encodeCursor({ i: scopeKey(last) })
              : undefined,
        };
      }

      const result = await queryWithPagination<UserPermissionItem>(
        ctx,
        userPermissionKeys.pk(tenantId, userId, organizationId),
        { from: params.from, take },
        { skPrefix: userPermissionKeys.skPrefix() },
      );

      return {
        permissions: result.items.map(toUserPermission),
        next: result.next,
      };
    },
  };
}
