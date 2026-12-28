import { describe, it, expect, vi, beforeEach } from "vitest";

// The provider builds an Auth0 ManagementClient through `./authProvider`,
// which pulls in auth0-spa-js and reads browser auth state. Stub the whole
// module so these tests only exercise the mapping layer.
const { managementClient } = vi.hoisted(() => ({
  managementClient: {
    users: { list: vi.fn(), get: vi.fn() },
    resourceServers: { get: vi.fn(), update: vi.fn() },
    connections: { update: vi.fn() },
    prompts: { partials: { get: vi.fn(), set: vi.fn() } },
    tenants: { settings: { get: vi.fn(), update: vi.fn() } },
    branding: {
      get: vi.fn(),
      update: vi.fn(),
      themes: { getDefault: vi.fn() },
    },
  },
}));

vi.mock("./authProvider", () => ({
  createManagementClient: vi.fn(async () => managementClient),
  resolveAccessToken: vi.fn(async () => "test-token"),
}));

import auth0DataProvider from "./auth0DataProvider";

const API_URL = "https://api.example.com";
const TENANT_ID = "tenant-1";
// react-admin always sends a sort order; an empty field means "no sort".
const NO_SORT = { field: "", order: "ASC" } as const;

interface HttpCall {
  url: string;
  options?: RequestInit;
}

/**
 * Minimal stand-in for `fetchUtils.fetchJson`: records every call and returns
 * whatever the handler produces as the parsed `json` body.
 */
function createHttpClient(handler: (call: HttpCall) => unknown, status = 200) {
  const calls: HttpCall[] = [];
  const client = async (url: string, options?: RequestInit) => {
    calls.push({ url, options });
    return {
      status,
      headers: new Headers(),
      body: "",
      json: handler({ url, options }),
    };
  };
  return { client, calls };
}

function bodyOf(call: HttpCall | undefined): Record<string, unknown> {
  const body = call?.options?.body;
  if (typeof body !== "string") {
    throw new Error("expected a string request body");
  }
  return JSON.parse(body);
}

function headerOf(call: HttpCall | undefined, name: string): string | null {
  const headers = call?.options?.headers;
  return new Headers(headers).get(name);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getList", () => {
  it.each(["hooks", "forms"])(
    "paginates %s for the unified Triggers page",
    async (resource) => {
      const record =
        resource === "hooks"
          ? {
              hook_id: "h_201",
              trigger_id: "post-user-login",
              code_id: "act_1",
            }
          : { id: "form_201", name: "Profile" };
      const { client, calls } = createHttpClient(() => ({
        [resource]: [record],
        total: 450,
      }));
      const provider = auth0DataProvider(API_URL, client, TENANT_ID);
      const result = await provider.getList(resource, {
        pagination: { page: 2, perPage: 200 },
        sort: { field: "priority", order: "DESC" },
        filter: { q: "example" },
      });
      const url = new URL(calls[0].url);
      expect(url.pathname).toBe(`/api/v2/${resource}`);
      expect(Object.fromEntries(url.searchParams)).toEqual({
        include_totals: "true",
        page: "1",
        per_page: "200",
        sort: "priority:-1",
        q: "example",
      });
      expect(result).toEqual({
        data: [{ ...record, id: resource === "hooks" ? "h_201" : "form_201" }],
        total: 450,
      });
    },
  );

  it("maps pagination, sort and filters onto management-api query params", async () => {
    const { client, calls } = createHttpClient(() => ({
      proxy_routes: [{ id: "route-1" }, { id: "route-2" }],
      total: 7,
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("proxy-routes", {
      pagination: { page: 2, perPage: 25 },
      sort: { field: "name", order: "DESC" },
      filter: { q: "foo", enabled: true },
    });

    const url = new URL(calls[0].url);
    expect(url.pathname).toBe("/api/v2/proxy-routes");
    // react-admin pages are 1-based, the management API is 0-based.
    expect(url.searchParams.get("page")).toBe("1");
    expect(url.searchParams.get("per_page")).toBe("25");
    expect(url.searchParams.get("include_totals")).toBe("true");
    expect(url.searchParams.get("sort")).toBe("name:-1");
    expect(url.searchParams.get("q")).toBe("foo");
    // Non-`q` filter entries pass through as plain query params.
    expect(url.searchParams.get("enabled")).toBe("true");
    expect(headerOf(calls[0], "tenant-id")).toBe(TENANT_ID);

    expect(result).toEqual({
      data: [{ id: "route-1" }, { id: "route-2" }],
      total: 7,
    });
  });

  it("encodes an ascending sort as `field:1` and omits it when unset", async () => {
    const { client, calls } = createHttpClient(() => ({ proxy_routes: [] }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.getList("proxy-routes", {
      pagination: { page: 1, perPage: 10 },
      sort: { field: "name", order: "ASC" },
      filter: {},
    });
    expect(new URL(calls[0].url).searchParams.get("sort")).toBe("name:1");

    await provider.getList("proxy-routes", {
      pagination: { page: 1, perPage: 10 },
      sort: NO_SORT,
      filter: {},
    });
    expect(new URL(calls[1].url).searchParams.has("sort")).toBe(false);
  });

  it("reads the list off the snake_cased response key and totals a bare array", async () => {
    const { client } = createHttpClient(({ url }) =>
      url.includes("/permissions")
        ? [{ id: "p_1" }, { id: "p_2" }]
        : { proxy_routes: [{ id: "route-1" }], total: 1 },
    );
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);
    const params = {
      pagination: { page: 1, perPage: 10 },
      sort: NO_SORT,
      filter: {},
    };

    // Hyphenated resource, snake_cased response key.
    expect(await provider.getList("proxy-routes", params)).toEqual({
      data: [{ id: "route-1" }],
      total: 1,
    });

    // Some endpoints answer with a bare array and no envelope.
    expect(await provider.getList("users/auth0|1/permissions", params)).toEqual(
      {
        data: [{ id: "p_1" }, { id: "p_2" }],
        total: 2,
      },
    );
  });

  it("rewrites resource names that differ from their API path", async () => {
    const { client, calls } = createHttpClient(() => ({ actions: [] }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.getList("actions", {
      pagination: { page: 1, perPage: 10 },
      sort: NO_SORT,
      filter: {},
    });

    expect(new URL(calls[0].url).pathname).toBe("/api/v2/actions/actions");
  });

  it("uses `length` as the total when the users API sends no `total`", async () => {
    managementClient.users.list.mockResolvedValue({
      response: {
        users: [{ user_id: "auth0|1" }, { user_id: "auth0|2" }],
        start: 0,
        limit: 2,
        length: 60,
      },
    });
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("users", {
      pagination: { page: 1, perPage: 2 },
      sort: NO_SORT,
      filter: {},
    });

    expect(result.total).toBe(60);
  });

  it("merges extra user filters into the Lucene query and escapes them", async () => {
    managementClient.users.list.mockResolvedValue({
      response: { users: [{ user_id: "auth0|1", email: "a@b.com" }], total: 3 },
    });
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("users", {
      pagination: { page: 2, perPage: 10 },
      sort: { field: "created_at", order: "DESC" },
      filter: { q: 'email:"a@b.com"', name: 'O"Brien (test)' },
    });

    expect(managementClient.users.list).toHaveBeenCalledWith({
      page: 1,
      per_page: 10,
      sort: "created_at:-1",
      q: 'email:"a@b.com" name:"O\\"Brien \\(test\\)"',
      include_totals: true,
    });
    // The list id comes from `user_id`, not from a missing `id`.
    expect(result).toEqual({
      data: [{ id: "auth0|1", user_id: "auth0|1", email: "a@b.com" }],
      total: 3,
    });
  });

  it("drops empty user filter values and sends no query when nothing is set", async () => {
    managementClient.users.list.mockResolvedValue({
      response: [{ user_id: "auth0|1" }],
    });
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("users", {
      pagination: { page: 1, perPage: 10 },
      sort: NO_SORT,
      filter: { name: "", org_id: null, email: "x@y.z" },
    });

    expect(managementClient.users.list.mock.calls[0][0]).toMatchObject({
      q: 'email:"x@y.z"',
      sort: undefined,
    });

    // A bare array response is passed straight through.
    expect(result).toEqual({
      data: [{ id: "auth0|1", user_id: "auth0|1" }],
      total: 1,
    });

    await provider.getList("users", {
      pagination: { page: 1, perPage: 10 },
      sort: NO_SORT,
      filter: {},
    });
    expect(managementClient.users.list.mock.calls[1][0].q).toBeUndefined();
  });
});

describe("getList for logs", () => {
  const log = { log_id: "log_1", type: "s", date: "2026-12-16T08:00:00Z" };

  it("asks for the total by default", async () => {
    const { client, calls } = createHttpClient(() => ({
      logs: [log],
      total: 42,
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);
    const result = await provider.getList("logs", {
      pagination: { page: 1, perPage: 8 },
      sort: { field: "date", order: "DESC" },
      filter: {},
    });
    expect(new URL(calls[0].url).searchParams.get("include_totals")).toBe(
      "true",
    );
    expect(result.total).toBe(42);
  });

  it("skips the count when meta.includeTotals is false", async () => {
    const { client, calls } = createHttpClient(() => ({ logs: [log] }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);
    const result = await provider.getList("logs", {
      pagination: { page: 1, perPage: 1 },
      sort: { field: "date", order: "DESC" },
      filter: { type: "s" },
      meta: { includeTotals: false },
    });
    expect(new URL(calls[0].url).searchParams.get("include_totals")).toBe(
      "false",
    );
    expect(result).toEqual({
      data: [{ ...log, id: "log_1" }],
      pageInfo: { hasNextPage: true, hasPreviousPage: false },
    });
  });
});

describe("getList for the virtual resource-server-scopes resource", () => {
  const scopes = [
    { value: "read:users", description: "Read users" },
    { value: "write:users", description: "Write users" },
    { value: "write:clients", description: "Write clients" },
  ];

  it("returns nothing when the parent resource server is not in the filter", async () => {
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    expect(
      await provider.getList("resource-server-scopes", {
        pagination: { page: 1, perPage: 10 },
        sort: NO_SORT,
        filter: {},
      }),
    ).toEqual({ data: [], total: 0 });
    expect(managementClient.resourceServers.get).not.toHaveBeenCalled();
  });

  it("ids each scope by parent and value", async () => {
    managementClient.resourceServers.get.mockResolvedValue({
      response: { scopes },
    });
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("resource-server-scopes", {
      pagination: { page: 1, perPage: 10 },
      sort: { field: "value", order: "ASC" },
      filter: { resource_server_id: "rs_1" },
    });

    expect(managementClient.resourceServers.get).toHaveBeenCalledWith("rs_1");
    expect(result.total).toBe(3);
    expect(result.data.map((s: { id: string }) => s.id)).toEqual([
      "rs_1:read:users",
      "rs_1:write:clients",
      "rs_1:write:users",
    ]);
  });

  it("searches, sorts and pages the scopes client-side", async () => {
    managementClient.resourceServers.get.mockResolvedValue({ scopes });
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    // `q` matches on value or description.
    const searched = await provider.getList("resource-server-scopes", {
      pagination: { page: 1, perPage: 10 },
      sort: { field: "value", order: "DESC" },
      filter: { resource_server_id: "rs_1", q: "clients" },
    });
    expect(searched.data.map((s: { value: string }) => s.value)).toEqual([
      "write:clients",
    ]);
    expect(searched.total).toBe(1);

    // The total counts matches, not the returned page.
    const paged = await provider.getList("resource-server-scopes", {
      pagination: { page: 2, perPage: 2 },
      sort: { field: "value", order: "DESC" },
      filter: { resource_server_id: "rs_1" },
    });
    expect(paged.data.map((s: { value: string }) => s.value)).toEqual([
      "read:users",
    ]);
    expect(paged.total).toBe(3);
  });
});

describe("getOne", () => {
  it("unwraps the SDK envelope and ids a user by user_id", async () => {
    managementClient.users.get.mockResolvedValue({
      response: { user_id: "auth0|1", email: "a@b.com" },
    });
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    expect(await provider.getOne("users", { id: "auth0|1" })).toEqual({
      data: { id: "auth0|1", user_id: "auth0|1", email: "a@b.com" },
    });
    expect(managementClient.users.get).toHaveBeenCalledWith("auth0|1");
  });

  it("fetches other resources over HTTP with the tenant header", async () => {
    const { client, calls } = createHttpClient(() => ({
      id: "route-1",
      name: "Route",
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getOne("proxy-routes", { id: "route-1" });

    expect(calls[0].url).toBe(`${API_URL}/api/v2/proxy-routes/route-1`);
    expect(headerOf(calls[0], "tenant-id")).toBe(TENANT_ID);
    expect(result).toEqual({ data: { id: "route-1", name: "Route" } });
  });

  it("splits a scope id on the first colon so scope values may contain colons", async () => {
    managementClient.resourceServers.get.mockResolvedValue({
      response: { scopes: [{ value: "read:users", description: "Read" }] },
    });
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    expect(
      await provider.getOne("resource-server-scopes", {
        id: "rs_1:read:users",
      }),
    ).toEqual({
      data: {
        id: "rs_1:read:users",
        resource_server_id: "rs_1",
        value: "read:users",
        description: "Read",
      },
    });
  });

  it("rejects a scope id with no parent and an unknown scope value", async () => {
    managementClient.resourceServers.get.mockResolvedValue({
      response: { scopes: [{ value: "read:users" }] },
    });
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await expect(
      provider.getOne("resource-server-scopes", { id: "no-colon" }),
    ).rejects.toThrow("Invalid scope id");
    await expect(
      provider.getOne("resource-server-scopes", { id: "rs_1:nope" }),
    ).rejects.toThrow('Scope "nope" not found');
  });
});

describe("update", () => {
  it("strips server-owned fields but keeps nulls as explicit unsets", async () => {
    const { client, calls } = createHttpClient(() => ({
      hook_id: "hook-1",
      name: "New",
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.update("hooks", {
      id: "hook-1",
      previousData: { id: "hook-1" },
      data: {
        id: "hook-1",
        tenant_id: "tenant-1",
        created_at: "2026-01-01",
        updated_at: "2026-01-02",
        identities: [],
        connections: [],
        user_id: "auth0|1",
        last_login: "2026-01-03",
        provider: "auth2",
        name: "New",
        // null survives: PATCH uses it to clear the field.
        description: null,
        // undefined is dropped: the form simply never touched it.
        script: undefined,
      },
    });

    expect(calls[0].options?.method).toBe("PATCH");
    expect(bodyOf(calls[0])).toEqual({ name: "New", description: null });
    // The response carries no `id`, so the singular `<resource>_id` is used.
    expect(result.data.id).toBe("hook-1");
  });

  it("prefers an id already present on the response", async () => {
    const { client } = createHttpClient(() => ({ id: "hook-1", name: "New" }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.update("hooks", {
      id: "hook-1",
      previousData: {},
      data: { name: "New" },
    });

    expect(result.data).toEqual({ id: "hook-1", name: "New" });
  });
});

describe("update for connections", () => {
  const stored = {
    id: "con_1",
    name: "microsoft",
    strategy: "microsoftlive",
    options: {
      client_id: "abc",
      client_secret_hint: "mvi8••••",
      disable_signup: false,
    },
    scope: "shared",
    override: "none",
    is_system: true,
    enforce: false,
  };

  it("sends only the fields the form changed", async () => {
    managementClient.connections.update.mockResolvedValue({
      ...stored,
      display_name: "Microsoft",
    });
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.update("connections", {
      id: "con_1",
      previousData: stored,
      data: { ...stored, display_name: "Microsoft" },
    });

    expect(managementClient.connections.update).toHaveBeenCalledWith("con_1", {
      display_name: "Microsoft",
    });
  });

  it("sends a changed options object whole", async () => {
    managementClient.connections.update.mockResolvedValue(stored);
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);
    const options = { ...stored.options, disable_signup: true };

    await provider.update("connections", {
      id: "con_1",
      previousData: stored,
      data: { ...stored, options },
    });

    expect(managementClient.connections.update).toHaveBeenCalledWith("con_1", {
      options,
    });
  });

  it("skips the request when nothing changed", async () => {
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.update("connections", {
      id: "con_1",
      previousData: stored,
      data: { ...stored },
    });

    expect(managementClient.connections.update).not.toHaveBeenCalled();
    expect(result.data).toEqual(stored);
  });
});

describe("update for the settings resource", () => {
  it("sends config_sync to the tenant settings endpoint", async () => {
    managementClient.tenants.settings.update.mockResolvedValue({
      friendly_name: "Tenant",
      config_sync: "synced",
    });
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.update("settings", {
      id: "settings",
      previousData: { id: "settings", config_sync: "inherit-on-read" },
      data: { id: "settings", friendly_name: "Tenant", config_sync: "synced" },
    });

    expect(managementClient.tenants.settings.update).toHaveBeenCalledWith(
      expect.objectContaining({ config_sync: "synced" }),
    );
    expect(result.data).toMatchObject({
      id: "settings",
      config_sync: "synced",
    });
  });
});

describe("update for the branding resource", () => {
  it("returns the saved branding with the theme and inherited values merged in", async () => {
    // The PATCH answers with the tenant's own row only.
    managementClient.branding.update.mockResolvedValue({
      dark_mode: "light",
    });
    managementClient.branding.themes.getDefault.mockResolvedValue({
      themeId: "default",
      displayName: "Control plane",
    });
    const { client } = createHttpClient(({ url }) =>
      url.endsWith("/api/v2/branding/inherited")
        ? {
            control_plane_tenant_id: "main",
            inherited: {
              branding: {
                colors: { page_background: { type: "linear-gradient" } },
              },
              theme: { displayName: "Control plane" },
              universal_login_template: null,
            },
            own: {
              branding: true,
              theme: false,
              universal_login_template: false,
            },
          }
        : {},
    );
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.update("branding", {
      id: "branding",
      previousData: { id: "branding" },
      data: { id: "branding", dark_mode: "light" },
    });

    // Not saved with this edit, yet still in the form afterwards.
    expect(result.data).toMatchObject({
      id: "branding",
      dark_mode: "light",
      colors: { page_background: { type: "linear-gradient" } },
      themes: { displayName: "Control plane" },
    });
  });
});

describe("update for the branding resource when only the theme changed", () => {
  it("saves the theme without sending an empty branding PATCH", async () => {
    managementClient.branding.get.mockResolvedValue({});
    const { client, calls } = createHttpClient(({ url }) =>
      url.endsWith("/api/v2/branding/themes/default")
        ? { themeId: "default", colors: { primary_button: "#24292F" } }
        : {},
    );
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.update("branding", {
      id: "branding",
      previousData: { id: "branding" },
      data: {
        id: "branding",
        themes: { colors: { primary_button: "#24292F" } },
      },
    });

    expect(managementClient.branding.update).not.toHaveBeenCalled();
    expect(managementClient.branding.get).toHaveBeenCalled();
    const themeCall = calls.find((c) =>
      c.url.endsWith("/api/v2/branding/themes/default"),
    );
    expect(themeCall?.options?.method).toBe("PATCH");
    expect(bodyOf(themeCall)).toEqual({
      colors: { primary_button: "#24292F" },
    });
    expect(result.data).toMatchObject({
      id: "branding",
      themes: { colors: { primary_button: "#24292F" } },
    });
  });
});

describe("update for the branding resource when re-reading fails", () => {
  it("reports the save with the saved row", async () => {
    managementClient.branding.update.mockResolvedValue({ dark_mode: "dark" });
    managementClient.branding.themes.getDefault.mockRejectedValue(
      Object.assign(new Error("boom"), { statusCode: 500 }),
    );
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await provider.update("branding", {
      id: "branding",
      previousData: {
        id: "branding",
        colors: { primary: "#111111", page_background: { type: "solid" } },
      },
      data: { id: "branding", colors: { primary: "#222222" } },
    });

    expect(result.data).toMatchObject({ id: "branding", dark_mode: "dark" });
  });
});

describe("tenant settings and the control plane's sync fields", () => {
  const CP_STATUS = {
    tenant_id: TENANT_ID,
    parent_tenant_id: "control-plane",
    config_sync: "synced",
  };

  /** A client that answers the control plane routes and can fail the PATCH. */
  function controlPlaneClient(options: { patchStatus?: number } = {}) {
    const calls: HttpCall[] = [];
    const client = async (url: string, init?: RequestInit) => {
      calls.push({ url, options: init });
      if (url.endsWith("/config-sync")) {
        return {
          status: 200,
          headers: new Headers(),
          body: "",
          json: CP_STATUS,
        };
      }
      if (init?.method === "PATCH" && options.patchStatus) {
        throw Object.assign(new Error("failed"), {
          status: options.patchStatus,
        });
      }
      return {
        status: 200,
        headers: new Headers(),
        body: "",
        json: { ...CP_STATUS, ...JSON.parse(String(init?.body ?? "{}")) },
      };
    };
    return { client, calls };
  }

  const tenantRow = {
    id: TENANT_ID,
    friendly_name: "Tenant",
    config_sync: "inherit-on-read",
    parent_tenant_id: null,
  };

  it("shows the control plane's mode and parent, not the tenant's own copy", async () => {
    managementClient.tenants.settings.get.mockResolvedValue(tenantRow);
    const { client, calls } = controlPlaneClient();
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const { data } = await provider.getOne("settings", { id: "settings" });

    expect(data).toMatchObject({
      config_sync: "synced",
      parent_tenant_id: "control-plane",
      _control_plane_sync: true,
    });
    expect(calls[0]!.url).toBe(
      `${API_URL}/api/v2/tenants/${TENANT_ID}/config-sync`,
    );
    expect(headerOf(calls[0], "tenant-id")).toBeNull();
  });

  it("leaves the record alone when the control plane cannot be read", async () => {
    managementClient.tenants.settings.get.mockResolvedValue(tenantRow);
    const client = async () => {
      throw Object.assign(new Error("not found"), { status: 404 });
    };
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const { data } = await provider.getOne("settings", { id: "settings" });

    expect(data).toEqual({ ...tenantRow, id: "settings" });
  });

  it("does not look up a mode for the control plane itself", async () => {
    managementClient.tenants.settings.get.mockResolvedValue({
      ...tenantRow,
      is_control_plane: true,
    });
    const { client, calls } = controlPlaneClient();
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.getOne("settings", { id: "settings" });

    expect(calls).toHaveLength(0);
  });

  it("saves a changed mode on the control plane and keeps it out of the tenant's settings", async () => {
    managementClient.tenants.settings.update.mockResolvedValue({
      ...tenantRow,
      friendly_name: "Renamed",
    });
    const { client, calls } = controlPlaneClient();
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.update("settings", {
      id: "settings",
      previousData: {
        id: "settings",
        config_sync: "inherit-on-read",
        parent_tenant_id: null,
        _control_plane_sync: true,
      },
      data: {
        id: "settings",
        friendly_name: "Renamed",
        config_sync: "synced",
        parent_tenant_id: null,
        _control_plane_sync: true,
      },
    });

    const patch = calls.find((c) => c.options?.method === "PATCH");
    expect(patch!.url).toBe(`${API_URL}/api/v2/tenants/${TENANT_ID}`);
    expect(headerOf(patch, "tenant-id")).toBeNull();
    expect(bodyOf(patch)).toEqual({ config_sync: "synced" });
    const sent = managementClient.tenants.settings.update.mock.calls[0]![0];
    expect(sent).toEqual({ friendly_name: "Renamed" });
    expect(result.data).toMatchObject({
      config_sync: "synced",
      _control_plane_sync: true,
    });
  });

  it("changes nothing on the control plane when the mode and parent are untouched", async () => {
    managementClient.tenants.settings.update.mockResolvedValue(tenantRow);
    const { client, calls } = controlPlaneClient();
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);
    const record = {
      id: "settings",
      friendly_name: "Tenant",
      config_sync: "synced",
      parent_tenant_id: "control-plane",
      _control_plane_sync: true,
    };

    const result = await provider.update("settings", {
      id: "settings",
      previousData: record,
      data: { ...record, friendly_name: "Renamed" },
    });

    expect(calls.filter((c) => c.options?.method === "PATCH")).toHaveLength(0);
    // The tenant's own worker would refuse a value that differs from its copy,
    // so the unchanged mode is not sent there either.
    expect(managementClient.tenants.settings.update.mock.calls[0]![0]).toEqual({
      friendly_name: "Renamed",
    });
    expect(result.data).toMatchObject({
      config_sync: "synced",
      parent_tenant_id: "control-plane",
    });
  });

  it("shows a mode the control plane has not stored as inherit-on-read, and keeps one it has", async () => {
    managementClient.tenants.settings.update.mockResolvedValue(tenantRow);
    const answer = (config_sync: string | null) => async (url: string) => ({
      status: 200,
      headers: new Headers(),
      body: "",
      json: url.endsWith("/config-sync")
        ? CP_STATUS
        : { ...CP_STATUS, config_sync, parent_tenant_id: "control-plane" },
    });
    const change = (client: ReturnType<typeof answer>) =>
      auth0DataProvider(API_URL, client, TENANT_ID).update("settings", {
        id: "settings",
        previousData: {
          id: "settings",
          config_sync: "inherit-on-read",
          parent_tenant_id: null,
          _control_plane_sync: true,
        },
        data: {
          id: "settings",
          config_sync: "inherit-on-read",
          parent_tenant_id: "control-plane",
          _control_plane_sync: true,
        },
      });

    expect((await change(answer(null))).data.config_sync).toBe(
      "inherit-on-read",
    );
    expect((await change(answer("synced"))).data.config_sync).toBe("synced");
    expect((await change(answer("detached"))).data.config_sync).toBe(
      "detached",
    );
  });

  it("reads and saves the control plane's record with the control plane client, not the tenant's", async () => {
    managementClient.tenants.settings.get.mockResolvedValue(tenantRow);
    managementClient.tenants.settings.update.mockResolvedValue(tenantRow);
    // The tenant's client holds a token scoped to the tenant's organization,
    // which the control plane refuses for the sync mode and the parent.
    const tenantClient = createHttpClient(() => {
      throw new Error("the tenant's client must not be used for these calls");
    });
    const controlPlane = controlPlaneClient();
    const provider = auth0DataProvider(
      API_URL,
      tenantClient.client,
      TENANT_ID,
      undefined,
      controlPlane.client,
    );

    const { data } = await provider.getOne("settings", { id: "settings" });
    expect(data).toMatchObject({ config_sync: "synced" });

    await provider.update("settings", {
      id: "settings",
      previousData: { ...data },
      data: { ...data, config_sync: "inherit-on-read" },
    });

    expect(tenantClient.calls).toHaveLength(0);
    expect(controlPlane.calls.map((c) => c.options?.method ?? "GET")).toEqual([
      "GET",
      "PATCH",
    ]);
  });

  it("addresses the control plane's record on the control plane's host when the tenant has its own", async () => {
    managementClient.tenants.settings.get.mockResolvedValue(tenantRow);
    managementClient.tenants.settings.update.mockResolvedValue(tenantRow);
    const CONTROL_PLANE_URL = "https://control.example.com";
    const TENANT_URL = `https://${TENANT_ID}.control.example.com`;
    const tenantClient = createHttpClient(() => ({}));
    const controlPlane = controlPlaneClient();
    const provider = auth0DataProvider(
      TENANT_URL,
      tenantClient.client,
      TENANT_ID,
      undefined,
      controlPlane.client,
      CONTROL_PLANE_URL,
    );

    const { data } = await provider.getOne("settings", { id: "settings" });
    await provider.update("settings", {
      id: "settings",
      previousData: { ...data },
      data: { ...data, config_sync: "inherit-on-read" },
    });

    expect(controlPlane.calls.map((c) => c.url)).toEqual([
      `${CONTROL_PLANE_URL}/api/v2/tenants/${TENANT_ID}/config-sync`,
      `${CONTROL_PLANE_URL}/api/v2/tenants/${TENANT_ID}`,
    ]);
  });

  it("clears the parent with null", async () => {
    managementClient.tenants.settings.update.mockResolvedValue(tenantRow);
    const { client, calls } = controlPlaneClient();
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.update("settings", {
      id: "settings",
      previousData: {
        id: "settings",
        config_sync: "synced",
        parent_tenant_id: "control-plane",
        _control_plane_sync: true,
      },
      data: {
        id: "settings",
        config_sync: "synced",
        parent_tenant_id: "",
        _control_plane_sync: true,
      },
    });

    const patch = calls.find((c) => c.options?.method === "PATCH");
    expect(bodyOf(patch)).toEqual({ parent_tenant_id: null });
  });

  it.each([404, 405])(
    "falls back to the tenant's own settings when the control plane answers %i",
    async (status) => {
      managementClient.tenants.settings.update.mockResolvedValue(tenantRow);
      const { client } = controlPlaneClient({ patchStatus: status });
      const provider = auth0DataProvider(API_URL, client, TENANT_ID);

      await provider.update("settings", {
        id: "settings",
        previousData: {
          id: "settings",
          config_sync: "inherit-on-read",
          _control_plane_sync: true,
        },
        data: {
          id: "settings",
          config_sync: "synced",
          _control_plane_sync: true,
        },
      });

      expect(
        managementClient.tenants.settings.update.mock.calls[0]![0],
      ).toEqual({ config_sync: "synced" });
    },
  );

  it.each([404, 405])(
    "falls back when the admin's own client reports %i as httpStatus",
    async (httpStatus) => {
      managementClient.tenants.settings.update.mockResolvedValue(tenantRow);
      const client = async (url: string, init?: RequestInit) => {
        if (url.endsWith("/config-sync")) {
          return {
            status: 200,
            headers: new Headers(),
            body: "",
            json: CP_STATUS,
          };
        }
        if (init?.method === "PATCH") {
          throw Object.assign(new Error("failed"), { httpStatus });
        }
        return { status: 200, headers: new Headers(), body: "", json: {} };
      };
      const provider = auth0DataProvider(API_URL, client, TENANT_ID);

      await provider.update("settings", {
        id: "settings",
        previousData: {
          id: "settings",
          config_sync: "inherit-on-read",
          _control_plane_sync: true,
        },
        data: {
          id: "settings",
          config_sync: "synced",
          _control_plane_sync: true,
        },
      });

      expect(
        managementClient.tenants.settings.update.mock.calls[0]![0],
      ).toEqual({ config_sync: "synced" });
    },
  );

  it("does not hide a refusal from the control plane", async () => {
    const { client } = controlPlaneClient({ patchStatus: 403 });
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await expect(
      provider.update("settings", {
        id: "settings",
        previousData: {
          id: "settings",
          config_sync: "inherit-on-read",
          _control_plane_sync: true,
        },
        data: {
          id: "settings",
          config_sync: "synced",
          _control_plane_sync: true,
        },
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(managementClient.tenants.settings.update).not.toHaveBeenCalled();
  });
});

describe("directoryProvisioning", () => {
  it("calls the connection's directory provisioning routes", async () => {
    const { client, calls } = createHttpClient(() => ({ groups: [] }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);
    const base = `${API_URL}/api/v2/connections/con_1/directory-provisioning`;

    await provider.directoryProvisioning("con_1");
    expect(
      await provider.directoryProvisioning("con_1", {
        path: "synchronized-groups",
        query: { take: 100, from: "a b" },
      }),
    ).toEqual({ groups: [] });
    await provider.directoryProvisioning("con_1", {
      method: "PATCH",
      body: { synchronize_groups: "all" },
    });

    expect(calls.map((call) => call.url)).toEqual([
      base,
      expect.stringMatching(/\/synchronized-groups\?.*take=100/),
      base,
    ]);
    expect(bodyOf(calls[2])).toEqual({ synchronize_groups: "all" });
  });
});

describe("createTenantOperation", () => {
  it("posts the kind with its input, and omits input when there is none", async () => {
    const { client, calls } = createHttpClient(() => ({ id: "op_1" }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.createTenantOperation("acme", "sync-defaults", {
      dry_run: true,
    });
    await provider.createTenantOperation("acme", "upgrade");

    expect(calls[0]!.url).toBe(`${API_URL}/api/v2/tenants/acme/operations`);
    expect(bodyOf(calls[0])).toEqual({
      kind: "sync-defaults",
      input: { dry_run: true },
    });
    expect(bodyOf(calls[1])).toEqual({ kind: "upgrade" });
  });
});

describe("setTenantRateLimit", () => {
  it("patches the control plane's record, with null for no limit", async () => {
    const { client, calls } = createHttpClient(() => ({ id: "acme" }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.setTenantRateLimit("acme", "standard");
    await provider.setTenantRateLimit("acme", null);

    expect(calls[0]!.url).toBe(`${API_URL}/api/v2/tenants/acme`);
    expect(calls[0]!.options?.method).toBe("PATCH");
    expect(bodyOf(calls[0])).toEqual({ management_api_rate_limit: "standard" });
    expect(bodyOf(calls[1])).toEqual({ management_api_rate_limit: null });
  });
});

describe("config inheritance endpoints", () => {
  it("reads the sync status of a tenant", async () => {
    const status = { tenant_id: "acme", drifted: false, inherited: {} };
    const { client, calls } = createHttpClient(() => status);
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    expect(await provider.getConfigSyncStatus("acme")).toEqual(status);
    expect(calls[0]!.url).toBe(`${API_URL}/api/v2/tenants/acme/config-sync`);
  });

  it("lists, creates, pauses and resumes config-sync rollouts", async () => {
    const { client, calls } = createHttpClient(() => ({ id: "r1" }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.listRollouts({ status: "paused" });
    await provider.createRollout({ canary: 1, waves: [100], dry_run: true });
    await provider.pauseRollout("r1", "looking");
    await provider.resumeRollout("r1");

    expect(calls[0]!.url).toContain("/api/v2/rollouts?");
    expect(calls[0]!.url).toContain("kind=config-sync");
    expect(calls[0]!.url).toContain("status=paused");
    expect(bodyOf(calls[1])).toEqual({
      canary: 1,
      waves: [100],
      dry_run: true,
    });
    expect(calls[2]!.url).toBe(`${API_URL}/api/v2/rollouts/r1/pause`);
    expect(bodyOf(calls[2])).toEqual({ reason: "looking" });
    expect(calls[3]!.url).toBe(`${API_URL}/api/v2/rollouts/r1/resume`);
  });
});

describe("create", () => {
  it("drops null and undefined form values but keeps falsy ones", async () => {
    const { client, calls } = createHttpClient(() => ({ hook_id: "hook-1" }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.create("hooks", {
      data: {
        name: "Hook",
        description: null,
        script: undefined,
        enabled: false,
        order: 0,
        notes: "",
      },
    });

    expect(calls[0].url).toBe(`${API_URL}/api/v2/hooks`);
    expect(calls[0].options?.method).toBe("POST");
    expect(bodyOf(calls[0])).toEqual({
      name: "Hook",
      enabled: false,
      order: 0,
      notes: "",
    });
    expect(headerOf(calls[0], "tenant-id")).toBe(TENANT_ID);
    expect(result.data.id).toBe("hook-1");
  });

  it("omits the tenant header when the provider is not tenant-scoped", async () => {
    const { client, calls } = createHttpClient(() => ({ id: "t-1" }));
    const provider = auth0DataProvider(API_URL, client);

    await provider.create("tenants", { data: { name: "t-1" } });

    expect(headerOf(calls[0], "tenant-id")).toBeNull();
  });
});

describe("token-exchange-profiles", () => {
  const profile = (id: string) => ({
    id,
    name: `Profile ${id}`,
    subject_token_type: `urn:acme:${id}`,
    type: "custom_authentication",
  });

  it("follows the checkpoint cursor and pages the result client-side", async () => {
    const { client, calls } = createHttpClient(({ url }) => {
      const from = new URL(url).searchParams.get("from");
      return from === "cursor-2"
        ? { token_exchange_profiles: [profile("tep_3")] }
        : {
            token_exchange_profiles: [profile("tep_1"), profile("tep_2")],
            next: "cursor-2",
          };
    });
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("token-exchange-profiles", {
      pagination: { page: 2, perPage: 2 },
      sort: NO_SORT,
      filter: {},
    });

    expect(calls).toHaveLength(2);
    const first = new URL(calls[0].url);
    expect(first.pathname).toBe("/api/v2/token-exchange-profiles");
    expect(first.searchParams.has("from")).toBe(false);
    expect(first.searchParams.get("take")).toBe("100");
    // No offset pagination params: the endpoint only knows from/take.
    expect(first.searchParams.has("page")).toBe(false);
    expect(new URL(calls[1].url).searchParams.get("from")).toBe("cursor-2");
    expect(headerOf(calls[0], "tenant-id")).toBe(TENANT_ID);

    expect(result.total).toBe(3);
    expect(result.data.map((r) => r.id)).toEqual(["tep_3"]);
  });

  it("searches by subject token type", async () => {
    const { client } = createHttpClient(() => ({
      token_exchange_profiles: [profile("tep_1"), profile("other")],
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("token-exchange-profiles", {
      pagination: { page: 1, perPage: 10 },
      sort: NO_SORT,
      filter: { q: "urn:acme:other" },
    });

    expect(result.data.map((r) => r.id)).toEqual(["other"]);
  });

  it("fetches one profile by id", async () => {
    const { client, calls } = createHttpClient(() => profile("tep_1"));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getOne("token-exchange-profiles", {
      id: "tep_1",
    });

    expect(calls[0].url).toBe(
      `${API_URL}/api/v2/token-exchange-profiles/tep_1`,
    );
    expect(result.data).toEqual(profile("tep_1"));
  });

  it("creates with only the API fields and the custom_authentication type", async () => {
    const { client, calls } = createHttpClient(() => profile("tep_1"));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.create("token-exchange-profiles", {
      data: {
        name: "Profile tep_1",
        subject_token_type: "urn:acme:tep_1",
        action_id: "act_1",
        mode: "action",
      },
    });

    expect(calls[0].url).toBe(`${API_URL}/api/v2/token-exchange-profiles`);
    expect(calls[0].options?.method).toBe("POST");
    expect(bodyOf(calls[0])).toEqual({
      name: "Profile tep_1",
      subject_token_type: "urn:acme:tep_1",
      type: "custom_authentication",
      action_id: "act_1",
    });
    expect(result.data.id).toBe("tep_1");
  });

  it("sends jwt_verification instead of action_id for a declarative profile", async () => {
    const { client, calls } = createHttpClient(() => profile("tep_1"));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);
    const jwt_verification = {
      issuer: "https://acme.example",
      jwks_uri: "https://acme.example/.well-known/jwks.json",
      user_mapping: { type: "user_id" },
    };

    await provider.create("token-exchange-profiles", {
      data: {
        name: "P",
        subject_token_type: "urn:acme:p",
        jwt_verification,
      },
    });

    expect(bodyOf(calls[0])).toEqual({
      name: "P",
      subject_token_type: "urn:acme:p",
      type: "custom_authentication",
      jwt_verification,
    });
  });

  it("patches only the mutable fields", async () => {
    const { client, calls } = createHttpClient(() => profile("tep_1"));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.update("token-exchange-profiles", {
      id: "tep_1",
      previousData: profile("tep_1"),
      data: {
        ...profile("tep_1"),
        name: "Renamed",
        action_id: "act_1",
        created_at: "2026-01-01",
        updated_at: "2026-01-02",
      },
    });

    expect(calls[0].url).toBe(
      `${API_URL}/api/v2/token-exchange-profiles/tep_1`,
    );
    expect(calls[0].options?.method).toBe("PATCH");
    expect(bodyOf(calls[0])).toEqual({
      name: "Renamed",
      subject_token_type: "urn:acme:tep_1",
    });
    expect(result.data.id).toBe("tep_1");
  });

  it("deletes by id and returns the previous record", async () => {
    const { client, calls } = createHttpClient(() => undefined);
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.delete("token-exchange-profiles", {
      id: "tep_1",
      previousData: profile("tep_1"),
    });

    expect(calls[0].url).toBe(
      `${API_URL}/api/v2/token-exchange-profiles/tep_1`,
    );
    expect(calls[0].options?.method).toBe("DELETE");
    expect(result.data).toEqual(profile("tep_1"));
  });
});

describe("partials", () => {
  const stored = { signup: { "form-content-end": "<div></div>" } };

  it("reads a prompt's partials through the management client", async () => {
    managementClient.prompts.partials.get.mockResolvedValue(stored);
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getOne("partials", { id: "signup" });

    expect(managementClient.prompts.partials.get).toHaveBeenCalledWith(
      "signup",
    );
    expect(result.data).toEqual({ id: "signup", partials: stored });
  });

  it("sets the partials through the management client", async () => {
    const partials = { signup: { "form-content-end": "<div></div>" } };
    managementClient.prompts.partials.set.mockResolvedValue(undefined);
    const { client, calls } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.update("partials", {
      id: "signup",
      data: { partials },
      previousData: {},
    });

    expect(managementClient.prompts.partials.set).toHaveBeenCalledWith(
      "signup",
      partials,
    );
    expect(result.data).toEqual({ id: "signup", partials });
    // No raw HTTP calls: everything goes through the SDK.
    expect(calls).toHaveLength(0);
  });

  it("lets API validation errors through with their body for inline display", async () => {
    const apiError = Object.assign(new Error("Bad Request"), {
      statusCode: 400,
      body: {
        message:
          'Invalid data-authhero-map target "x" at signup.form-content-end',
      },
    });
    managementClient.prompts.partials.set.mockRejectedValue(apiError);
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await expect(
      provider.update("partials", {
        id: "signup",
        data: { partials: {} },
        previousData: {},
      }),
    ).rejects.toMatchObject({
      body: { message: expect.stringContaining("signup.form-content-end") },
    });
  });
});

describe("team writes (issue #1550)", () => {
  const accepted = { id: "tmr_1", status: "pending" };

  it("says a change was registered when the server answers 202", async () => {
    const { client, calls } = createHttpClient(() => accepted, 202);
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    expect(await provider.addTeamMembers(["u1"])).toEqual({
      requested: true,
      id: "tmr_1",
      status: "pending",
    });
    expect(await provider.removeTeamMembers(["u1"])).toMatchObject({
      requested: true,
    });
    expect(await provider.assignTeamMemberRoles("u1", ["r1"])).toMatchObject({
      requested: true,
    });
    expect(await provider.removeTeamMemberRoles("u1", ["r1"])).toMatchObject({
      requested: true,
    });
    expect(await provider.revokeTeamInvitation("inv_1")).toMatchObject({
      requested: true,
    });
    expect(calls).toHaveLength(5);
  });

  it("keeps the old behaviour when the server acts at once", async () => {
    const { client } = createHttpClient(() => ({}), 204);
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    expect(await provider.addTeamMembers(["u1"])).toEqual({
      requested: false,
    });
    expect(await provider.revokeTeamInvitation("inv_1")).toEqual({
      requested: false,
    });
  });

  it("returns the invitation when it was created at once, and the request when it was not", async () => {
    const created = createHttpClient(() => ({ id: "inv_1" }), 201);
    const now = await auth0DataProvider(
      API_URL,
      created.client,
      TENANT_ID,
    ).createTeamInvitation({ email: " new@example.com " });
    expect(now).toEqual({ requested: false, invitation: { id: "inv_1" } });
    expect(bodyOf(created.calls[0])).toMatchObject({
      invitee: { email: "new@example.com" },
    });

    const later = await auth0DataProvider(
      API_URL,
      createHttpClient(() => accepted, 202).client,
      TENANT_ID,
    ).createTeamInvitation({ email: "new@example.com" });
    expect(later).toEqual({
      requested: true,
      id: "tmr_1",
      status: "pending",
    });
  });

  it("lists the requests, newest first as the server sends them", async () => {
    const { client, calls } = createHttpClient(() => ({
      requests: [{ id: "tmr_2" }, { id: "tmr_1" }],
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.listTeamRequests({
      status: "pending",
      perPage: 20,
    });

    expect(result.map((r) => r.id)).toEqual(["tmr_2", "tmr_1"]);
    expect(calls[0]!.url).toBe(
      `${API_URL}/api/v2/tenant-members/requests?status=pending&per_page=20`,
    );
  });
});

describe("groups", () => {
  it("lists groups with offset paging capped at 100 and maps q to search", async () => {
    const { client, calls } = createHttpClient(() => ({
      groups: [{ id: "grp_1", name: "Eng" }],
      total: 1,
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("groups", {
      pagination: { page: 2, perPage: 500 },
      sort: NO_SORT,
      filter: { q: "eng" },
    });

    const url = new URL(calls[0].url);
    expect(url.pathname).toBe("/api/v2/groups");
    expect(url.searchParams.get("page")).toBe("1");
    expect(url.searchParams.get("per_page")).toBe("100");
    expect(url.searchParams.get("search")).toBe("eng");
    expect(url.searchParams.get("q")).toBeNull();
    expect(result).toEqual({ data: [{ id: "grp_1", name: "Eng" }], total: 1 });
  });

  it("reads checkpoint-only group sub-lists in full and pages them client-side", async () => {
    const { client, calls } = createHttpClient(({ url }) => {
      const from = new URL(url).searchParams.get("from");
      return from
        ? { members: [{ id: "u3" }] }
        : { members: [{ id: "u1" }, { id: "u2" }], next: "cursor-1" };
    });
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("groups/grp_1/members", {
      pagination: { page: 1, perPage: 2 },
      sort: NO_SORT,
      filter: {},
    });

    expect(calls).toHaveLength(2);
    const first = new URL(calls[0].url);
    expect(first.pathname).toBe("/api/v2/groups/grp_1/members");
    expect(first.searchParams.get("take")).toBe("100");
    expect(first.searchParams.get("page")).toBeNull();
    expect(new URL(calls[1].url).searchParams.get("from")).toBe("cursor-1");
    expect(result).toEqual({ data: [{ id: "u1" }, { id: "u2" }], total: 3 });
  });

  it("follows every advancing cursor past 5,000 group members", async () => {
    const pages = 60;
    const { client, calls } = createHttpClient(({ url }) => {
      const from = new URL(url).searchParams.get("from");
      const index = from ? Number(from.replace("cursor-", "")) : 0;
      const members = Array.from({ length: 100 }, (_, i) => ({
        id: `u${index * 100 + i}`,
      }));
      return index < pages - 1
        ? { members, next: `cursor-${index + 1}` }
        : { members };
    });
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("groups/grp_1/members", {
      pagination: { page: 60, perPage: 100 },
      sort: NO_SORT,
      filter: {},
    });

    expect(calls).toHaveLength(pages);
    expect(result.total).toBe(6000);
    expect(result.data[99]).toEqual({ id: "u5999" });
  });

  it("returns every row of a group sub-list with meta.allRows", async () => {
    const pages = 120;
    const { client } = createHttpClient(({ url }) => {
      const from = new URL(url).searchParams.get("from");
      const index = from ? Number(from.replace("cursor-", "")) : 0;
      const members = Array.from({ length: 100 }, (_, i) => ({
        id: `u${String(index * 100 + i).padStart(5, "0")}`,
      }));
      return index < pages - 1
        ? { members, next: `cursor-${index + 1}` }
        : { members };
    });
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("groups/grp_1/members", {
      pagination: { page: 1, perPage: 100 },
      sort: { field: "id", order: "ASC" },
      filter: {},
      meta: { allRows: true },
    });

    // Past the old 10,000-row page, nothing is dropped.
    expect(result.total).toBe(12000);
    expect(result.data).toHaveLength(12000);
    expect(result.data[11999]).toEqual({ id: "u11999" });
  });

  it("stops when the server repeats a cursor", async () => {
    const { client, calls } = createHttpClient(() => ({
      members: [{ id: "u1" }],
      next: "stuck",
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("groups/grp_1/members", {
      pagination: { page: 1, perPage: 25 },
      sort: NO_SORT,
      filter: {},
    });

    // The first page, then the page at "stuck", which hands back "stuck".
    expect(calls).toHaveLength(2);
    expect(result.total).toBe(2);
  });

  it("sends only the changed fields when updating a group", async () => {
    const { client, calls } = createHttpClient(() => ({
      id: "grp_1",
      name: "Okta Eng",
      description: "New",
      type: "connection",
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.update("groups", {
      id: "grp_1",
      data: {
        id: "grp_1",
        name: "Okta Eng",
        description: "New",
        tenant_name: "t",
      },
      previousData: { id: "grp_1", name: "Okta Eng", description: "Old" },
    });

    expect(calls[0].options?.method).toBe("PATCH");
    expect(new URL(calls[0].url).pathname).toBe("/api/v2/groups/grp_1");
    // The name is unchanged, so it is not sent: the API refuses it on
    // connection groups.
    expect(bodyOf(calls[0])).toEqual({ description: "New" });
  });

  it("skips the request when nothing changed", async () => {
    const { client, calls } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.update("groups", {
      id: "grp_1",
      data: { id: "grp_1", name: "Eng" },
      previousData: { id: "grp_1", name: "Eng" },
    });

    expect(calls).toHaveLength(0);
    expect(result.data).toEqual({ id: "grp_1", name: "Eng" });
  });

  it("assigns and removes group members and org-scoped group roles", async () => {
    const { client, calls } = createHttpClient(() => undefined);
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.create("groups/grp_1/members", {
      data: { members: ["u1", "u2"] },
    });
    await provider.delete("groups/grp_1/members", {
      id: "u1",
      previousData: { id: "u1" },
    });
    await provider.delete("organizations/org_1/groups/grp_1/roles", {
      id: "rol_1",
      previousData: { id: "rol_1" },
    });

    expect(calls[0].options?.method).toBe("POST");
    expect(new URL(calls[0].url).pathname).toBe("/api/v2/groups/grp_1/members");
    expect(bodyOf(calls[0])).toEqual({ members: ["u1", "u2"] });
    expect(calls[1].options?.method).toBe("DELETE");
    expect(bodyOf(calls[1])).toEqual({ members: ["u1"] });
    expect(new URL(calls[2].url).pathname).toBe(
      "/api/v2/organizations/org_1/groups/grp_1/roles",
    );
    expect(bodyOf(calls[2])).toEqual({ roles: ["rol_1"] });
  });
});

describe("organizations with meta.allRows", () => {
  it("follows the checkpoint cursor past the first page", async () => {
    const pages = 3;
    const { client, calls } = createHttpClient(({ url }) => {
      const from = new URL(url).searchParams.get("from");
      const index = from ? Number(from.replace("cursor-", "")) : 0;
      const organizations = Array.from({ length: 500 }, (_, i) => ({
        id: `org_${String(index * 500 + i).padStart(4, "0")}`,
        name: `org-${String(index * 500 + i).padStart(4, "0")}`,
      }));
      return index < pages - 1
        ? { organizations, next: `cursor-${index + 1}` }
        : { organizations };
    });
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("organizations", {
      pagination: { page: 1, perPage: 100 },
      sort: { field: "name", order: "ASC" },
      filter: {},
      meta: { allRows: true },
    });

    expect(calls).toHaveLength(pages);
    const first = new URL(calls[0].url);
    expect(first.pathname).toBe("/api/v2/organizations");
    expect(first.searchParams.get("from")).toBeNull();
    expect(new URL(calls[2].url).searchParams.get("from")).toBe("cursor-2");
    expect(result.total).toBe(1500);
    expect(result.data).toHaveLength(1500);
    expect(result.data[1499]).toEqual({ id: "org_1499", name: "org-1499" });
  });
});

describe("resource servers with meta.allRows", () => {
  it("follows the checkpoint cursor past the first page", async () => {
    const { client, calls } = createHttpClient(({ url }) => {
      const from = new URL(url).searchParams.get("from");
      const index = from ? 1 : 0;
      const resource_servers = Array.from({ length: 100 }, (_, i) => ({
        id: `api_${index * 100 + i}`,
        name: `API ${index * 100 + i}`,
        identifier: `https://api-${index * 100 + i}`,
      }));
      return index === 0
        ? { resource_servers, next: "cursor-1" }
        : { resource_servers };
    });
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("resource-servers", {
      pagination: { page: 1, perPage: 25 },
      sort: { field: "name", order: "ASC" },
      filter: {},
      meta: { allRows: true },
    });

    expect(calls).toHaveLength(2);
    const first = new URL(calls[0].url);
    expect(first.pathname).toBe("/api/v2/resource-servers");
    expect(first.searchParams.get("take")).toBe("100");
    expect(new URL(calls[1].url).searchParams.get("from")).toBe("cursor-1");
    expect(result.total).toBe(200);
    expect(result.data).toHaveLength(200);
  });
});

describe("group nesting and effective access", () => {
  it("sends parent_id when it changes and treats null and absent as equal", async () => {
    const { client, calls } = createHttpClient(() => ({
      id: "grp_1",
      name: "Eng",
      parent_id: "grp_parent",
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.update("groups", {
      id: "grp_1",
      data: { id: "grp_1", name: "Eng", parent_id: "grp_parent" },
      previousData: { id: "grp_1", name: "Eng" },
    });
    expect(bodyOf(calls[0])).toEqual({ parent_id: "grp_parent" });

    await provider.update("groups", {
      id: "grp_1",
      data: { id: "grp_1", name: "Eng", parent_id: null },
      previousData: { id: "grp_1", name: "Eng", parent_id: "grp_parent" },
    });
    expect(bodyOf(calls[1])).toEqual({ parent_id: null });

    // A group read without parent_id saved as null: nothing changed.
    await provider.update("groups", {
      id: "grp_1",
      data: { id: "grp_1", name: "Eng", parent_id: null },
      previousData: { id: "grp_1", name: "Eng" },
    });
    expect(calls).toHaveLength(2);
  });

  it("reads every page of effective permissions with the scope filters", async () => {
    const { client, calls } = createHttpClient(({ url }) =>
      new URL(url).searchParams.get("from")
        ? {
            permissions: [
              {
                resource_server_identifier: "https://api",
                permission_name: "write:things",
                sources: [{ type: "direct" }],
              },
            ],
          }
        : {
            permissions: [
              {
                resource_server_identifier: "https://api",
                permission_name: "read:things",
                sources: [{ type: "direct" }],
              },
            ],
            next: "cursor-1",
          },
    );
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList(
      "users/auth0%7Cu1/effective-permissions",
      {
        pagination: { page: 1, perPage: 25 },
        sort: NO_SORT,
        filter: { audience: "https://api", organization_id: "org_1" },
      },
    );

    expect(calls).toHaveLength(2);
    const first = new URL(calls[0].url);
    expect(first.pathname).toBe(
      "/api/v2/users/auth0%7Cu1/effective-permissions",
    );
    expect(first.searchParams.get("audience")).toBe("https://api");
    expect(first.searchParams.get("organization_id")).toBe("org_1");
    expect(first.searchParams.get("from")).toBeNull();
    expect(new URL(calls[1].url).searchParams.get("from")).toBe("cursor-1");
    expect(result.total).toBe(2);
    // Server order is kept; each row gets a stable id for react-admin.
    expect(result.data.map((row) => row.id)).toEqual([
      "https://api read:things",
      "https://api write:things",
    ]);
  });

  it("reads effective roles without inventing ids", async () => {
    const { client, calls } = createHttpClient(() => ({
      roles: [{ id: "rol_1", name: "Admin", sources: [{ type: "direct" }] }],
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("users/auth0%7Cu1/effective-roles", {
      pagination: { page: 1, perPage: 25 },
      sort: NO_SORT,
      filter: {},
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("audience")).toBeNull();
    expect(url.searchParams.get("organization_id")).toBeNull();
    expect(result.data).toEqual([
      { id: "rol_1", name: "Admin", sources: [{ type: "direct" }] },
    ]);
  });
});

describe("SCIM provisioning", () => {
  const SCIM_BASE = `${API_URL}/api/v2/connections/con%2F1/scim-configuration`;

  it("reads the configuration, and reads a 404 as SCIM being off", async () => {
    const config = {
      connection_id: "con/1",
      connection_name: "sso",
      strategy: "samlp",
      user_id_attribute: "userName",
      mapping: [],
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    };
    const { client, calls } = createHttpClient(() => config);
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    expect(await provider.getScimConfiguration("con/1")).toEqual(config);
    expect(calls[0]?.url).toBe(SCIM_BASE);
    expect(headerOf(calls[0], "tenant-id")).toBe(TENANT_ID);

    const notFound = async () => {
      throw Object.assign(new Error("Not found"), { httpStatus: 404 });
    };
    const off = auth0DataProvider(API_URL, notFound, TENANT_ID);
    expect(await off.getScimConfiguration("con/1")).toBeNull();
  });

  it("passes every other failure through, so a 403 is not read as off", async () => {
    const forbidden = async () => {
      throw Object.assign(new Error("Forbidden"), { httpStatus: 403 });
    };
    const provider = auth0DataProvider(API_URL, forbidden, TENANT_ID);
    await expect(provider.getScimConfiguration("con/1")).rejects.toMatchObject({
      httpStatus: 403,
    });
    // The default mapping is the probe for SCIM support, so its 404 must
    // reach the caller.
    const notMounted = async () => {
      throw Object.assign(new Error("Not found"), { httpStatus: 404 });
    };
    const old = auth0DataProvider(API_URL, notMounted, TENANT_ID);
    await expect(old.getScimDefaultMapping("con/1")).rejects.toMatchObject({
      httpStatus: 404,
    });
  });

  it("turns SCIM on with an empty body so the server picks the defaults", async () => {
    const { client, calls } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.createScimConfiguration("con/1");

    expect(calls[0]?.url).toBe(SCIM_BASE);
    expect(calls[0]?.options?.method).toBe("POST");
    expect(bodyOf(calls[0])).toEqual({});
  });

  it("patches the attribute and mapping and deletes the configuration", async () => {
    const { client, calls } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await provider.updateScimConfiguration("con/1", {
      user_id_attribute: "externalId",
      mapping: [{ scim: "userName", auth0: "email" }],
    });
    await provider.deleteScimConfiguration("con/1");
    await provider.getScimDefaultMapping("con/1");

    expect(calls.map((c) => [c.options?.method ?? "GET", c.url])).toEqual([
      ["PATCH", SCIM_BASE],
      ["DELETE", SCIM_BASE],
      ["GET", `${SCIM_BASE}/default-mapping`],
    ]);
    expect(bodyOf(calls[0])).toEqual({
      user_id_attribute: "externalId",
      mapping: [{ scim: "userName", auth0: "email" }],
    });
  });

  it("lists, creates and revokes tokens", async () => {
    const created = {
      token_id: "tok_1",
      token: "secret-value",
      scopes: ["get:users"],
      valid_until: "2027-01-01T00:00:00.000Z",
      created_at: "2026-01-01T00:00:00.000Z",
    };
    const { client, calls } = createHttpClient(({ options }) =>
      options?.method === "POST" ? created : [],
    );
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    expect(await provider.listScimTokens("con/1")).toEqual([]);
    expect(
      await provider.createScimToken("con/1", {
        scopes: ["get:users"],
        valid_until: "2027-01-01T00:00:00.000Z",
      }),
    ).toEqual(created);
    await provider.deleteScimToken("con/1", "tok/1");

    expect(calls.map((c) => [c.options?.method ?? "GET", c.url])).toEqual([
      ["GET", `${SCIM_BASE}/tokens`],
      ["POST", `${SCIM_BASE}/tokens`],
      ["DELETE", `${SCIM_BASE}/tokens/tok%2F1`],
    ]);
    expect(bodyOf(calls[1])).toEqual({
      scopes: ["get:users"],
      valid_until: "2027-01-01T00:00:00.000Z",
    });
  });
});

describe("getMany", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads each record by id and returns them as an array", async () => {
    const { client, calls } = createHttpClient(({ url }) => ({
      id: url.split("/").pop(),
      name: `Route ${url.split("/").pop()}`,
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getMany("proxy-routes", {
      ids: ["a", "b", "a"],
    });

    expect(result.data).toEqual([
      { id: "a", name: "Route a" },
      { id: "b", name: "Route b" },
    ]);
    expect(calls.map((c) => c.url)).toEqual([
      `${API_URL}/api/v2/proxy-routes/a`,
      `${API_URL}/api/v2/proxy-routes/b`,
    ]);
  });

  it("leaves out a record that is gone", async () => {
    managementClient.users.get.mockImplementation(async (id: string) => {
      if (id === "gone")
        throw Object.assign(new Error("Not found"), { status: 404 });
      return { response: { user_id: id } };
    });
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getMany("users", {
      ids: ["auth0|1", "gone"],
    });

    expect(result.data).toEqual([{ id: "auth0|1", user_id: "auth0|1" }]);
  });

  it("returns nothing when every record is gone", async () => {
    managementClient.users.get.mockRejectedValue(
      Object.assign(new Error("Not found"), { statusCode: 404 }),
    );
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getMany("users", { ids: ["a", "b"] });

    expect(result.data).toEqual([]);
  });

  it("does not let a gone record hide another read's failure", async () => {
    managementClient.users.get.mockImplementation(async (id: string) => {
      throw id === "gone"
        ? Object.assign(new Error("Not found"), { statusCode: 404 })
        : Object.assign(new Error("Server error"), { statusCode: 500 });
    });
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await expect(
      provider.getMany("users", { ids: ["gone", "auth0|1"] }),
    ).rejects.toThrow("Server error");
  });

  it("fails when every read fails for another reason", async () => {
    managementClient.users.get.mockRejectedValue(new Error("Failed to fetch"));
    const { client } = createHttpClient(() => ({}));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    await expect(
      provider.getMany("users", { ids: ["auth0|1"] }),
    ).rejects.toThrow("Failed to fetch");
  });
});

describe("search on lists the endpoint doesn't search", () => {
  const search = (q: string) => ({
    pagination: { page: 1, perPage: 10 },
    sort: NO_SORT,
    filter: { q },
  });

  it.each([
    ["roles", "roles", { name: "Admin" }, { name: "Viewer" }],
    [
      "resource-servers",
      "resource_servers",
      { name: "Billing API", identifier: "https://billing" },
      { name: "Other", identifier: "https://other" },
    ],
  ])(
    "loads every %s row and matches the search here",
    async (resource, key, hit, miss) => {
      const { client, calls } = createHttpClient(({ url }) => {
        const from = new URL(url).searchParams.get("from");
        return from === "next"
          ? { [key]: [{ id: "b", ...miss }] }
          : { [key]: [{ id: "a", ...hit }], next: "next" };
      });
      const provider = auth0DataProvider(API_URL, client, TENANT_ID);

      const result = await provider.getList(
        resource,
        search(String(hit.name).slice(0, 4).toLowerCase()),
      );

      expect(calls).toHaveLength(2);
      expect(new URL(calls[0].url).pathname).toBe(`/api/v2/${resource}`);
      expect(result.data.map((r) => r.id)).toEqual(["a"]);
      expect(result.total).toBe(1);
    },
  );

  it("searches log streams by name and type", async () => {
    const { client } = createHttpClient(() => [
      { id: "ls_1", name: "Datadog", type: "datadog", status: "active" },
      { id: "ls_2", name: "Archive", type: "http", status: "active" },
    ]);
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    expect(
      (await provider.getList("log-streams", search("data"))).data.map(
        (r) => r.id,
      ),
    ).toEqual(["ls_1"]);
    expect(
      (await provider.getList("log-streams", search("http"))).data.map(
        (r) => r.id,
      ),
    ).toEqual(["ls_2"]);
  });

  it("matches a plain flow search against the name", async () => {
    const { client, calls } = createHttpClient(() => ({
      flows: [
        { id: "af_1", name: "Welcome email" },
        { id: "af_2", name: "Sync CRM" },
      ],
      total: 2,
    }));
    const provider = auth0DataProvider(API_URL, client, TENANT_ID);

    const result = await provider.getList("flows", search("crm"));

    expect(result.data.map((r) => r.id)).toEqual(["af_2"]);
    // The plain word is not sent as a Lucene query the endpoint would ignore.
    expect(new URL(calls[0].url).searchParams.has("q")).toBe(false);
  });
});
