import { describe, expect, it } from "vitest";
import { getTestServer } from "./helpers/test-server";

// The admin sends `PATCH /api/v2/branding` with `{}` when only the theme
// changed. That must not fail, whether or not the tenant has a branding row.
async function setup() {
  const { data } = await getTestServer();
  await data.tenants.create({
    id: "tenantId",
    friendly_name: "Test Tenant",
    audience: "https://example.com",
    sender_email: "login@example.com",
    sender_name: "SenderName",
  });
  return data;
}

describe("branding set with no values (kysely)", () => {
  it("creates an empty row when the tenant has none", async () => {
    const data = await setup();
    await data.branding.set("tenantId", {});
    expect(await data.branding.get("tenantId")).not.toBeNull();
  });

  it("leaves an existing row unchanged", async () => {
    const data = await setup();
    await data.branding.set("tenantId", {
      logo_url: "https://example.com/logo.png",
      colors: { primary: "#123456" },
    });
    await data.branding.set("tenantId", {});
    const branding = await data.branding.get("tenantId");
    expect(branding?.logo_url).toBe("https://example.com/logo.png");
    expect(branding?.colors?.primary).toBe("#123456");
  });

  it("reports an insert that failed for another reason", async () => {
    const data = await setup();
    // No such tenant: the insert fails on the foreign key, not on a conflict.
    await expect(data.branding.set("missingTenant", {})).rejects.toThrow();
    expect(await data.branding.get("missingTenant")).toBeNull();
  });
});
