import { describe, expect, it, vi } from "vitest";
import { testClient } from "hono/testing";
import { getTestServer } from "../../helpers/test-server";
import { CLASSIC_LOGIN_DEPRECATION_HEADER } from "../../../src/helpers/login-version";

describe("classic login deprecation (#1742)", () => {
  it("sets the Deprecation header on error responses without warning for an unvalidated tenant", async () => {
    const { universalApp, env } = await getTestServer();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const response = await testClient(
        universalApp,
        env,
      ).login.identifier.$get(
        { query: { state: "missing-state" } },
        { headers: { "tenant-id": "not-a-real-tenant" } },
      );

      expect(response.status).toBe(400);
      expect(response.headers.get("deprecation")).toBe(
        CLASSIC_LOGIN_DEPRECATION_HEADER,
      );
      expect(
        warn.mock.calls.some((call) =>
          String(call[0]).includes("not-a-real-tenant"),
        ),
      ).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });
});
