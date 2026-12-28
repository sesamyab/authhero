import { describe, expect, it } from "vitest";
import { defineCursorWalkConformance } from "../../adapter-interfaces/test-utils/cursor-walk-conformance";
import { getTestServer } from "./helpers/test-server";

defineCursorWalkConformance({
  describe,
  it,
  expect,
  name: "kysely",
  setup: async () => {
    const { data } = await getTestServer();
    await data.tenants.create({
      id: "tenantId",
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });
    return { data, tenantId: "tenantId" };
  },
});
