import { describe, expect, it } from "vitest";
import { getTestServer } from "./test-server";
import {
  auditLoginMigration,
  checkWidgetServed,
  setTenantLoginVersion,
} from "../../src/helpers/login-migration";

describe("login migration tooling", () => {
  it("audits a tenant on /u", async () => {
    const { env } = await getTestServer();
    const report = await auditLoginMigration(env.data, "tenantId");

    expect(report.tenant_version).toBe("1");
    expect(report.unmigrated).toBe(report.clients.length);
    expect(report.checks.map((c) => c.id)).toEqual(
      expect.arrayContaining(["tenant_setting", "theme", "terms_url"]),
    );
    expect(report.checks.find((c) => c.id === "tenant_setting")?.status).toBe(
      "warn",
    );
  });

  it("treats a tenant without a flag as on /u2", async () => {
    const { env } = await getTestServer();
    await env.data.tenants.update("tenantId", { flags: {} });
    const report = await auditLoginMigration(env.data, "tenantId");

    expect(report.tenant_version).toBeUndefined();
    expect(report.unmigrated).toBe(0);
    expect(report.checks.find((c) => c.id === "tenant_setting")?.status).toBe(
      "ok",
    );
  });

  it("flips a tenant, keeps other flags and client overrides, and rolls back", async () => {
    const { env } = await getTestServer();
    await env.data.tenants.update("tenantId", {
      flags: { enable_sso: true },
    });
    await env.data.clients.update("tenantId", "clientId", {
      client_metadata: { universal_login_version: "1" },
    });

    const dry = await setTenantLoginVersion(env.data, "tenantId", "2", {
      dryRun: true,
    });
    expect(dry.pinned).toEqual(["clientId"]);
    expect(
      (await env.data.tenants.get("tenantId"))?.flags?.universal_login_version,
    ).toBeUndefined();

    await setTenantLoginVersion(env.data, "tenantId", "2");
    let tenant = await env.data.tenants.get("tenantId");
    expect(tenant?.flags).toMatchObject({
      enable_sso: true,
      universal_login_version: "2",
    });
    const report = await auditLoginMigration(env.data, "tenantId");
    expect(report.clients.find((c) => c.client_id === "clientId")?.prefix).toBe(
      "/u",
    );
    expect(report.unmigrated).toBe(1);
    expect(
      (await env.data.clients.get("tenantId", "clientId"))?.client_metadata,
    ).toEqual({ universal_login_version: "1" });

    // `rollback` pins the tenant to "1": an unset flag means /u2.
    await setTenantLoginVersion(env.data, "tenantId", "1");
    tenant = await env.data.tenants.get("tenantId");
    expect(tenant?.flags?.universal_login_version).toBe("1");
    expect(tenant?.flags?.enable_sso).toBe(true);
  });

  it("locks the branding to light mode with the toggle hidden on flip", async () => {
    const { env } = await getTestServer();
    await env.data.branding.set("tenantId", {
      dark_mode: "auto",
      colors: { primary: "#ff0000" },
      logo_url: "https://example.com/logo.png",
    });

    const dry = await setTenantLoginVersion(env.data, "tenantId", "2", {
      dryRun: true,
    });
    expect(dry.branding).toEqual({
      from: { dark_mode: "auto", dark_mode_toggle: undefined },
      to: { dark_mode: "light", dark_mode_toggle: false },
    });
    expect((await env.data.branding.get("tenantId"))?.dark_mode).toBe("auto");

    await setTenantLoginVersion(env.data, "tenantId", "2");
    let branding = await env.data.branding.get("tenantId");
    expect(branding).toMatchObject({
      dark_mode: "light",
      dark_mode_toggle: false,
      colors: { primary: "#ff0000" },
      logo_url: "https://example.com/logo.png",
    });

    // Rollback leaves the branding alone.
    const rollback = await setTenantLoginVersion(
      env.data,
      "tenantId",
      undefined,
    );
    expect(rollback.branding).toBeUndefined();
    branding = await env.data.branding.get("tenantId");
    expect(branding).toMatchObject({
      dark_mode: "light",
      dark_mode_toggle: false,
    });
  });

  it("creates the branding on flip when the tenant has none", async () => {
    const { env } = await getTestServer();
    expect(await env.data.branding.get("tenantId")).toBeNull();

    await setTenantLoginVersion(env.data, "tenantId", "2");
    expect(await env.data.branding.get("tenantId")).toMatchObject({
      dark_mode: "light",
      dark_mode_toggle: false,
    });
  });
});

describe("checkWidgetServed", () => {
  const respond = (status: number, contentType?: string) => async () =>
    new Response("x", {
      status,
      headers: contentType ? { "content-type": contentType } : {},
    });

  it("accepts a JavaScript bundle", async () => {
    const check = await checkWidgetServed(
      "https://login.example.com",
      respond(200, "application/javascript; charset=utf-8") as typeof fetch,
    );
    expect(check.status).toBe("ok");
  });

  it("rejects an HTML fallback served with 200", async () => {
    const check = await checkWidgetServed(
      "https://login.example.com",
      respond(200, "text/html") as typeof fetch,
    );
    expect(check.status).toBe("warn");
  });

  it("rejects an error status", async () => {
    const check = await checkWidgetServed(
      "https://login.example.com",
      respond(404, "text/plain") as typeof fetch,
    );
    expect(check.status).toBe("warn");
  });
});
