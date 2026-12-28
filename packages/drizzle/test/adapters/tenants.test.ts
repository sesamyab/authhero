import { describe, it, expect, beforeEach } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { tenantInsertSchema } from "@authhero/adapter-interfaces";
import { getTestServer } from "../helpers/test-server";
import createAdapters from "../../src/adapters";
import { tenants as tenantsTable } from "../../src/schema/sqlite";

describe("tenants adapter", () => {
  let data: ReturnType<typeof getTestServer>["data"];

  beforeEach(() => {
    const server = getTestServer();
    data = server.data;
  });

  it("should create and get a tenant", async () => {
    const tenant = await data.tenants.create({
      id: "test-tenant",
      name: "Test Tenant",
      friendly_name: "Test",
    });

    expect(tenant.id).toBe("test-tenant");
    expect(tenant.name).toBe("Test Tenant");

    const fetched = await data.tenants.get("test-tenant");
    expect(fetched).not.toBeNull();
    expect(fetched!.id).toBe("test-tenant");
    expect(fetched!.name).toBe("Test Tenant");
  });

  it("answers 409 for an existing tenant id", async () => {
    await data.tenants.create({ id: "dup", friendly_name: "Dup" });
    await expect(
      data.tenants.create({ id: "dup", friendly_name: "Dup" }),
    ).rejects.toMatchObject({
      status: 409,
      message: "Tenant with ID 'dup' already exists",
    });
  });

  it("answers 409 for a conflict drizzle wrapped, as its D1 driver does", async () => {
    const error = new DrizzleQueryError(
      "insert into tenants",
      [],
      new Error(
        "D1_ERROR: UNIQUE constraint failed: tenants.id: SQLITE_CONSTRAINT",
      ),
    );
    const wrapped = createAdapters({
      insert: () => ({
        values: () => ({
          then: (_resolve: unknown, reject: (reason: unknown) => void) =>
            reject(error),
        }),
      }),
    } as never);
    await expect(
      wrapped.tenants.create({ id: "dup", friendly_name: "Dup" }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("should list tenants", async () => {
    await data.tenants.create({ id: "t1", name: "Tenant 1" });
    await data.tenants.create({ id: "t2", name: "Tenant 2" });

    const result = await data.tenants.list();
    expect(result.tenants.length).toBe(2);
  });

  it("should apply the q filter to totals", async () => {
    await data.tenants.create({
      id: "t1",
      name: "Tenant 1",
      friendly_name: "Acme",
    });
    await data.tenants.create({
      id: "t2",
      name: "Tenant 2",
      friendly_name: "Acme Corp",
    });
    await data.tenants.create({
      id: "t3",
      name: "Tenant 3",
      friendly_name: "Other",
    });

    const freeText = await data.tenants.list({
      page: 0,
      per_page: 1,
      include_totals: true,
      q: "Acme",
    });
    expect(freeText.tenants.length).toBe(1);
    expect(freeText.totals?.length).toBe(2);

    const excludeId = await data.tenants.list({
      page: 0,
      per_page: 10,
      include_totals: true,
      q: "-id:t3",
    });
    expect(excludeId.tenants.map((t) => t.id).sort()).toEqual(["t1", "t2"]);
    expect(excludeId.totals?.length).toBe(2);
  });

  it("should match q against id and friendly_name", async () => {
    await data.tenants.create({
      id: "acme-prod",
      name: "Acme Prod",
      friendly_name: "Acme",
    });
    await data.tenants.create({
      id: "other",
      name: "Other",
      friendly_name: "Other",
    });

    for (const q of ["acme-prod", "prod", "Acme", "ACME-PROD"]) {
      const res = await data.tenants.list({ q });
      expect(res.tenants.map((t) => t.id)).toEqual(["acme-prod"]);
    }
  });

  it("should update a tenant", async () => {
    await data.tenants.create({ id: "t1", name: "Original" });
    await data.tenants.update("t1", { name: "Updated" });

    const fetched = await data.tenants.get("t1");
    expect(fetched!.name).toBe("Updated");
  });

  it("should remove a tenant", async () => {
    await data.tenants.create({ id: "t1", name: "To Delete" });
    const removed = await data.tenants.remove("t1");
    expect(removed).toBe(true);

    const fetched = await data.tenants.get("t1");
    expect(fetched).toBeNull();
  });

  it("should handle JSON fields", async () => {
    await data.tenants.create({
      id: "t1",
      name: "JSON Test",
      flags: { enable_client_connections: true },
      enabled_locales: ["en", "sv"],
    });

    const fetched = await data.tenants.get("t1");
    expect(fetched!.flags).toEqual({ enable_client_connections: true });
    expect(fetched!.enabled_locales).toEqual(["en", "sv"]);
  });

  it("round-trips reject_unknown_user_connections on create and update", async () => {
    await data.tenants.create({
      id: "t1",
      name: "Flags",
      flags: { reject_unknown_user_connections: true, enable_sso: true },
    });
    expect((await data.tenants.get("t1"))!.flags).toEqual({
      reject_unknown_user_connections: true,
      enable_sso: true,
    });

    await data.tenants.update("t1", {
      flags: { reject_unknown_user_connections: false, enable_sso: true },
    });
    expect((await data.tenants.get("t1"))!.flags).toEqual({
      reject_unknown_user_connections: false,
      enable_sso: true,
    });
  });

  it("round-trips attack_protection on create and update", async () => {
    const created = {
      suspicious_ip_throttling: {
        enabled: true,
        shields: ["block" as const],
        allowlist: ["192.0.2.1"],
        stage: { "pre-login": { max_attempts: 50, rate: 864000 } },
      },
    };
    await data.tenants.create({
      id: "t1",
      friendly_name: "Attack protection",
      attack_protection: created,
    });
    expect((await data.tenants.get("t1"))!.attack_protection).toEqual(created);

    const updated = {
      suspicious_ip_throttling: { enabled: false },
      brute_force_protection: { enabled: true, max_attempts: 5 },
    };
    await data.tenants.update("t1", { attack_protection: updated });
    expect((await data.tenants.get("t1"))!.attack_protection).toEqual(updated);

    const { tenants } = await data.tenants.list();
    expect(tenants[0]!.attack_protection).toEqual(updated);
  });

  it("round-trips mfa on create and update", async () => {
    const factors = {
      sms: true,
      otp: true,
      email: false,
      push_notification: false,
      webauthn_roaming: false,
      webauthn_platform: false,
      recovery_code: false,
      duo: false,
    };
    const created = {
      policy: "always" as const,
      factors,
      sms_provider: { provider: "twilio" as const },
      twilio: { sid: "test-sid", auth_token: "test-token" },
    };
    await data.tenants.create({
      id: "t1",
      friendly_name: "MFA",
      mfa: created,
    });
    expect((await data.tenants.get("t1"))!.mfa).toEqual(created);

    const updated = {
      policy: "never" as const,
      factors: { ...factors, sms: false },
    };
    await data.tenants.update("t1", { mfa: updated });
    expect((await data.tenants.get("t1"))!.mfa).toEqual(updated);

    const { tenants } = await data.tenants.list();
    expect(tenants[0]!.mfa).toEqual(updated);
  });

  it("sets and clears management_api_rate_limit", async () => {
    await data.tenants.create({
      id: "t1",
      friendly_name: "Rate limit",
      management_api_rate_limit: "standard",
    });
    const stored = async () =>
      (await data.tenants.get("t1"))!.management_api_rate_limit;
    expect(await stored()).toBe("standard");

    await data.tenants.update("t1", { friendly_name: "Renamed" });
    expect(await stored()).toBe("standard");

    await data.tenants.update("t1", { management_api_rate_limit: null });
    expect(await stored()).toBeUndefined();
  });

  it("clears provisioning_error with an explicit null only", async () => {
    await data.tenants.create({ id: "t1", friendly_name: "Provisioned" });
    await data.tenants.update("t1", {
      provisioning_state: "failed",
      provisioning_error: "upload failed",
    });
    const stored = async () =>
      (await data.tenants.get("t1"))!.provisioning_error;

    await data.tenants.update("t1", { provisioning_error: undefined });
    expect(await stored()).toBe("upload failed");

    await data.tenants.update("t1", {
      provisioning_state: "ready",
      provisioning_error: null,
    });
    expect(await stored()).toBeUndefined();
  });

  it("has a column for every tenant setting", () => {
    const columns = Object.keys(getTableColumns(tenantsTable));
    const missing = Object.keys(tenantInsertSchema.shape).filter(
      (key) => !columns.includes(key),
    );
    // drizzle ignores values without a column, so a missing one is lost
    // silently on write.
    expect(missing).toEqual([]);
  });

  it("should handle transactions", async () => {
    await data.tenants.create({ id: "t1", name: "Transaction Test" });

    try {
      await data.transaction(async (trx) => {
        await trx.tenants.update("t1", { name: "In Transaction" });
        throw new Error("Rollback");
      });
    } catch {
      // Expected
    }

    const fetched = await data.tenants.get("t1");
    expect(fetched!.name).toBe("Transaction Test");
  });
});
