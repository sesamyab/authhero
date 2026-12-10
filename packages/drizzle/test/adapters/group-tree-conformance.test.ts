import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { defineGroupTreeConformance } from "../../../adapter-interfaces/test-utils/group-tree-conformance";
import { groupClosure, groupRoles, userGroups } from "../../src/schema/sqlite";
import { getTestServer } from "../helpers/test-server";

defineGroupTreeConformance({
  describe,
  it,
  expect,
  name: "drizzle",
  setup: async () => {
    const { data, db } = getTestServer();
    await data.tenants.create({ id: "t1", name: "Tenant 1" });
    await data.tenants.create({ id: "t2", name: "Tenant 2" });
    return {
      data,
      tenantId: "t1",
      otherTenantId: "t2",
      closure: async (tenantId) =>
        db
          .select({
            ancestor_id: groupClosure.ancestor_id,
            descendant_id: groupClosure.descendant_id,
            depth: groupClosure.depth,
          })
          .from(groupClosure)
          .where(eq(groupClosure.tenant_id, tenantId))
          .all(),
      dropSelfRow: async (tenantId, groupId) => {
        await db
          .delete(groupClosure)
          .where(
            and(
              eq(groupClosure.tenant_id, tenantId),
              eq(groupClosure.ancestor_id, groupId),
              eq(groupClosure.descendant_id, groupId),
            ),
          )
          .run();
      },
      links: async (tenantId) => {
        const members = await db
          .select({ group_id: userGroups.group_id })
          .from(userGroups)
          .where(eq(userGroups.tenant_id, tenantId))
          .all();
        const assignments = await db
          .select({ group_id: groupRoles.group_id })
          .from(groupRoles)
          .where(eq(groupRoles.tenant_id, tenantId))
          .all();
        return {
          user_groups: members.map((row) => row.group_id).sort(),
          group_roles: assignments.map((row) => row.group_id).sort(),
        };
      },
    };
  },
});
