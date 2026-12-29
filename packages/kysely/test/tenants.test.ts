import { describe, it, expect } from "vitest";
import { getTestServer } from "./helpers/test-server";

describe("tenants list q", () => {
  it("matches q against id and friendly_name", async () => {
    const { data } = await getTestServer();
    await data.tenants.create({ id: "acme-prod", friendly_name: "Acme" });
    await data.tenants.create({ id: "other", friendly_name: "Other" });

    for (const q of ["acme-prod", "prod", "Acme"]) {
      const res = await data.tenants.list({ q });
      expect(res.tenants.map((t) => t.id)).toEqual(["acme-prod"]);
    }
  });
});

describe("tenant flags", () => {
  it("round-trips reject_unknown_user_connections on create and update", async () => {
    const { data } = await getTestServer();
    await data.tenants.create({
      id: "acme",
      friendly_name: "Acme",
      flags: { reject_unknown_user_connections: true, enable_sso: true },
    });
    expect((await data.tenants.get("acme"))?.flags).toEqual({
      reject_unknown_user_connections: true,
      enable_sso: true,
    });

    await data.tenants.update("acme", {
      flags: { reject_unknown_user_connections: false, enable_sso: true },
    });
    expect((await data.tenants.get("acme"))?.flags).toEqual({
      reject_unknown_user_connections: false,
      enable_sso: true,
    });
  });
});

describe("tenants update", () => {
  it("clears sender_email with an explicit null", async () => {
    const { data } = await getTestServer();
    await data.tenants.create({
      id: "acme",
      friendly_name: "Acme",
      sender_email: "no-reply@example.com",
    });

    await data.tenants.update("acme", { sender_email: null });

    const tenant = await data.tenants.get("acme");
    expect(tenant?.sender_email ?? null).toBeNull();
  });

  it("clears provisioning_error with an explicit null only", async () => {
    const { data } = await getTestServer();
    await data.tenants.create({ id: "acme", friendly_name: "Acme" });
    await data.tenants.update("acme", {
      provisioning_state: "failed",
      provisioning_error: "upload failed",
    });
    const stored = async () =>
      (await data.tenants.get("acme"))!.provisioning_error;

    await data.tenants.update("acme", { provisioning_error: undefined });
    expect(await stored()).toBe("upload failed");

    await data.tenants.update("acme", {
      provisioning_state: "ready",
      provisioning_error: null,
    });
    expect(await stored()).toBeUndefined();
  });
});
