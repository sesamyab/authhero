import { describe, expect, it } from "vitest";
import { defineGroupsConformance } from "../../../adapter-interfaces/test-utils/groups-conformance";
import { getTestServer } from "../helpers/test-server";

defineGroupsConformance({
  describe,
  it,
  expect,
  name: "drizzle",
  setup: async () => {
    const { data } = getTestServer();
    await data.tenants.create({ id: "t1", name: "Tenant 1" });
    return { data, tenantId: "t1" };
  },
});
