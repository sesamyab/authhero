import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { defineGroupTreeConformance } from "../../../adapter-interfaces/test-utils/group-tree-conformance";
import { groupClosure } from "../../src/schema/sqlite";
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
    };
  },
});
