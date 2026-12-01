import { describe, it, expect } from "vitest";
import { getTestServer } from "./helpers/test-server";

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

describe("branding dark_mode_toggle (kysely)", () => {
  it("round-trips false and true", async () => {
    const data = await setup();
    await data.branding.set("tenantId", {
      dark_mode: "light",
      dark_mode_toggle: false,
    });
    let branding = await data.branding.get("tenantId");
    expect(branding?.dark_mode).toBe("light");
    expect(branding?.dark_mode_toggle).toBe(false);

    await data.branding.set("tenantId", { dark_mode_toggle: true });
    branding = await data.branding.get("tenantId");
    expect(branding?.dark_mode_toggle).toBe(true);
  });

  it("reads back unset when never set", async () => {
    const data = await setup();
    await data.branding.set("tenantId", { logo_url: "https://e.com/l.png" });

    const branding = await data.branding.get("tenantId");
    expect(branding?.logo_url).toBe("https://e.com/l.png");
    expect(branding?.dark_mode_toggle).toBeUndefined();
  });
});
