import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LogTypes,
  RateLimitAdapter,
  RateLimitDecision,
} from "@authhero/adapter-interfaces";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";

type Call = { scope: string; key: string };

function limiter(
  decide: () => RateLimitDecision = () => ({ allowed: true }),
): RateLimitAdapter & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    async consume(scope, key) {
      calls.push({ scope, key });
      return decide();
    },
  };
}

const blocked = () => ({ allowed: false });

const MINUTE = 60_000;
let clock = Date.now();

async function setup({
  rateLimit = limiter(),
  tier,
  controlPlaneTenantId,
  onTenantRead,
}: {
  rateLimit?: ReturnType<typeof limiter>;
  tier?: string;
  controlPlaneTenantId?: string;
  onTenantRead?: () => void;
} = {}) {
  const { managementApp, env } = await getTestServer({
    rateLimit,
    wrapDataAdapter: (data) => ({
      ...data,
      tenants: {
        ...data.tenants,
        get: (id) => {
          onTenantRead?.();
          return data.tenants.get(id);
        },
      },
      ...(controlPlaneTenantId
        ? { multiTenancyConfig: { controlPlaneTenantId } }
        : {}),
    }),
  });
  if (tier) {
    await env.data.tenants.update("tenantId", {
      management_api_rate_limit: tier,
    });
  }
  // Read before the first request, which replaces nothing on this object.
  const { data } = env;

  const request = async (
    path: string,
    {
      method = "GET",
      token = { tenant_id: "tenantId" },
      headers = {},
      body,
    }: {
      method?: string;
      token?: Parameters<typeof getAdminToken>[0] | null;
      headers?: Record<string, string>;
      body?: unknown;
    } = {},
  ) =>
    managementApp.request(
      path,
      {
        method,
        headers: {
          "tenant-id": "tenantId",
          ...(token
            ? { authorization: `Bearer ${await getAdminToken(token)}` }
            : {}),
          ...(body ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      env,
    );

  return { rateLimit, data, request };
}

describe("management API rate limiting", () => {
  beforeEach(() => {
    // The `api_limit` log is written once a minute per tenant for the whole
    // process, so each test starts well after the one before it.
    clock += 10 * MINUTE;
    vi.useFakeTimers({ toFake: ["Date"], now: clock });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not limit a tenant without a tier", async () => {
    const { rateLimit, request } = await setup({ rateLimit: limiter(blocked) });

    expect((await request("/roles")).status).toBe(200);
    expect(rateLimit.calls).toEqual([]);
  });

  it("counts reads, writes and heavy requests apart, per tenant", async () => {
    const { rateLimit, request } = await setup({ tier: "standard" });

    expect((await request("/roles")).status).toBe(200);
    expect(
      (await request("/roles", { method: "POST", body: { name: "r" } })).status,
    ).toBe(201);
    await request("/tenant-data/export");
    await request("/jobs/users-imports", { method: "POST" });
    await request("/jobs/some-job");
    await request("/connections/c/directory-provisioning/synchronizations", {
      method: "POST",
    });
    await request("/connections/c/directory-provisioning");

    expect(rateLimit.calls).toEqual(
      ["read", "write", "heavy", "heavy", "read", "heavy", "read"].map(
        (group) => ({
          scope: `management-api:standard:${group}`,
          key: "tenantId",
        }),
      ),
    );
  });

  it("tells requests apart when mounted under /api/v2", async () => {
    const rateLimit = limiter();
    const { app, env } = await getTestServer({ rateLimit });
    await env.data.tenants.update("tenantId", {
      management_api_rate_limit: "standard",
    });

    await app.request(
      "/api/v2/tenant-data/export",
      {
        headers: {
          "tenant-id": "tenantId",
          authorization: `Bearer ${await getAdminToken({ tenant_id: "tenantId" })}`,
        },
      },
      env,
    );

    expect(rateLimit.calls.map((call) => call.scope)).toEqual([
      "management-api:standard:heavy",
    ]);
  });

  it("answers 429 in Auth0's shape, before the route runs", async () => {
    const { data, request } = await setup({
      rateLimit: limiter(() => ({ allowed: false, retryAfterSeconds: 7 })),
      tier: "standard",
    });

    const response = await request("/roles", {
      method: "POST",
      body: { name: "never" },
      headers: { origin: "https://example.com" },
    });

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    // A browser client must be able to read both the answer and the header.
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "https://example.com",
    );
    expect(response.headers.get("access-control-expose-headers")).toContain(
      "Retry-After",
    );
    expect(await response.json()).toEqual({
      statusCode: 429,
      error: "Too Many Requests",
      message: "Global limit has been reached",
      errorCode: "too_many_requests",
    });
    expect((await data.roles.list("tenantId")).roles).toEqual([]);
  });

  it("sends a Retry-After when the backend gives no hint", async () => {
    const { request } = await setup({
      rateLimit: limiter(blocked),
      tier: "standard",
    });

    expect((await request("/roles")).headers.get("retry-after")).toBe("60");
  });

  it("writes no failed-operation log for a refused request", async () => {
    const { data, request } = await setup({
      rateLimit: limiter(blocked),
      tier: "standard",
    });
    const failed = async () =>
      (await data.logs.list("tenantId", { per_page: 50 })).logs.filter(
        (log) => log.type === LogTypes.FAILED_API_OPERATION,
      ).length;

    expect((await request("/roles")).status).toBe(429);
    expect(await failed()).toBe(0);

    // Other failures are still logged.
    expect((await request("/roles", { token: null })).status).toBe(401);
    expect(await failed()).toBe(1);
  });

  it("logs a reached limit at most once a minute", async () => {
    const { data, request } = await setup({
      rateLimit: limiter(blocked),
      tier: "standard",
    });
    const reached = async () =>
      (await data.logs.list("tenantId", { per_page: 50 })).logs.filter(
        (log) => log.type === LogTypes.API_LIMIT,
      );

    await request("/roles");
    await request("/roles");
    expect(await reached()).toHaveLength(1);
    expect((await reached())[0]!.description).toBe(
      "Management API rate limit exceeded (read)",
    );

    vi.setSystemTime(clock + MINUTE + 1);
    await request("/roles");
    expect(await reached()).toHaveLength(2);
  });

  it("still answers 429 when the log cannot be written", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { data, request } = await setup({
      rateLimit: limiter(blocked),
      tier: "standard",
    });
    vi.spyOn(data.logs, "create").mockRejectedValue(new Error("logs offline"));

    expect((await request("/roles")).status).toBe(429);
  });

  it("reads the tier once a minute, and then sees a change", async () => {
    let reads = 0;
    const { rateLimit, data, request } = await setup({
      tier: "standard",
      onTenantRead: () => reads++,
    });

    await request("/roles");
    const first = reads;
    await request("/roles");
    await request("/roles");
    expect(first).toBe(1);
    expect(reads).toBe(1);

    await data.tenants.update("tenantId", {
      management_api_rate_limit: "high",
    });
    await request("/roles");
    vi.setSystemTime(clock + MINUTE + 1);
    await request("/roles");

    expect(rateLimit.calls.map((call) => call.scope)).toEqual([
      ...Array(4).fill("management-api:standard:read"),
      "management-api:high:read",
    ]);
    expect(reads).toBe(2);
  });

  it("does not count requests that fail authentication", async () => {
    const { rateLimit, request } = await setup({ tier: "standard" });

    expect((await request("/roles", { token: null })).status).toBe(401);
    expect(
      (await request("/roles", { token: { tenant_id: "other" } })).status,
    ).toBe(403);
    await request("/spec", { token: null });

    expect(rateLimit.calls).toEqual([]);
  });

  it("exempts control-plane callers, but not organization-scoped ones", async () => {
    const { rateLimit, request } = await setup({
      rateLimit: limiter(blocked),
      tier: "standard",
      controlPlaneTenantId: "control_plane",
    });

    const operator = await request("/roles", {
      token: { tenant_id: "control_plane" },
    });
    expect(operator.status).toBe(200);
    expect(rateLimit.calls).toEqual([]);

    const tenantAdmin = await request("/roles", {
      token: {
        tenant_id: "control_plane",
        org_id: "org_1",
        org_name: "tenantId",
      },
    });
    expect(tenantAdmin.status).toBe(429);
  });

  it("lets requests through when the limiter fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { request } = await setup({
      rateLimit: limiter(() => {
        throw new Error("limiter offline");
      }),
      tier: "standard",
    });

    expect((await request("/roles")).status).toBe(200);
    expect(log).toHaveBeenCalledWith(
      "Management API rate limit check failed:",
      expect.any(Error),
    );
  });

  describe("PATCH /tenants/settings", () => {
    const patch = (
      request: Awaited<ReturnType<typeof setup>>["request"],
      token: Parameters<typeof getAdminToken>[0],
      value: string | null,
    ) =>
      request("/tenants/settings", {
        method: "PATCH",
        token,
        body: { management_api_rate_limit: value, friendly_name: "Renamed" },
      });

    it("refuses a tenant that changes or clears its own tier", async () => {
      const { data, request } = await setup({
        tier: "standard",
        controlPlaneTenantId: "control_plane",
      });
      const tenant = { tenant_id: "tenantId" };

      expect((await patch(request, tenant, "high")).status).toBe(403);
      expect((await patch(request, tenant, null)).status).toBe(403);
      // The admin UI sends the whole record back.
      expect((await patch(request, tenant, "standard")).status).toBe(200);
      expect(
        (await data.tenants.get("tenantId"))!.management_api_rate_limit,
      ).toBe("standard");
    });

    it("lets the control plane change and clear it", async () => {
      const { data, request } = await setup({
        tier: "standard",
        controlPlaneTenantId: "control_plane",
      });
      const operator = { tenant_id: "control_plane" };
      const stored = async () =>
        (await data.tenants.get("tenantId"))!.management_api_rate_limit;

      expect((await patch(request, operator, "high")).status).toBe(200);
      expect(await stored()).toBe("high");
      expect((await patch(request, operator, null)).status).toBe(200);
      expect(await stored()).toBeUndefined();
    });

    it("refuses a name that cannot be a tier", async () => {
      const { request } = await setup();
      const response = await patch(
        request,
        { tenant_id: "tenantId" },
        "a:write",
      );
      expect(response.status).toBe(400);
    });
  });
});
