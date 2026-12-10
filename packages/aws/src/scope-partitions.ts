import { DynamoDBContext } from "./types";
import { userOrganizationKeys } from "./keys";
import { queryAllItems } from "./utils";

interface ScopedKeys {
  pk: (tenantId: string, userId: string, organizationId?: string) => string;
  gsi1pk: (tenantId: string, userId: string) => string;
  skPrefix: () => string;
}

/** Organization ids the user is currently a member of. */
async function listMemberOrganizationIds(
  ctx: DynamoDBContext,
  tenantId: string,
  userId: string,
): Promise<string[]> {
  const memberships = await queryAllItems<{ organization_id?: unknown }>(
    ctx,
    userOrganizationKeys.gsi1pk(tenantId, userId),
    { indexName: "GSI1", skPrefix: "USER_ORG#" },
  );
  const ids = new Set<string>();
  for (const membership of memberships) {
    if (
      typeof membership.organization_id === "string" &&
      membership.organization_id
    ) {
      ids.add(membership.organization_id);
    }
  }
  return [...ids];
}

/**
 * Every assignment item of one kind (user permissions or user roles) the user
 * holds, across all scopes. May contain the same assignment more than once;
 * callers dedupe by their scope tuple.
 *
 * Sources:
 * - GSI1, which indexes every scope under one partition per user. Items
 *   written before GSI1 attributes were added are not in it.
 * - The tenant-level partition, read directly so older tenant-level items
 *   still show up.
 * - The organization partition of every organization the user is a member
 *   of, read directly so older organization-scoped items still show up
 *   without a backfill. An older item in an organization the user has since
 *   left is only found once it is written again.
 */
export async function queryAllScopePartitions<T>(
  ctx: DynamoDBContext,
  tenantId: string,
  userId: string,
  keys: ScopedKeys,
): Promise<T[]> {
  const skPrefix = keys.skPrefix();
  const [indexed, tenantLevel, organizationIds] = await Promise.all([
    queryAllItems<T>(ctx, keys.gsi1pk(tenantId, userId), {
      indexName: "GSI1",
      skPrefix,
    }),
    queryAllItems<T>(ctx, keys.pk(tenantId, userId), { skPrefix }),
    listMemberOrganizationIds(ctx, tenantId, userId),
  ]);
  const organizationLevel = await Promise.all(
    organizationIds.map((organizationId) =>
      queryAllItems<T>(ctx, keys.pk(tenantId, userId, organizationId), {
        skPrefix,
      }),
    ),
  );
  return [...indexed, ...tenantLevel, ...organizationLevel.flat()];
}
