import { describe, expect, it } from "vitest";
import { getTestServer } from "../helpers/test-server";

describe("branding powered_by_logo_url (drizzle)", () => {
  it("round-trips the powered-by logo", async () => {
    const { data } = getTestServer();
    await data.tenants.create({
      id: "tenantId",
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });
    await data.branding.set("tenantId", {
      powered_by_logo_url: "/assets/brand/authhero-powered-by.svg",
    });
    expect((await data.branding.get("tenantId"))?.powered_by_logo_url).toBe(
      "/assets/brand/authhero-powered-by.svg",
    );
  });
});
