import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getTestServer, teardownTestServer } from "./helpers/test-server";

describe("connections conditional update", () => {
  let data: Awaited<ReturnType<typeof getTestServer>>["data"];
  const tenantId = "tenantId";

  beforeEach(async () => {
    data = (await getTestServer()).data;
    await data.tenants.create({
      id: tenantId,
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });
  });

  afterEach(async () => {
    await teardownTestServer();
  });

  it("applies a conditional update only while the connection is unchanged", async () => {
    await data.connections.create(tenantId, {
      id: "con-1",
      name: "conn",
      strategy: "oidc",
      options: { client_id: "first" },
    });
    const read = await data.connections.get(tenantId, "con-1");
    expect(read?.updated_at).toBeTruthy();

    // Another write lands after the read, in the same millisecond.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(read!.updated_at!) });
    try {
      expect(
        await data.connections.update(tenantId, "con-1", {
          options: { client_id: "second" },
        }),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }

    expect(
      await data.connections.update(
        tenantId,
        "con-1",
        { options: { client_id: "stale" } },
        { updated_at: read!.updated_at! },
      ),
    ).toBe(false);
    const after = await data.connections.get(tenantId, "con-1");
    expect(after?.options.client_id).toBe("second");
    expect(after?.updated_at).not.toBe(read?.updated_at);

    expect(
      await data.connections.update(
        tenantId,
        "con-1",
        { options: { client_id: "third" } },
        { updated_at: after!.updated_at! },
      ),
    ).toBe(true);
    expect(
      (await data.connections.get(tenantId, "con-1"))?.options.client_id,
    ).toBe("third");
  });
});
