import { describe, expect, it } from "vitest";
import { defineGroupTreeConformance } from "../../adapter-interfaces/test-utils/group-tree-conformance";
import { getTestServer } from "./helpers/test-server";

const tenant = (id: string) => ({
  id,
  friendly_name: id,
  audience: "https://example.com",
  sender_email: "login@example.com",
  sender_name: "SenderName",
});

defineGroupTreeConformance({
  describe,
  it,
  expect,
  name: "kysely",
  setup: async () => {
    const { data, db } = await getTestServer();
    await data.tenants.create(tenant("tenantId"));
    await data.tenants.create(tenant("otherTenantId"));
    return {
      data,
      tenantId: "tenantId",
      otherTenantId: "otherTenantId",
      closure: async (tenantId) => {
        const rows = await db
          .selectFrom("group_closure")
          .select(["ancestor_id", "descendant_id", "depth"])
          .where("tenant_id", "=", tenantId)
          .execute();
        return rows.map((row) => ({ ...row, depth: Number(row.depth) }));
      },
      dropSelfRow: async (tenantId, groupId) => {
        await db
          .deleteFrom("group_closure")
          .where("tenant_id", "=", tenantId)
          .where("ancestor_id", "=", groupId)
          .where("descendant_id", "=", groupId)
          .execute();
      },
      links: async (tenantId) => {
        const groupIds = async (table: "user_groups" | "group_roles") =>
          (
            await db
              .selectFrom(table)
              .select("group_id")
              .where("tenant_id", "=", tenantId)
              .execute()
          )
            .map((row) => row.group_id)
            .sort();
        return {
          user_groups: await groupIds("user_groups"),
          group_roles: await groupIds("group_roles"),
        };
      },
    };
  },
});
