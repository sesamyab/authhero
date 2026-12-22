import { describe, it, expect, beforeEach } from "vitest";
import { Kysely, SqliteDialect } from "kysely";
import SQLite from "better-sqlite3";
import createAdapters, {
  Database,
  migrateToLatest,
} from "@authhero/kysely-adapter";
import { DataAdapters } from "@authhero/adapter-interfaces";
import {
  createDefaultDestinations,
  createEncryptedDataAdapter,
  createEncryptedDataAdapterWithKeyRing,
  loadEncryptionKey,
  LocalCodeExecutor,
} from "authhero";
import { projectControlPlaneDefaults } from "../src/rollout";
import { withRuntimeFallback } from "../src/middleware/settings-inheritance";
import { fullTheme } from "./fixtures/full-theme";

const CP = "cp";

function randomKey() {
  return loadEncryptionKey(
    Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
  );
}

async function makeDb() {
  const sqlite = new SQLite(":memory:");
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({ database: sqlite }),
  });
  await migrateToLatest(db, false);
  return { db, raw: createAdapters(db) as DataAdapters };
}

async function createTenant(raw: DataAdapters, id: string) {
  await raw.tenants.create({
    id,
    friendly_name: id,
    audience: "https://example.com",
    default_audience: "https://example.com",
    sender_email: "login@example.com",
    sender_name: "Sender",
  });
}

async function setup() {
  // Control plane database (shared PlanetScale stand-in).
  const cp = await makeDb();
  // WFP tenant database (the tenant's own D1 stand-in).
  const tenant = await makeDb();

  const cpKey = await randomKey();
  const tenantKey = await randomKey();

  // Control plane reads/writes its own secrets under a single key.
  const cpData = createEncryptedDataAdapter(cp.raw, cpKey);

  // The tenant DB holds its own rows under the tenant key, but control-plane
  // tenant rows are encrypted under a control-plane-only key id ("cp").
  const tenantData = createEncryptedDataAdapterWithKeyRing(
    tenant.raw,
    { default: tenantKey, keys: { cp: cpKey } },
    { resolveEncryptKeyId: (tenantId) => (tenantId === CP ? "cp" : undefined) },
  );

  await createTenant(cp.raw, CP);
  await createTenant(tenant.raw, CP); // projected control-plane tenant
  await createTenant(tenant.raw, "t1"); // the tenant itself

  // Seed control plane defaults.
  await cpData.connections.create(CP, {
    id: "google",
    name: "google",
    strategy: "google-oauth2",
    options: { client_id: "public-id", client_secret: "our-google-secret" },
  });
  await cpData.resourceServers.create(CP, {
    id: "rs-sys",
    name: "System API",
    identifier: "https://system.example.com",
    is_system: true,
    scopes: [{ value: "read:system" }],
  });
  await cpData.resourceServers.create(CP, {
    id: "rs-user",
    name: "User API",
    identifier: "https://user.example.com",
    is_system: false,
  });

  const config = {
    controlPlaneTenantId: CP,
    getControlPlaneAdapters: async () => cpData,
    getAdapters: async () => tenantData,
  };

  return { cp, tenant, cpData, tenantData, tenantKey, config };
}

describe("projectControlPlaneDefaults", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    ctx = await setup();
  });

  it("copies control plane connections into the tenant DB under the control plane tenant id", async () => {
    const result = await projectControlPlaneDefaults(ctx.config, "t1");
    expect(result.connections.upserted).toBe(1);

    const projected = await ctx.tenantData.connections.get(CP, "google");
    expect(projected?.strategy).toBe("google-oauth2");
    expect(projected?.options.client_secret).toBe("our-google-secret");
  });

  it("encrypts the inherited secret under the control-plane key id at rest", async () => {
    await projectControlPlaneDefaults(ctx.config, "t1");

    const rawRow = await ctx.tenant.db
      .selectFrom("connections")
      .select("options")
      .where("id", "=", "google")
      .where("tenant_id", "=", CP)
      .executeTakeFirst();
    const options = String(rawRow?.options);
    expect(options).toContain("enc:v1:cp:");
    expect(options).not.toContain("our-google-secret");
  });

  it("a tenant key ring without the control-plane key cannot read the inherited secret", async () => {
    await projectControlPlaneDefaults(ctx.config, "t1");

    // The tenant operator only holds their own key — no "cp" key.
    const tenantOnly = createEncryptedDataAdapterWithKeyRing(ctx.tenant.raw, {
      default: ctx.tenantKey,
    });
    await expect(tenantOnly.connections.get(CP, "google")).rejects.toThrow(
      /No key for id "cp"/,
    );
  });

  it("projects only is_system resource servers", async () => {
    const result = await projectControlPlaneDefaults(ctx.config, "t1");
    expect(result.resourceServers.upserted).toBe(1);

    expect(
      await ctx.tenantData.resourceServers.get(CP, "rs-sys"),
    ).not.toBeNull();
    expect(await ctx.tenantData.resourceServers.get(CP, "rs-user")).toBeNull();
  });

  it("is idempotent — re-running converges instead of duplicating", async () => {
    await projectControlPlaneDefaults(ctx.config, "t1");
    await projectControlPlaneDefaults(ctx.config, "t1");

    const list = await ctx.tenantData.connections.list(CP);
    expect(list.connections.filter((c) => c.id === "google")).toHaveLength(1);
  });

  it("reflects later control plane edits on re-sync", async () => {
    await projectControlPlaneDefaults(ctx.config, "t1");

    await ctx.cpData.connections.update(CP, "google", {
      options: { client_id: "public-id", client_secret: "rotated-secret" },
    });
    await projectControlPlaneDefaults(ctx.config, "t1");

    const projected = await ctx.tenantData.connections.get(CP, "google");
    expect(projected?.options.client_secret).toBe("rotated-secret");
  });

  it("projects the theme and template so the tenant inherits them at runtime", async () => {
    const { themeId: _, ...theme } = fullTheme();
    await ctx.cpData.themes.create(
      CP,
      { ...theme, colors: { ...theme.colors, primary_button: "#123456" } },
      "default",
    );
    await ctx.cpData.universalLoginTemplates.set(CP, {
      body: "<cp-template/>",
    });
    await ctx.cpData.branding.set(CP, { logo_url: "https://cp.example/l.svg" });

    const result = await projectControlPlaneDefaults(ctx.config, "t1");
    expect(result.themes.upserted).toBe(1);
    expect(result.universalLoginTemplate.upserted).toBe(1);

    const runtime = withRuntimeFallback(ctx.tenantData, {
      controlPlaneTenantId: CP,
    });
    expect(
      (await runtime.themes.get("t1", "default"))?.colors.primary_button,
    ).toBe("#123456");
    expect((await runtime.universalLoginTemplates.get("t1"))?.body).toBe(
      "<cp-template/>",
    );
    expect((await runtime.branding.get("t1"))?.logo_url).toBe(
      "https://cp.example/l.svg",
    );

    // A re-sync updates the projected theme in place.
    await ctx.cpData.themes.update(CP, "default", {
      colors: { ...theme.colors, primary_button: "#654321" },
    });
    await projectControlPlaneDefaults(ctx.config, "t1");
    expect(
      (await runtime.themes.get("t1", "default"))?.colors.primary_button,
    ).toBe("#654321");
  });

  describe("code of inheritable hooks", () => {
    const HOOK = {
      trigger_id: "post-user-registration",
      enabled: true,
      synchronous: true,
    } as const;
    const CODE = "exports.onExecutePostUserRegistration = async () => {};";

    const bindAction = async (metadata: Record<string, unknown>) => {
      const action = await ctx.cpData.actions.create(CP, {
        name: `action-${Object.keys(metadata).length}`,
        code: CODE,
        secrets: [{ name: "MARK", value: "platform-secret" }],
      });
      await ctx.cpData.hooks.create(CP, {
        ...HOOK,
        code_id: action.id,
        metadata,
      });
      return action;
    };

    it("projects the action, with its secrets under the control-plane key id", async () => {
      const action = await bindAction({ inheritable: true });

      const result = await projectControlPlaneDefaults(ctx.config, "t1");
      expect(result.hookCode).toEqual({ upserted: 1, errors: [] });

      expect(await ctx.tenantData.actions.get(CP, action.id)).toMatchObject({
        code: CODE,
        secrets: [{ name: "MARK", value: "platform-secret" }],
      });
      const row = JSON.stringify(
        await ctx.tenant.raw.actions.get(CP, action.id),
      );
      expect(row).toContain("enc:v1:cp:");
      expect(row).not.toContain("platform-secret");

      const tenantOnly = createEncryptedDataAdapterWithKeyRing(ctx.tenant.raw, {
        default: ctx.tenantKey,
      });
      await expect(tenantOnly.actions.get(CP, action.id)).rejects.toThrow(
        /No key for id "cp"/,
      );
    });

    it("projects hook code the same way", async () => {
      const code = await ctx.cpData.hookCode.create(CP, {
        code: CODE,
        secrets: { MARK: "platform-secret" },
      });
      await ctx.cpData.hooks.create(CP, {
        ...HOOK,
        code_id: code.id,
        metadata: { inheritable: true },
      });

      await projectControlPlaneDefaults(ctx.config, "t1");

      expect(await ctx.tenantData.hookCode.get(CP, code.id)).toMatchObject({
        code: CODE,
        secrets: { MARK: "platform-secret" },
      });
      const row = JSON.stringify(
        await ctx.tenant.raw.hookCode.get(CP, code.id),
      );
      expect(row).toContain("enc:v1:cp:");
      expect(row).not.toContain("platform-secret");
    });

    it("does not project code that no inheritable hook runs", async () => {
      const bound = await bindAction({});
      const unbound = await ctx.cpData.actions.create(CP, {
        name: "unbound",
        code: CODE,
      });

      const result = await projectControlPlaneDefaults(ctx.config, "t1");

      expect(result.hookCode.upserted).toBe(0);
      expect(await ctx.tenantData.actions.get(CP, bound.id)).toBeNull();
      expect(await ctx.tenantData.actions.get(CP, unbound.id)).toBeNull();
    });

    it("leaves the code out when hooks are not projected", async () => {
      const action = await bindAction({ inheritable: true });
      await projectControlPlaneDefaults(
        { ...ctx.config, entities: { hooks: false } },
        "t1",
      );
      expect(await ctx.tenantData.actions.get(CP, action.id)).toBeNull();
    });

    it("brings new code and removed secrets across on a re-sync", async () => {
      const action = await bindAction({ inheritable: true });
      await projectControlPlaneDefaults(ctx.config, "t1");

      await ctx.cpData.actions.update(CP, action.id, {
        code: `${CODE} // v2`,
        secrets: [],
      });
      await projectControlPlaneDefaults(ctx.config, "t1");

      const projected = await ctx.tenantData.actions.get(CP, action.id);
      expect(projected?.code).toBe(`${CODE} // v2`);
      expect(projected?.secrets ?? []).toEqual([]);
    });

    it("lets the tenant run the hook from its own database", async () => {
      const action = await bindAction({ inheritable: true });
      await projectControlPlaneDefaults(ctx.config, "t1");

      const events: Record<string, unknown>[] = [];
      const local = new LocalCodeExecutor();
      const destination = createDefaultDestinations({
        dataAdapter: withRuntimeFallback(ctx.tenantData, {
          controlPlaneTenantId: CP,
        }),
        codeExecutor: {
          execute: (params) => {
            events.push(params.event);
            return local.execute(params);
          },
        },
      }).find((d) => d.name === "code-hooks");
      await destination?.deliver([
        {
          eventId: "event-1",
          tenantId: "t1",
          triggerId: "post-user-registration",
          user: { user_id: "email|user" },
        },
      ]);

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        tenant: { id: "t1" },
        secrets: { MARK: "platform-secret" },
      });
      // The tenant's own view does not include the action.
      expect(await ctx.tenantData.actions.get("t1", action.id)).toBeNull();
    });
  });
});
