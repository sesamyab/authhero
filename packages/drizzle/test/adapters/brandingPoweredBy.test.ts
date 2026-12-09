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
      powered_by_logo_url_dark: "/assets/brand/authhero-powered-by-dark.svg",
      powered_by_logo_link_url: "https://authhero.net",
    });
    const branding = await data.branding.get("tenantId");
    expect(branding?.powered_by_logo_url).toBe(
      "/assets/brand/authhero-powered-by.svg",
    );
    expect(branding?.powered_by_logo_url_dark).toBe(
      "/assets/brand/authhero-powered-by-dark.svg",
    );
    expect(branding?.powered_by_logo_link_url).toBe("https://authhero.net");
  });
});
