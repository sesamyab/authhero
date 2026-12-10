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

type ScopeTuple = [string, string, string];

// Identity of an assignment across scopes: (resource server, permission,
// organization). Compared as a tuple, never as a joined string, because the
// parts may themselves contain any separator.
function scopeTuple(item: UserPermissionItem): ScopeTuple {
  return [
    item.resource_server_identifier,
    item.permission_name,
    item.organization_id ?? "",
  ];
}

function compareTuples(a: ScopeTuple, b: ScopeTuple): number {
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? "";
    const y = b[i] ?? "";
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

function parseTupleCursor(raw: string): ScopeTuple | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      Array.isArray(parsed) &&
      parsed.length === 3 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string" &&
      typeof parsed[2] === "string"
    ) {
      return [parsed[0], parsed[1], parsed[2]];
    }
  } catch {
    // fall through
  }
  return null;
}

/**
 * Every assignment the user holds, across the tenant-level partition and all
 * organization partitions, ordered by (resource server, permission,
 * organization).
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
    byKey.set(JSON.stringify(scopeTuple(item)), item);
  }
  return [...byKey.values()].sort((a, b) =>
    compareTuples(scopeTuple(a), scopeTuple(b)),
  );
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
      const scope = organizationId ?? permission.organization_id ?? "";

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
        // Offset paging over the merged scopes, as the single-partition read
        // below does natively.
        if (params.page !== undefined || params.per_page !== undefined) {
          const perPage = params.per_page || 50;
          const start = (params.page || 0) * perPage;
          return items.slice(start, start + perPage).map(toUserPermission);
        }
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
        const decoded = params.from ? decodeCursor(params.from) : null;
        // A malformed cursor starts from the beginning, like the partition
        // reads below.
        const boundary = decoded ? parseTupleCursor(decoded.i) : null;
        const all = await listAllScopes(ctx, tenantId, userId);
        const remaining = boundary
          ? all.filter((item) => compareTuples(scopeTuple(item), boundary) > 0)
          : all;
        const page = remaining.slice(0, take);
        const last = page[page.length - 1];
        return {
          permissions: page.map(toUserPermission),
          next:
            remaining.length > take && last
              ? encodeCursor({ i: JSON.stringify(scopeTuple(last)) })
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
