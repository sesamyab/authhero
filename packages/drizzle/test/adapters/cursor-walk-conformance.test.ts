import { describe, expect, it } from "vitest";
import { defineCursorWalkConformance } from "../../../adapter-interfaces/test-utils/cursor-walk-conformance";
import { getTestServer } from "../helpers/test-server";

defineCursorWalkConformance({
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
