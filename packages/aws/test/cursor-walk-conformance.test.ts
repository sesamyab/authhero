import { afterAll, afterEach, describe, expect, it } from "vitest";
import { defineCursorWalkConformance } from "../../adapter-interfaces/test-utils/cursor-walk-conformance";
import {
  getTestServer,
  clearTestData,
  teardownTestServer,
} from "./helpers/test-server";

// Clear rows between tests rather than recycling the dynalite server — the
// helper documents this as the reliable path.
afterEach(async () => {
  await clearTestData();
});

afterAll(async () => {
  await teardownTestServer();
});

defineCursorWalkConformance({
  describe,
  it,
  expect,
  name: "aws",
  // The aws adapter has no actions.
  skip: ["actions"],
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
