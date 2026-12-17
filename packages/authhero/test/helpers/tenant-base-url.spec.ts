import { describe, it, expect, vi } from "vitest";
import { Hono } from "hono";
import type { DataAdapters } from "@authhero/adapter-interfaces";
import { getTestServer } from "./test-server";
import {
  buildTenantUrl,
  getTenantBaseUrl,
  type TenantUrlFallback,
} from "../../src/helpers/tenant-base-url";
import type { Bindings, Variables } from "../../src/types";

const TENANT = "acme";

function parseFallback(value: string | undefined): TenantUrlFallback {
  switch (value) {
    case "issuer":
    case "universal-login":
      return value;
    default:
      return "auth";
  }
}

/**
 * A minimal app that runs the helpers inside a real request context, with
 * the request-derived variables tenantMiddleware would set.
 */
function harness(
  env: Bindings,
  requestVars: { tenant_id?: string; custom_domain?: string } = {},
) {
  const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.use(async (ctx, next) => {
    ctx.set("data", ctx.env.data);
    if (requestVars.tenant_id) ctx.set("tenant_id", requestVars.tenant_id);
    if (requestVars.custom_domain) {
      ctx.set("custom_domain", requestVars.custom_domain);
    }
    await next();
  });
  app.get("/base/:tenant", async (ctx) =>
    ctx.json(
      await getTenantBaseUrl(ctx, ctx.req.param("tenant"), {
        fallback: parseFallback(ctx.req.query("fallback")),
      }),
    ),
  );
  app.get("/link/:tenant", async (ctx) =>
    ctx.json({
      url: await buildTenantUrl(ctx, ctx.req.param("tenant"), "p/thing", {
        ticket: "abc",
      }),
    }),
  );
  app.get("/twice/:tenant", async (ctx) => {
    const tenant = ctx.req.param("tenant");
    const first = await getTenantBaseUrl(ctx, tenant);
    const second = await getTenantBaseUrl(ctx, tenant, { fallback: "issuer" });
    return ctx.json([first, second]);
  });

  return {
    async base(tenant: string, fallback?: TenantUrlFallback) {
      const query = fallback ? `?fallback=${fallback}` : "";
      const response = await app.request(`/base/${tenant}${query}`, {}, env);
      return response.json();
    },
    async link(tenant: string) {
      const response = await app.request(`/link/${tenant}`, {}, env);
      const body: { url: string } = await response.json();
      return body.url;
    },
    async twice(tenant: string) {
      const response = await app.request(`/twice/${tenant}`, {}, env);
      return response.json();
    },
  };
}

async function setup(overrides: Partial<Bindings> = {}) {
  const server = await getTestServer();
  await server.env.data.tenants.create({
    id: TENANT,
    friendly_name: "Acme",
    audience: "https://acme.example.com",
    sender_email: "login@example.com",
    sender_name: "Acme",
  });
  const env: Bindings = { ...server.env, ...overrides };
  return { server, env };
}

async function addCustomDomain(
  data: DataAdapters,
  domain: string,
  options: { ready: boolean; primary?: boolean },
) {
  const created = await data.customDomains.create(TENANT, {
    custom_domain_id: `cd-${domain}`,
    domain,
    type: "auth0_managed_certs",
  });
  await data.customDomains.update(TENANT, created.custom_domain_id, {
    status: options.ready ? "ready" : "pending",
    primary: options.primary ?? false,
  });
}

describe("getTenantBaseUrl", () => {
  it("falls back to the shared host with tenant_id when the tenant has no host of its own", async () => {
    const { env } = await setup({ OAUTH_API_URL: "https://api.example.com/" });
    const app = harness(env);

    expect(await app.base(TENANT)).toEqual({
      url: "https://api.example.com/",
      tenantInHost: false,
    });
    expect(await app.base(TENANT, "issuer")).toEqual({
      url: "http://localhost:3000/",
      tenantInHost: false,
    });
    expect(await app.base(TENANT, "universal-login")).toEqual({
      url: "http://localhost:3000/u2/",
      tenantInHost: false,
    });
    expect(await app.link(TENANT)).toBe(
      "https://api.example.com/p/thing?ticket=abc&tenant_id=acme",
    );
  });

  it("uses the tenant's ready custom domain, primary first, and drops tenant_id", async () => {
    const { env } = await setup();
    await addCustomDomain(env.data, "pending.acme.example", { ready: false });
    await addCustomDomain(env.data, "other.acme.example", { ready: true });
    await addCustomDomain(env.data, "login.acme.example", {
      ready: true,
      primary: true,
    });
    const app = harness(env);

    expect(await app.base(TENANT, "issuer")).toEqual({
      url: "https://login.acme.example/",
      tenantInHost: true,
    });
    expect(await app.base(TENANT, "universal-login")).toEqual({
      url: "https://login.acme.example/u2/",
      tenantInHost: true,
    });
    expect(await app.link(TENANT)).toBe(
      "https://login.acme.example/p/thing?ticket=abc",
    );
  });

  it("uses the tenant host the request came in on", async () => {
    const { env } = await setup();
    const app = harness(env, {
      tenant_id: TENANT,
      custom_domain: "acme.localhost:3000",
    });

    expect(await app.base(TENANT)).toEqual({
      url: "https://acme.localhost:3000/",
      tenantInHost: true,
    });
  });

  it("ignores the request host when it belongs to another tenant", async () => {
    const { env } = await setup();
    const app = harness(env, {
      tenant_id: "tenantId",
      custom_domain: "tenantid.localhost:3000",
    });

    expect(await app.base(TENANT, "issuer")).toEqual({
      url: "http://localhost:3000/",
      tenantInHost: false,
    });
  });

  it("prefers a ready custom domain over the subdomain the request came in on", async () => {
    const { env } = await setup();
    await addCustomDomain(env.data, "login.acme.example", { ready: true });
    const app = harness(env, {
      tenant_id: TENANT,
      custom_domain: "acme.localhost:3000",
    });

    expect(await app.base(TENANT)).toEqual({
      url: "https://login.acme.example/",
      tenantInHost: true,
    });
  });

  describe("tenantSubdomains", () => {
    it("derives {tenant}.{issuer-host} when enabled", async () => {
      const { env } = await setup({
        ISSUER: "https://token.example.com/",
        OAUTH_API_URL: "https://api.example.com/",
        tenantSubdomains: true,
      });
      const app = harness(env);

      expect(await app.base(TENANT)).toEqual({
        url: "https://acme.token.example.com/",
        tenantInHost: true,
      });
      expect(await app.link(TENANT)).toBe(
        "https://acme.token.example.com/p/thing?ticket=abc",
      );
    });

    it("can be enabled with the TENANT_SUBDOMAINS env var", async () => {
      const { env } = await setup({
        ISSUER: "https://token.example.com/",
        TENANT_SUBDOMAINS: "true",
      });

      expect(await harness(env).base(TENANT)).toEqual({
        url: "https://acme.token.example.com/",
        tenantInHost: true,
      });
    });

    it("is off by default", async () => {
      const { env } = await setup({ ISSUER: "https://token.example.com/" });

      expect(await harness(env).base(TENANT)).toEqual({
        url: "https://token.example.com/",
        tenantInHost: false,
      });
    });

    it("is never used for the control-plane tenant", async () => {
      const { env } = await setup({
        ISSUER: "https://token.example.com/",
        OAUTH_API_URL: "https://api.example.com/",
        tenantSubdomains: true,
      });
      const app = harness({
        ...env,
        data: {
          ...env.data,
          multiTenancyConfig: { controlPlaneTenantId: TENANT },
        },
      });

      expect(await app.base(TENANT)).toEqual({
        url: "https://api.example.com/",
        tenantInHost: false,
      });
    });

    it("skips tenant ids that can't be a DNS label", async () => {
      const { env } = await setup({
        ISSUER: "https://token.example.com/",
        tenantSubdomains: true,
      });

      expect(await harness(env).base("tenantId")).toEqual({
        url: "https://token.example.com/",
        tenantInHost: false,
      });
    });

    it("uses ISSUER as is on a WFP tenant worker, where it already is the tenant's host", async () => {
      const { env } = await setup({
        ISSUER: "https://acme.token.example.com/",
        OAUTH_API_URL: "https://api.example.com/",
        tenantSubdomains: true,
      });

      expect(await harness(env).base(TENANT)).toEqual({
        url: "https://acme.token.example.com/",
        tenantInHost: false,
      });
    });
  });

  it("looks the tenant's custom domains up once per request", async () => {
    const { env } = await setup();
    const list = vi.spyOn(env.data.customDomains, "list");
    const results = await harness(env).twice(TENANT);

    expect(results).toHaveLength(2);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("falls through when the custom domain lookup fails", async () => {
    const { env } = await setup();
    vi.spyOn(env.data.customDomains, "list").mockRejectedValue(
      new Error("boom"),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await harness(env).base(TENANT, "issuer")).toEqual({
      url: "http://localhost:3000/",
      tenantInHost: false,
    });
    error.mockRestore();
  });
});
