import { afterEach, describe, expect, it } from "vitest";
import { getTestServer, teardownTestServer } from "./helpers/test-server";

describe("resource servers", () => {
  afterEach(async () => {
    await teardownTestServer();
  });

  it("updates only a row that still has the expected updated_at", async () => {
    const { data } = await getTestServer();
    const { id, updated_at } = await data.resourceServers.create("tenantId", {
      name: "API",
      identifier: "urn:conditional",
      scopes: [],
    });
    const scopes = [{ value: "read:a", description: "A" }];

    expect(
      await data.resourceServers.update(
        "tenantId",
        id!,
        { scopes },
        { expected_updated_at: "2000-01-01T00:00:00.000Z" },
      ),
    ).toBe(false);
    expect((await data.resourceServers.get("tenantId", id!))?.scopes).toEqual(
      [],
    );

    expect(
      await data.resourceServers.update(
        "tenantId",
        id!,
        { scopes },
        { expected_updated_at: updated_at },
      ),
    ).toBe(true);
    expect((await data.resourceServers.get("tenantId", id!))?.scopes).toEqual(
      scopes,
    );
  });
});
