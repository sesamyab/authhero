import { describe, it, expect, beforeEach, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import createAdapters from "@authhero/kysely-adapter";
import {
  setupMultiTenancy,
  createTenantsOpenAPIRouter,
  MultiTenancyConfig,
  MultiTenancyHooks,
} from "../src/index";
import { isExternalDependency } from "../build-externals";
import { createMigratedDb } from "./helpers/migrated-db";

const controlPlaneTenantId = "control_plane";

type TestUser = {
  sub: string;
  tenant_id: string;
  scope?: string;
  permissions?: string[];
  org_id?: string;
};

type AppOptions = {
  hooks: MultiTenancyHooks;
  config: MultiTenancyConfig;
  /** Variables set on the request context, simulating the auth middleware. */
  user?: TestUser;
  org_name?: string;
  organization_id?: string;
  /** The tenant the request is for. @default the control plane */
  tenant_id?: string;
};

/**
 * Builds a host Hono app that mounts the tenants router and translates errors
 * the way a real host app does: `instanceof HTTPException` keeps the intended
 * status, everything else becomes a generic 500. This is the exact check that
 * silently fails when a second copy of Hono is bundled into the package — a
 * thrown 403 would not be an instance of the host's HTTPException and would
 * leak out as a 500.
 */
function createHostApp(options: AppOptions) {
  const app = new Hono<{
    Bindings: { data: ReturnType<typeof createAdapters> };
    Variables: Record<string, unknown>;
  }>();

  app.use("*", async (c, next) => {
    c.set("tenant_id", options.tenant_id ?? controlPlaneTenantId);
    if (options.user) c.set("user", options.user);
    if (options.org_name) c.set("org_name", options.org_name);
    if (options.organization_id) {
      c.set("organization_id", options.organization_id);
    }
    await next();
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json({ message: err.message }, err.status);
    }
    return c.json({ message: "server error" }, 500);
  });

  app.route(
    "/management/tenants",
    createTenantsOpenAPIRouter(options.config, options.hooks),
  );

  return app;
}

describe("tenants routes authorization", () => {
  let adapters: ReturnType<typeof createAdapters>;
  let env: { data: ReturnType<typeof createAdapters> };

  const accessControlConfig: MultiTenancyConfig = {
    accessControl: {
      controlPlaneTenantId,
      requireOrganizationMatch: true,
    },
  };

  beforeEach(async () => {
    const db = await createMigratedDb();
    adapters = createAdapters(db);
    env = { data: adapters };

    await adapters.tenants.create({
      id: controlPlaneTenantId,
      friendly_name: "Control Plane",
      audience: "https://example.com",
      sender_email: "admin@example.com",
      sender_name: "Control Plane",
    });
  });

  async function createChildTenant(id: string) {
    await adapters.tenants.create({
      id,
      friendly_name: id,
      audience: `https://${id}.example.com`,
      sender_email: `admin@${id}.example.com`,
      sender_name: id,
    });
  }

  it("returns 403 (not 500) when the caller is denied access to a tenant", async () => {
    await createChildTenant("orphan-tenant");

    const { hooks } = setupMultiTenancy(accessControlConfig);

    // Authenticated, but no org claim, no membership and no admin scope.
    const app = createHostApp({
      config: accessControlConfig,
      hooks,
      user: { sub: "auth0|nobody", tenant_id: controlPlaneTenantId },
    });

    const response = await app.request(
      "/management/tenants/orphan-tenant",
      { method: "DELETE" },
      env,
    );

    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body.message).toBe("Access denied to this tenant");

    // The tenant must still exist — a denied delete must not remove anything.
    expect(await adapters.tenants.get("orphan-tenant")).not.toBeNull();
  });

  it("lets a control-plane admin with delete:tenants delete any tenant", async () => {
    await createChildTenant("any-tenant");

    const { hooks } = setupMultiTenancy(accessControlConfig);

    // Super-admin token: scoped to the control plane, no org claim, carrying
    // the delete:tenants scope. It is not a member of any tenant organization.
    const app = createHostApp({
      config: accessControlConfig,
      hooks,
      user: {
        sub: "auth0|super-admin",
        tenant_id: controlPlaneTenantId,
        scope: "read:tenants delete:tenants",
      },
    });

    const response = await app.request(
      "/management/tenants/any-tenant",
      { method: "DELETE" },
      env,
    );

    expect(response.status).toBe(204);
    expect(await adapters.tenants.get("any-tenant")).toBeNull();
  });

  it("does not let an org-scoped token delete a different tenant via the scope", async () => {
    await createChildTenant("other-tenant");

    const { hooks } = setupMultiTenancy(accessControlConfig);

    // The token carries delete:tenants but is scoped to organization
    // "own-tenant" — it must not be able to delete "other-tenant".
    const app = createHostApp({
      config: accessControlConfig,
      hooks,
      user: {
        sub: "auth0|org-admin",
        tenant_id: controlPlaneTenantId,
        scope: "delete:tenants",
        org_id: "org_own",
      },
      org_name: "own-tenant",
    });

    const response = await app.request(
      "/management/tenants/other-tenant",
      { method: "DELETE" },
      env,
    );

    expect(response.status).toBe(403);
    expect(await adapters.tenants.get("other-tenant")).not.toBeNull();
  });

  it("does not give an org_name-only token the full tenant list through admin:organizations", async () => {
    await createChildTenant("acme");
    await createChildTenant("globex");

    const { hooks } = setupMultiTenancy(accessControlConfig);
    const app = createHostApp({
      config: accessControlConfig,
      hooks,
      user: {
        sub: "auth0|acme-admin",
        tenant_id: controlPlaneTenantId,
        permissions: ["admin:organizations", "read:tenants"],
      },
      org_name: "acme",
    });

    const response = await app.request("/management/tenants", {}, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { tenants: { id: string }[] };
    expect(body.tenants.map((t) => t.id)).not.toContain("globex");
  });

  it("lets an org_id-only token delete its own tenant", async () => {
    await createChildTenant("acme");

    const { hooks } = setupMultiTenancy(accessControlConfig);

    // The authentication middleware resolves an org_id-only token's organization
    // name and hands it to the router as org_name.
    const app = createHostApp({
      config: accessControlConfig,
      hooks,
      user: {
        sub: "auth0|acme-admin",
        tenant_id: controlPlaneTenantId,
        scope: "delete:tenants",
        org_id: "org_acme",
      },
      org_name: "acme",
    });

    const response = await app.request(
      "/management/tenants/acme",
      { method: "DELETE" },
      env,
    );

    expect(response.status).toBe(204);
    expect(await adapters.tenants.get("acme")).toBeNull();
  });

  it("does not let an org-scoped token delete a tenant whose organization the user merely belongs to", async () => {
    await createChildTenant("globex");
    const org = await adapters.organizations.create(controlPlaneTenantId, {
      name: "globex",
      display_name: "globex",
    });
    await adapters.users.create(controlPlaneTenantId, {
      user_id: "auth0|both",
      email: "both@example.com",
      email_verified: true,
      provider: "auth0",
      connection: "Username-Password-Authentication",
      is_social: false,
    });
    await adapters.userOrganizations.create(controlPlaneTenantId, {
      user_id: "auth0|both",
      organization_id: org.id,
    });

    const { hooks } = setupMultiTenancy(accessControlConfig);

    // Minted for organization "acme"; the user is also a member of "globex".
    const app = createHostApp({
      config: accessControlConfig,
      hooks,
      user: {
        sub: "auth0|both",
        tenant_id: controlPlaneTenantId,
        scope: "delete:tenants",
        org_id: "org_acme",
      },
      org_name: "acme",
    });

    const response = await app.request(
      "/management/tenants/globex",
      { method: "DELETE" },
      env,
    );

    expect(response.status).toBe(403);
    expect(await adapters.tenants.get("globex")).not.toBeNull();
  });

  describe("access:all_organizations grants no tenant-admin rights (#1437)", () => {
    // Global control-plane token (no org claim) carrying the org-access
    // permission, as a support user in the publisher portal would hold.
    const supportUser: TestUser = {
      sub: "auth0|support",
      tenant_id: controlPlaneTenantId,
      scope: "read:tenants",
      permissions: ["access:all_organizations"],
    };

    it("cannot delete a tenant it is not a member of", async () => {
      await createChildTenant("publisher-tenant");
      const { hooks } = setupMultiTenancy(accessControlConfig);
      const app = createHostApp({
        config: accessControlConfig,
        hooks,
        user: supportUser,
      });

      const response = await app.request(
        "/management/tenants/publisher-tenant",
        { method: "DELETE" },
        env,
      );

      expect(response.status).toBe(403);
      expect(await adapters.tenants.get("publisher-tenant")).not.toBeNull();
    });

    it("does not list every tenant", async () => {
      await createChildTenant("publisher-tenant");
      const { hooks } = setupMultiTenancy(accessControlConfig);
      const app = createHostApp({
        config: accessControlConfig,
        hooks,
        user: supportUser,
      });

      const response = await app.request("/management/tenants", {}, env);

      expect(response.status).toBe(200);
      const body = (await response.json()) as { tenants: { id: string }[] };
      expect(body.tenants.map((t) => t.id)).not.toContain("publisher-tenant");
    });
  });

  it("makes a tenant created via the API deletable by its creator", async () => {
    const creatorId = "auth0|creator";

    // The creator exists on the control plane (gets added to the new tenant's
    // organization by the provisioning hook).
    await adapters.users.create(controlPlaneTenantId, {
      user_id: creatorId,
      email: "creator@example.com",
      email_verified: true,
      connection: "Username-Password-Authentication",
      provider: "auth0",
      is_social: false,
      login_count: 0,
    });

    // Provisioning hooks create the control-plane organization for the tenant
    // and add the creator as a member — keeping create and delete symmetric.
    const config: MultiTenancyConfig = {
      accessControl: {
        controlPlaneTenantId,
        requireOrganizationMatch: true,
        addCreatorToOrganization: true,
      },
    };
    const { hooks } = setupMultiTenancy(config);

    const creator: TestUser = {
      sub: creatorId,
      tenant_id: controlPlaneTenantId,
    };

    const app = createHostApp({ config, hooks, user: creator });

    const createResponse = await app.request(
      "/management/tenants",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "created-tenant",
          friendly_name: "Created Tenant",
          audience: "https://created-tenant.example.com",
          sender_email: "admin@created-tenant.example.com",
          sender_name: "Created Tenant",
        }),
      },
      env,
    );
    expect(createResponse.status).toBe(201);

    // The creator deletes the tenant they just created. They have no org_name
    // claim, so this exercises the org-membership fallback.
    const deleteResponse = await app.request(
      "/management/tenants/created-tenant",
      { method: "DELETE" },
      env,
    );

    expect(deleteResponse.status).toBe(204);
    expect(await adapters.tenants.get("created-tenant")).toBeNull();
  });

  it("ignores config_sync_* fields on create", async () => {
    const config: MultiTenancyConfig = {
      accessControl: { controlPlaneTenantId, requireOrganizationMatch: true },
    };
    const { hooks } = setupMultiTenancy(config);
    const app = createHostApp({
      config,
      hooks,
      user: { sub: "auth0|creator", tenant_id: controlPlaneTenantId },
    });

    const response = await app.request(
      "/management/tenants",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "forged-tenant",
          friendly_name: "Forged",
          audience: "https://forged.example.com",
          sender_email: "admin@forged.example.com",
          sender_name: "Forged",
          config_sync_hash: "forged",
          config_synced_at: "2000-01-01T00:00:00.000Z",
        }),
      },
      env,
    );

    expect(response.status).toBe(201);
    const tenant = (await adapters.tenants.get("forged-tenant"))!;
    expect(tenant.config_sync_hash).toBeUndefined();
    expect(tenant.config_synced_at).toBeUndefined();
  });
});

describe("tenant settings: default_client_id validation", () => {
  let adapters: ReturnType<typeof createAdapters>;
  let env: { data: ReturnType<typeof createAdapters> };

  const config: MultiTenancyConfig = {
    accessControl: {
      controlPlaneTenantId,
      requireOrganizationMatch: true,
    },
  };

  beforeEach(async () => {
    const db = await createMigratedDb();
    adapters = createAdapters(db);
    env = { data: adapters };

    await adapters.tenants.create({
      id: controlPlaneTenantId,
      friendly_name: "Control Plane",
      audience: "https://example.com",
      sender_email: "admin@example.com",
      sender_name: "Control Plane",
    });
  });

  function settingsApp() {
    const { hooks } = setupMultiTenancy(config);
    return createHostApp({
      config,
      hooks,
      user: {
        sub: "auth0|admin",
        tenant_id: controlPlaneTenantId,
        scope: "update:tenants",
      },
    });
  }

  async function patchSettings(
    app: ReturnType<typeof settingsApp>,
    body: unknown,
  ) {
    return app.request(
      "/management/tenants/settings",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    );
  }

  it("rejects a default_client_id that does not exist", async () => {
    const app = settingsApp();

    const response = await patchSettings(app, {
      default_client_id: "does-not-exist",
    });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.message).toContain("does-not-exist");
    expect(
      (await adapters.tenants.get(controlPlaneTenantId))!.default_client_id,
    ).toBeFalsy();
  });

  it("rejects a non-interactive (M2M) client as the default", async () => {
    await adapters.clients.create(controlPlaneTenantId, {
      client_id: "m2m",
      client_secret: "s",
      name: "M2M",
      app_type: "non_interactive",
      grant_types: ["client_credentials"],
    });
    const app = settingsApp();

    const response = await patchSettings(app, { default_client_id: "m2m" });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.message).toContain("interactive");
    expect(
      (await adapters.tenants.get(controlPlaneTenantId))!.default_client_id,
    ).toBeFalsy();
  });

  function settingsAppAs(user: TestUser) {
    const { hooks } = setupMultiTenancy(config);
    return createHostApp({ config, hooks, user });
  }

  it("lets a control-plane token switch the mode, and back", async () => {
    const app = settingsApp();

    const flip = await patchSettings(app, { config_sync: "synced" });
    expect(flip.status).toBe(200);
    expect(
      (await adapters.tenants.get(controlPlaneTenantId))!.config_sync,
    ).toBe("synced");

    const back = await patchSettings(app, { config_sync: "inherit-on-read" });
    expect(back.status).toBe(200);
    expect(
      (await adapters.tenants.get(controlPlaneTenantId))!.config_sync,
    ).toBe("inherit-on-read");
  });

  it("leaves deployment_type and provisioning_state alone when the body omits them", async () => {
    await adapters.tenants.update(controlPlaneTenantId, {
      deployment_type: "wfp",
      provisioning_state: "pending",
    });

    const response = await patchSettings(settingsApp(), {
      config_sync: "synced",
    });

    expect(response.status).toBe(200);
    const stored = await adapters.tenants.get(controlPlaneTenantId);
    expect(stored!.config_sync).toBe("synced");
    expect(stored!.deployment_type).toBe("wfp");
    expect(stored!.provisioning_state).toBe("pending");
  });

  it("keeps the MFA settings the body omits when it patches one factor", async () => {
    await adapters.tenants.update(controlPlaneTenantId, {
      mfa: { policy: "always", factors: { sms: false, otp: true } },
    });

    const response = await patchSettings(settingsApp(), {
      mfa: { factors: { sms: true } },
    });

    expect(response.status).toBe(200);
    const stored = await adapters.tenants.get(controlPlaneTenantId);
    expect(stored!.mfa?.policy).toBe("always");
    expect(stored!.mfa?.factors?.sms).toBe(true);
    expect(stored!.mfa?.factors?.otp).toBe(true);
  });

  it("tells the runtime to forget the remembered mode when it changes", async () => {
    const forget = vi.fn();
    const watched = { ...config, onConfigSyncChange: forget };
    const { hooks } = setupMultiTenancy(watched);
    const app = createHostApp({
      config: watched,
      hooks,
      user: {
        sub: "auth0|admin",
        tenant_id: controlPlaneTenantId,
        scope: "update:tenants",
      },
    });

    // Not a mode change: nothing to forget.
    await patchSettings(app, { friendly_name: "Renamed" });
    expect(forget).not.toHaveBeenCalled();

    await patchSettings(app, { config_sync: "synced" });
    expect(forget).toHaveBeenCalledWith(controlPlaneTenantId);
  });

  describe("computed fields on the settings", () => {
    const getSettings = async (app: ReturnType<typeof settingsApp>) =>
      (
        await app.request(
          "/management/tenants/settings",
          { method: "GET" },
          env,
        )
      ).json();

    const createTenant = (id: string, parent?: string) =>
      adapters.tenants.create({
        id,
        friendly_name: id,
        audience: "https://example.com",
        sender_email: "admin@example.com",
        sender_name: id,
        ...(parent ? { parent_tenant_id: parent } : {}),
      });

    const as = (tenantId: string) => {
      const { hooks } = setupMultiTenancy(config);
      return createHostApp({
        config,
        hooks,
        tenant_id: tenantId,
        user: {
          sub: "auth0|admin",
          tenant_id: controlPlaneTenantId,
          scope: "read:tenants",
        },
      });
    };

    it("marks the control plane, which has no children while it is alone", async () => {
      expect(await getSettings(as(controlPlaneTenantId))).toMatchObject({
        is_control_plane: true,
        has_children: false,
      });
    });

    it("gives the control plane children as soon as another tenant exists", async () => {
      await createTenant("solo");

      expect(await getSettings(as(controlPlaneTenantId))).toMatchObject({
        has_children: true,
      });
      expect(await getSettings(as("solo"))).toMatchObject({
        is_control_plane: false,
        has_children: false,
      });
    });

    it("gives a tenant children only when another tenant names it as parent", async () => {
      await createTenant("partner");
      await createTenant("leaf", "partner");
      await createTenant("other");

      expect(await getSettings(as("partner"))).toMatchObject({
        has_children: true,
      });
      expect(await getSettings(as("leaf"))).toMatchObject({
        has_children: false,
      });
      expect(await getSettings(as("other"))).toMatchObject({
        has_children: false,
      });
    });

    it("matches a parent id with spaces or query syntax literally", async () => {
      await createTenant("odd partner OR other");
      await createTenant("leaf", "odd partner OR other");
      await createTenant("other");

      expect(await getSettings(as("odd partner OR other"))).toMatchObject({
        has_children: true,
      });
      expect(await getSettings(as("other"))).toMatchObject({
        has_children: false,
      });
    });

    it("carries them on the updated settings too", async () => {
      await createTenant("solo");

      const response = await patchSettings(settingsApp(), {
        friendly_name: "Renamed",
      });

      expect(await response.json()).toMatchObject({
        is_control_plane: true,
        has_children: true,
      });
    });
  });

  it("rejects a mode change from a token that is not the control plane's", async () => {
    const app = settingsAppAs({
      sub: "auth0|child-admin",
      tenant_id: "child",
      scope: "update:tenants",
    });

    const response = await patchSettings(app, { config_sync: "synced" });

    expect(response.status).toBe(403);
    expect(
      (await adapters.tenants.get(controlPlaneTenantId))!.config_sync,
    ).toBeUndefined();
  });

  describe("the rate limit tier", () => {
    const stored = async (id = controlPlaneTenantId) =>
      (await adapters.tenants.get(id))!.management_api_rate_limit;
    const childAdmin: TestUser = {
      sub: "auth0|child-admin",
      tenant_id: "child",
      scope: "update:tenants",
    };

    beforeEach(async () => {
      await adapters.tenants.update(controlPlaneTenantId, {
        management_api_rate_limit: "standard",
      });
    });

    it("cannot be changed or cleared by another token", async () => {
      const app = settingsAppAs(childAdmin);
      for (const management_api_rate_limit of ["high", null]) {
        const response = await patchSettings(app, {
          management_api_rate_limit,
        });
        expect(response.status).toBe(403);
      }
      expect(await stored()).toBe("standard");

      // Unchanged, as in the whole record the admin UI sends.
      const response = await patchSettings(app, {
        management_api_rate_limit: "standard",
      });
      expect(response.status).toBe(200);
    });

    it("can be changed by the control plane", async () => {
      const response = await patchSettings(settingsApp(), {
        management_api_rate_limit: "high",
      });
      expect(response.status).toBe(200);
      expect(await stored()).toBe("high");
    });

    it("can be chosen on create by an operator only", async () => {
      const create = (user: TestUser, id: string, tier: string | null) =>
        settingsAppAs(user).request(
          "/management/tenants",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id,
              friendly_name: id,
              management_api_rate_limit: tier,
            }),
          },
          env,
        );
      // A self-service creator's token is from the control plane too.
      const creator: TestUser = {
        sub: "auth0|creator",
        tenant_id: controlPlaneTenantId,
        scope: "create:tenants",
      };
      expect((await create(creator, "own-tier", "high")).status).toBe(403);
      expect((await create(creator, "no-tier", null)).status).toBe(403);
      expect(await adapters.tenants.get("own-tier")).toBeNull();

      const operator = { ...creator, scope: "create:tenants delete:tenants" };
      expect((await create(operator, "by-operator", "high")).status).toBe(201);
      expect(await stored("by-operator")).toBe("high");
    });
  });

  describe("choosing a parent", () => {
    const childAdmin: TestUser = {
      sub: "auth0|child-admin",
      tenant_id: "child",
      scope: "update:tenants create:tenants",
    };

    beforeEach(async () => {
      await adapters.tenants.create({
        id: "partner",
        friendly_name: "partner",
        audience: "https://partner.example.com",
        sender_email: "admin@partner.example.com",
        sender_name: "partner",
      });
    });

    it("lets a control-plane token attach a parent", async () => {
      const response = await patchSettings(settingsApp(), {
        parent_tenant_id: "partner",
      });
      expect(response.status).toBe(200);
      expect(
        (await adapters.tenants.get(controlPlaneTenantId))!.parent_tenant_id,
      ).toBe("partner");
    });

    it("rejects another token attaching or changing a parent", async () => {
      const response = await patchSettings(settingsAppAs(childAdmin), {
        parent_tenant_id: "partner",
      });
      expect(response.status).toBe(403);
      expect(
        (await adapters.tenants.get(controlPlaneTenantId))!.parent_tenant_id,
      ).toBeFalsy();
    });

    it("accepts an unchanged parent from the whole record the admin UI sends", async () => {
      await adapters.tenants.update(controlPlaneTenantId, {
        parent_tenant_id: "partner",
      });
      const response = await patchSettings(settingsAppAs(childAdmin), {
        parent_tenant_id: "partner",
      });
      expect(response.status).toBe(200);
    });

    it("rejects creating a tenant under a parent from another token", async () => {
      const response = await settingsAppAs(childAdmin).request(
        "/management/tenants",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: "grandchild",
            friendly_name: "grandchild",
            audience: "https://grandchild.example.com",
            sender_email: "admin@grandchild.example.com",
            sender_name: "grandchild",
            parent_tenant_id: "partner",
          }),
        },
      );
      expect(response.status).toBe(403);
    });
  });

  async function createTenantAs(user: TestUser, id: string) {
    const app = settingsAppAs(user);
    return app.request(
      "/management/tenants",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          friendly_name: id,
          audience: `https://${id}.example.com`,
          sender_email: `admin@${id}.example.com`,
          sender_name: id,
          config_sync: "synced",
        }),
      },
      env,
    );
  }

  describe("tenant ids that differ only in letter case", () => {
    const member: TestUser = { sub: "auth0|member", tenant_id: "some-tenant" };

    beforeEach(async () => {
      await adapters.tenants.create({
        id: "acme",
        friendly_name: "acme",
        audience: "https://acme.example.com",
        sender_email: "admin@acme.example.com",
        sender_name: "acme",
      });
    });

    it("refuses a new id that differs from an existing one only in case", async () => {
      const response = await createTenantAs(member, "ACME");

      expect(response.status).toBe(409);
      expect(await response.text()).toContain("'acme'");
      expect(await adapters.tenants.get("ACME")).toBeNull();
    });

    it("refuses it the other way round too", async () => {
      await adapters.tenants.create({
        id: "Globex",
        friendly_name: "Globex",
        audience: "https://globex.example.com",
        sender_email: "admin@globex.example.com",
        sender_name: "Globex",
      });

      const response = await createTenantAs(member, "globex");

      expect(response.status).toBe(409);
      expect(await adapters.tenants.get("globex")).toBeNull();
    });

    it("still answers an identical id with the adapter's own conflict", async () => {
      const response = await createTenantAs(member, "acme");

      expect(response.status).toBe(409);
      expect(await response.text()).toContain("already exists");
    });

    it("finds a collision that is beyond the first page of tenants", async () => {
      // `zz-acme` sorts after every one of these, so it is on the second page.
      for (let i = 0; i < 105; i++) {
        await adapters.tenants.create({
          id: `t${String(i).padStart(3, "0")}`,
          friendly_name: `t${i}`,
          audience: `https://t${i}.example.com`,
          sender_email: `admin@t${i}.example.com`,
          sender_name: `t${i}`,
        });
      }
      await adapters.tenants.create({
        id: "zz-acme",
        friendly_name: "zz-acme",
        audience: "https://zz-acme.example.com",
        sender_email: "admin@zz-acme.example.com",
        sender_name: "zz-acme",
      });

      const response = await createTenantAs(member, "ZZ-ACME");

      expect(response.status).toBe(409);
      expect(await response.text()).toContain("'zz-acme'");
    });

    it("accepts an unrelated id, with capitals as well", async () => {
      expect((await createTenantAs(member, "initech")).status).toBe(201);
      expect((await createTenantAs(member, "Umbrella")).status).toBe(201);
    });
  });

  it("creates a synced tenant only for a control-plane caller", async () => {
    const byControlPlane = await createTenantAs(
      { sub: "auth0|operator", tenant_id: controlPlaneTenantId },
      "synced-from-cp",
    );
    expect(byControlPlane.status).toBe(201);
    expect((await adapters.tenants.get("synced-from-cp"))!.config_sync).toBe(
      "synced",
    );

    const byTenantAdmin = await createTenantAs(
      { sub: "auth0|tenant-admin", tenant_id: "some-other-tenant" },
      "synced-from-tenant",
    );
    expect(byTenantAdmin.status).toBe(201);
    expect(
      (await adapters.tenants.get("synced-from-tenant"))!.config_sync,
    ).toBeUndefined();
  });

  it("accepts an unchanged mode alongside other settings from any caller", async () => {
    await adapters.tenants.update(controlPlaneTenantId, {
      config_sync: "inherit-on-read",
    });
    const app = settingsAppAs({
      sub: "auth0|org-admin",
      tenant_id: "child",
      scope: "update:tenants",
    });

    const response = await patchSettings(app, {
      config_sync: "inherit-on-read",
      friendly_name: "Round-tripped",
    });

    expect(response.status).toBe(200);
  });

  it("ignores config_sync_* fields, which only the sync operation writes", async () => {
    await adapters.tenants.update(controlPlaneTenantId, {
      config_sync_hash: "real-hash",
    });
    const app = settingsApp();

    const response = await patchSettings(app, {
      friendly_name: "Renamed",
      config_sync_hash: "forged",
      config_synced_at: "2000-01-01T00:00:00.000Z",
    });

    expect(response.status).toBe(200);
    const tenant = (await adapters.tenants.get(controlPlaneTenantId))!;
    expect(tenant.friendly_name).toBe("Renamed");
    expect(tenant.config_sync_hash).toBe("real-hash");
    expect(tenant.config_synced_at).toBeUndefined();
  });

  it("accepts an interactive client as the default", async () => {
    await adapters.clients.create(controlPlaneTenantId, {
      client_id: "web",
      client_secret: "s",
      name: "Web",
      app_type: "regular_web",
      grant_types: ["authorization_code"],
    });
    const app = settingsApp();

    const response = await patchSettings(app, { default_client_id: "web" });

    expect(response.status).toBe(200);
    expect(
      (await adapters.tenants.get(controlPlaneTenantId))!.default_client_id,
    ).toBe("web");
  });

  it("allows clearing default_client_id with an empty string", async () => {
    await adapters.clients.create(controlPlaneTenantId, {
      client_id: "web",
      client_secret: "s",
      name: "Web",
      app_type: "regular_web",
      grant_types: ["authorization_code"],
    });
    await adapters.tenants.update(controlPlaneTenantId, {
      default_client_id: "web",
    });
    const app = settingsApp();

    const response = await patchSettings(app, { default_client_id: "" });

    expect(response.status).toBe(200);
    expect(
      (await adapters.tenants.get(controlPlaneTenantId))!.default_client_id,
    ).toBeFalsy();
  });
});

describe("GET /tenants/{id}/config-sync/verify", () => {
  const config = (
    verifyConfigSync: NonNullable<MultiTenancyConfig["verifyConfigSync"]>,
  ): MultiTenancyConfig => ({
    accessControl: { controlPlaneTenantId, requireOrganizationMatch: true },
    verifyConfigSync,
  });

  const passing = {
    tenant_id: "child",
    config_sync: "synced" as const,
    method: "sync-dry-run" as const,
    ok: true,
    differences: [],
    errors: [],
  };

  /** A request as the control plane, or as a tenant asking about itself. */
  const call = async (
    cfg: MultiTenancyConfig,
    id: string,
    caller: { tenant: string } = { tenant: controlPlaneTenantId },
  ) => {
    const { hooks } = setupMultiTenancy(cfg);
    const app = createHostApp({
      config: cfg,
      hooks,
      tenant_id: caller.tenant,
      user: {
        sub: "auth0|admin",
        tenant_id: caller.tenant,
        scope: "read:tenants",
      },
    });
    return app.request(
      `/management/tenants/${id}/config-sync/verify`,
      { method: "GET" },
      {},
    );
  };

  it("answers the verification of a tenant for the control plane", async () => {
    const verify = vi.fn(async () => passing);

    const response = await call(config(verify), "child");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(passing);
    expect(verify).toHaveBeenCalledWith("child");
  });

  it("lets a tenant verify itself but not another tenant", async () => {
    const verify = vi.fn(async () => passing);

    const own = await call(config(verify), "child", { tenant: "child" });
    const other = await call(config(verify), "sibling", { tenant: "child" });

    expect(own.status).toBe(200);
    expect(other.status).toBe(403);
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it("is 404 for an unknown tenant", async () => {
    const response = await call(
      config(async () => null),
      "nope",
    );

    expect(response.status).toBe(404);
  });

  it("is 502 when the tenant's database cannot be reached", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await call(
      config(async () => {
        throw new Error("tenant worker unreachable at 10.0.0.7");
      }),
      "child",
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      message: "Could not verify: the tenant's config could not be checked",
    });
    // The cause is logged for the operator, not sent to the caller.
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("build: Hono is not bundled into the output", () => {
  it("treats hono and its subpath exports as external", () => {
    // Regression for the duplicate-Hono bug: the bare package was external but
    // the subpath import (hono/http-exception) was not, so a second copy of
    // HTTPException was inlined.
    expect(isExternalDependency("hono")).toBe(true);
    expect(isExternalDependency("hono/http-exception")).toBe(true);
    expect(isExternalDependency("@hono/zod-openapi")).toBe(true);
    expect(isExternalDependency("zod")).toBe(true);
    expect(isExternalDependency("authhero")).toBe(true);

    // Unrelated packages stay bundled.
    expect(isExternalDependency("better-sqlite3")).toBe(false);
    expect(isExternalDependency("honolulu")).toBe(false);
  });

  it("does not inline Hono's http-exception into the built bundle", () => {
    const distDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../dist",
    );

    let checked = 0;
    for (const file of ["multi-tenancy.mjs", "multi-tenancy.cjs"]) {
      const bundlePath = path.join(distDir, file);
      if (!existsSync(bundlePath)) continue; // skip individual missing artifacts
      const contents = readFileSync(bundlePath, "utf8");
      expect(contents).not.toContain("hono/dist/http-exception");
      expect(contents).not.toContain("class HTTPException");
      checked++;
    }

    // Require the package to have been built so this regression check actually runs.
    expect(checked).toBeGreaterThan(0);
  });
});

describe("PATCH /tenants/{id}", () => {
  let adapters: ReturnType<typeof createAdapters>;
  let env: { data: ReturnType<typeof createAdapters> };

  const config: MultiTenancyConfig = {
    accessControl: { controlPlaneTenantId, requireOrganizationMatch: true },
  };

  const tenantRow = (id: string) => ({
    id,
    friendly_name: id,
    audience: `https://${id}.example.com`,
    sender_email: `admin@${id}.example.com`,
    sender_name: id,
  });

  beforeEach(async () => {
    const db = await createMigratedDb();
    adapters = createAdapters(db);
    env = { data: adapters };
    await adapters.tenants.create(tenantRow(controlPlaneTenantId));
    await adapters.tenants.create(tenantRow("acme"));
  });

  function appAs(user: TestUser, extra: Partial<AppOptions> = {}) {
    const { hooks } = setupMultiTenancy(config);
    return createHostApp({ config, hooks, user, ...extra });
  }

  const controlPlaneUser: TestUser = {
    sub: "auth0|operator",
    tenant_id: controlPlaneTenantId,
  };

  const patch = (
    app: ReturnType<typeof createHostApp>,
    id: string,
    body: unknown,
  ) =>
    app.request(
      `/management/tenants/${id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    );

  it("switches another tenant's sync mode by id, from the control plane", async () => {
    const response = await patch(appAs(controlPlaneUser), "acme", {
      config_sync: "synced",
    });

    expect(response.status).toBe(200);
    expect((await response.json()).config_sync).toBe("synced");
    expect((await adapters.tenants.get("acme"))!.config_sync).toBe("synced");
    // The control plane's own record is not the one that changed.
    expect(
      (await adapters.tenants.get(controlPlaneTenantId))!.config_sync,
    ).toBeFalsy();
  });

  it("writes only what the body names", async () => {
    await adapters.tenants.update("acme", {
      deployment_type: "wfp",
      provisioning_state: "ready",
      friendly_name: "Acme Inc",
    });

    const response = await patch(appAs(controlPlaneUser), "acme", {
      config_sync: "synced",
    });

    expect(response.status).toBe(200);
    const stored = await adapters.tenants.get("acme");
    expect(stored!.config_sync).toBe("synced");
    expect(stored!.deployment_type).toBe("wfp");
    expect(stored!.provisioning_state).toBe("ready");
    expect(stored!.friendly_name).toBe("Acme Inc");
  });

  it("sets and clears another tenant's rate limit tier", async () => {
    const app = appAs(controlPlaneUser);
    const stored = async () =>
      (await adapters.tenants.get("acme"))!.management_api_rate_limit;

    const response = await patch(app, "acme", {
      management_api_rate_limit: "standard",
    });
    expect(response.status).toBe(200);
    expect((await response.json()).management_api_rate_limit).toBe("standard");
    expect(await stored()).toBe("standard");

    await patch(app, "acme", { config_sync: "synced" });
    expect(await stored()).toBe("standard");

    await patch(app, "acme", { management_api_rate_limit: null });
    expect(await stored()).toBeUndefined();
  });

  it("does not take the tenant's other settings through this route", async () => {
    await adapters.tenants.update("acme", { deployment_type: "wfp" });

    const response = await patch(appAs(controlPlaneUser), "acme", {
      config_sync: "synced",
      friendly_name: "Renamed",
      deployment_type: "shared",
    });

    expect(response.status).toBe(200);
    const stored = await adapters.tenants.get("acme");
    expect(stored!.friendly_name).toBe("acme");
    expect(stored!.deployment_type).toBe("wfp");
  });

  it("refuses a caller that is not the control plane", async () => {
    const response = await patch(
      appAs({ sub: "auth0|member", tenant_id: "acme" }),
      "acme",
      { config_sync: "synced" },
    );

    expect(response.status).toBe(403);
    expect((await adapters.tenants.get("acme"))!.config_sync).toBeFalsy();
  });

  it("refuses an organization-scoped control plane token", async () => {
    const response = await patch(
      appAs(controlPlaneUser, { org_name: "acme" }),
      "acme",
      { config_sync: "synced" },
    );

    expect(response.status).toBe(403);
  });

  it("answers 404 for a tenant that does not exist", async () => {
    const response = await patch(appAs(controlPlaneUser), "nope", {
      config_sync: "synced",
    });

    expect(response.status).toBe(404);
  });

  it("sets and clears the parent, and refuses a cycle", async () => {
    await adapters.tenants.create(tenantRow("child"));
    const app = appAs(controlPlaneUser);

    expect(
      (await patch(app, "child", { parent_tenant_id: "acme" })).status,
    ).toBe(200);
    expect((await adapters.tenants.get("child"))!.parent_tenant_id).toBe(
      "acme",
    );

    const cycle = await patch(app, "acme", { parent_tenant_id: "child" });
    expect(cycle.status).toBeGreaterThanOrEqual(400);
    expect((await adapters.tenants.get("acme"))!.parent_tenant_id).toBeFalsy();

    expect((await patch(app, "child", { parent_tenant_id: null })).status).toBe(
      200,
    );
    expect((await adapters.tenants.get("child"))!.parent_tenant_id).toBeFalsy();
  });

  it("reads the tenants once to check the tenants below a moved one", async () => {
    await adapters.tenants.create(tenantRow("parent"));
    for (const id of ["child-1", "child-2", "child-3"]) {
      await adapters.tenants.create(tenantRow(id));
      await adapters.tenants.update(id, { parent_tenant_id: "acme" });
    }
    const list = vi.spyOn(adapters.tenants, "list");

    const response = await patch(appAs(controlPlaneUser), "acme", {
      parent_tenant_id: "parent",
    });

    expect(response.status).toBe(200);
    // The response also counts the children, with a query of its own.
    const wholeList = list.mock.calls.filter(([params]) => !params?.q);
    expect(wholeList).toHaveLength(1);
    list.mockRestore();
  });

  it("tells the host when the sync mode changed", async () => {
    const onConfigSyncChange = vi.fn();
    const withHook: MultiTenancyConfig = { ...config, onConfigSyncChange };
    const { hooks } = setupMultiTenancy(withHook);
    const app = createHostApp({
      config: withHook,
      hooks,
      user: controlPlaneUser,
    });

    await patch(app, "acme", { config_sync: "synced" });
    expect(onConfigSyncChange).toHaveBeenCalledWith("acme");

    onConfigSyncChange.mockClear();
    await patch(app, "acme", {});
    expect(onConfigSyncChange).not.toHaveBeenCalled();
  });

  it("keeps /tenants/settings meaning the current tenant", async () => {
    const response = await appAs(controlPlaneUser).request(
      "/management/tenants/settings",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config_sync: "synced" }),
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(
      (await adapters.tenants.get(controlPlaneTenantId))!.config_sync,
    ).toBe("synced");
    expect((await adapters.tenants.get("acme"))!.config_sync).toBeFalsy();
  });
});

describe("tenants routes declared scopes", () => {
  // authhero's management auth middleware enforces exactly what a route
  // declares in `security`, so the declaration is the authorization check.
  // `createHostApp` stubs that middleware out, so check the declarations here.
  function declaredScopes() {
    const config: MultiTenancyConfig = {
      accessControl: { controlPlaneTenantId },
      // Supplied by initMultiTenant; each mounts a route only when set.
      configSyncStatus: async () => null,
      verifyConfigSync: async () => null,
    };
    const router = createTenantsOpenAPIRouter(
      config,
      setupMultiTenancy(config).hooks,
    );
    const scopes = new Map<string, string[] | undefined>();
    for (const definition of router.openAPIRegistry.definitions) {
      if (definition.type !== "route") continue;
      const { method, path, security } = definition.route;
      scopes.set(`${method.toUpperCase()} ${path}`, security?.[0]?.Bearer);
    }
    return scopes;
  }

  it("requires create:tenants to create a tenant", () => {
    // Each tenant is a billable unit of infrastructure, so any authenticated
    // token being able to create one is a denial-of-wallet vector.
    expect(declaredScopes().get("POST /")).toEqual(["create:tenants"]);
  });

  it("requires a scope on every route except the unscoped reads", () => {
    const scopes = declaredScopes();
    // The config-sync routes are only mounted with their callbacks set.
    expect(scopes.get("GET /{id}/config-sync")).toEqual(["read:tenants"]);
    expect(scopes.get("GET /{id}/config-sync/verify")).toEqual([
      "read:tenants",
    ]);
    // GET / returns only the tenants the caller can access, so it needs no
    // scope of its own. GET /deployment-options returns the cluster's allowed
    // deployment types for the admin create form, not tenant data.
    const unscoped = [...scopes]
      .filter(([, bearer]) => !bearer?.length)
      .map(([route]) => route);
    expect(unscoped).toEqual(["GET /", "GET /deployment-options"]);
  });
});

describe("tenant responses: mfa.twilio.auth_token", () => {
  const token = "clear-twilio-token";
  const mask = "********";
  const twilio = { sid: "AC123", auth_token: token, from: "+15550100" };
  const config: MultiTenancyConfig = {
    accessControl: { controlPlaneTenantId, requireOrganizationMatch: true },
  };

  let adapters: ReturnType<typeof createAdapters>;

  beforeEach(async () => {
    adapters = createAdapters(await createMigratedDb());
    for (const id of [controlPlaneTenantId, "acme"]) {
      await adapters.tenants.create({
        id,
        friendly_name: id,
        audience: "https://example.com",
        sender_email: "admin@example.com",
        sender_name: id,
      });
      await adapters.tenants.update(id, { mfa: { policy: "always", twilio } });
    }
  });

  function request(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      user?: Partial<TestUser>;
      config?: MultiTenancyConfig;
    } = {},
  ) {
    const app = createHostApp({
      config: options.config ?? config,
      hooks: {},
      user: {
        sub: "auth0|admin",
        tenant_id: controlPlaneTenantId,
        ...options.user,
      },
    });
    return app.request(
      `/management/tenants${path}`,
      {
        method: options.method ?? "GET",
        headers: { "Content-Type": "application/json" },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      },
      { data: adapters },
    );
  }

  async function expectMaskedList(response: Response, length: number) {
    expect(response.status).toBe(200);
    const { tenants } = await response.json();
    expect(tenants).toHaveLength(length);
    for (const tenant of tenants) {
      expect(tenant.mfa.twilio).toEqual({ ...twilio, auth_token: mask });
    }
  }

  const storedTwilio = async (id: string) =>
    (await adapters.tenants.get(id))?.mfa?.twilio;

  it.each(["", "?include_totals=true"])(
    "masks it in the full list (%s)",
    async (query) => {
      const user = { permissions: ["admin:organizations"] };
      await expectMaskedList(await request(query, { user }), 2);
    },
  );

  it.each(["", "?include_totals=true"])(
    "masks it in the list without access control (%s)",
    async (query) => {
      await expectMaskedList(await request(query, { config: {} }), 2);
    },
  );

  it.each([
    "",
    "?include_totals=true",
    "?q=friendly_name:acme",
    "?q=friendly_name:acme&include_totals=true",
  ])("masks it in the list of a member's tenants (%s)", async (query) => {
    const org = await adapters.organizations.create(controlPlaneTenantId, {
      name: "acme",
    });
    await adapters.users.create(controlPlaneTenantId, {
      user_id: "auth0|admin",
      email: "admin@example.com",
      provider: "auth0",
      connection: "Username-Password-Authentication",
      email_verified: true,
      is_social: false,
    });
    await adapters.userOrganizations.create(controlPlaneTenantId, {
      user_id: "auth0|admin",
      organization_id: org.id,
    });

    await expectMaskedList(await request(query), 1);
  });

  it("masks it when a tenant is created with one", async () => {
    const response = await request("", {
      method: "POST",
      body: { id: "new", friendly_name: "New", mfa: { twilio } },
    });

    expect(response.status).toBe(201);
    expect((await response.json()).mfa.twilio.auth_token).toBe(mask);
    expect((await storedTwilio("new"))?.auth_token).toBe(token);
  });

  it("does not store the mask when a tenant is created from a response", async () => {
    const response = await request("", {
      method: "POST",
      body: {
        id: "copy",
        friendly_name: "Copy",
        mfa: { twilio: { ...twilio, auth_token: mask } },
      },
    });

    expect(response.status).toBe(201);
    expect(await storedTwilio("copy")).toEqual({
      sid: "AC123",
      from: "+15550100",
    });
  });

  it("masks it in the settings, and keeps it when they are saved back", async () => {
    const response = await request("/settings");
    expect(response.status).toBe(200);
    const record = await response.json();
    expect(record.mfa.twilio).toEqual({ ...twilio, auth_token: mask });

    const saved = await request("/settings", {
      method: "PATCH",
      body: { ...record, friendly_name: "Renamed" },
    });
    expect(saved.status).toBe(200);
    expect((await saved.json()).mfa.twilio.auth_token).toBe(mask);

    const stored = await adapters.tenants.get(controlPlaneTenantId);
    expect(stored?.friendly_name).toBe("Renamed");
    expect(stored?.mfa?.twilio).toEqual(twilio);
  });

  it("stores a new token without returning it", async () => {
    const response = await request("/settings", {
      method: "PATCH",
      body: { mfa: { twilio: { auth_token: "rotated-token" } } },
    });

    expect(response.status).toBe(200);
    expect((await response.json()).mfa.twilio.auth_token).toBe(mask);
    expect((await storedTwilio(controlPlaneTenantId))?.auth_token).toBe(
      "rotated-token",
    );
  });

  it("masks it when a tenant is updated by id", async () => {
    const response = await request("/acme", {
      method: "PATCH",
      body: { config_sync: "synced" },
    });

    expect(response.status).toBe(200);
    expect((await response.json()).mfa.twilio.auth_token).toBe(mask);
    expect(await storedTwilio("acme")).toEqual(twilio);
  });
});
