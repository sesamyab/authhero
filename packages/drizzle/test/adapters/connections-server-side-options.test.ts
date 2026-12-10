import { describe, it, expect, beforeEach } from "vitest";
import { getTestServer } from "../helpers/test-server";

describe("connection options for server-side connections", () => {
  let data: ReturnType<typeof getTestServer>["data"];
  const tenantId = "t1";

  beforeEach(async () => {
    data = getTestServer().data;
    await data.tenants.create({ id: tenantId, friendly_name: "Tenant 1" });
  });

  it("round-trips non_interactive and disable_self_service_change_password", async () => {
    await data.connections.create(tenantId, {
      id: "con-1",
      name: "server-users",
      strategy: "auth0",
      options: {
        non_interactive: true,
        disable_self_service_change_password: true,
      },
    });

    let read = await data.connections.get(tenantId, "con-1");
    expect(read?.options.non_interactive).toBe(true);
    expect(read?.options.disable_self_service_change_password).toBe(true);

    const { connections } = await data.connections.list(tenantId);
    expect(connections[0]?.options.non_interactive).toBe(true);

    await data.connections.update(tenantId, "con-1", {
      options: {
        non_interactive: false,
        disable_self_service_change_password: false,
      },
    });
    read = await data.connections.get(tenantId, "con-1");
    expect(read?.options.non_interactive).toBe(false);
    expect(read?.options.disable_self_service_change_password).toBe(false);
  });
});
