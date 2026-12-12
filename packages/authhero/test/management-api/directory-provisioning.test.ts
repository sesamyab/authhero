import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GOOGLE_DEFAULT_MAPPING } from "../../src/helpers/directory-sync/mapping";
import { removeDirectoryProvisioning } from "../../src/helpers/directory-sync/remove-provisioning";
import { MockGoogle } from "../helpers/mock-google";
import { getTestServer } from "../helpers/test-server";
import { createToken, getAdminToken } from "../helpers/token";

const TENANT = "tenantId";
const CONNECTION = "con_google";
const PATH = `/connections/${CONNECTION}/directory-provisioning`;

describe("management-api directory provisioning", () => {
  let google: MockGoogle;
  beforeEach(() => {
    google = new MockGoogle().install();
    google.users = [
      {
        id: "1",
        primaryEmail: "anna@acme.example",
        name: { fullName: "Anna Lind" },
      },
    ];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function setup(
    options: Record<string, unknown> = {},
    strategy = "google-apps",
  ) {
    const { managementApp, env } = await getTestServer();
    const admin = await getAdminToken();
    const addConnection = (id: string, overrides = {}) =>
      env.data.connections.create(TENANT, {
        id,
        name: `name-${id}`,
        strategy,
        options: {
          client_id: "google-client",
          client_secret: "google-secret",
          domain: "acme.example",
          api_enable_users: true,
          api_enable_groups: true,
          admin_refresh_token: "refresh",
          set_user_root_attributes: "never_on_login",
          ...options,
        },
        ...overrides,
      });
    await addConnection(CONNECTION);

    async function call(
      method: string,
      path: string,
      body?: unknown,
      token = admin,
    ) {
      const response = await managementApp.request(
        path,
        {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            "tenant-id": TENANT,
            "content-type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        env,
      );
      const text = await response.text();
      return {
        status: response.status,
        headers: response.headers,
        body: text ? JSON.parse(text) : undefined,
      };
    }
    return { call, env, addConnection };
  }

  it("creates, reads, updates and deletes a configuration", async () => {
    const { call, env } = await setup();
    expect(await call("GET", PATH)).toMatchObject({
      status: 404,
      body: { statusCode: 404, error: "Not Found" },
    });

    const mapping = [
      { auth0: "email", idp: "primaryEmail" },
      { auth0: "app_metadata.unit", idp: "orgUnitPath" },
    ];
    const created = await call("POST", PATH, {
      mapping,
      synchronize_automatically: true,
      synchronize_groups: "all",
    });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      connection_id: CONNECTION,
      connection_name: `name-${CONNECTION}`,
      strategy: "google-apps",
      mapping,
      synchronize_automatically: true,
      synchronize_groups: "all",
      created_at: expect.any(String),
      updated_at: expect.any(String),
    });
    expect((await call("GET", PATH)).body).toEqual(created.body);

    expect(await call("POST", PATH, {})).toMatchObject({
      status: 409,
      body: {
        message:
          "Directory provisioning is already enabled on the specified connection",
      },
    });

    const updated = await call("PATCH", PATH, { synchronize_groups: "off" });
    expect(updated).toMatchObject({
      status: 200,
      body: {
        mapping,
        synchronize_automatically: true,
        synchronize_groups: "off",
      },
    });

    expect((await call("DELETE", PATH)).status).toBe(204);
    expect((await call("GET", PATH)).status).toBe(404);
    expect(
      await env.data.directoryProvisionings?.get(TENANT, CONNECTION),
    ).toBeNull();
  });

  it("uses Auth0's defaults, also for a body of null", async () => {
    const { call } = await setup();
    const created = await call("POST", PATH, null);
    expect(created).toMatchObject({
      status: 201,
      body: {
        mapping: GOOGLE_DEFAULT_MAPPING,
        synchronize_automatically: false,
        synchronize_groups: "off",
      },
    });
    const defaults = await call("GET", `${PATH}/default-mapping`);
    expect(defaults.body).toEqual({ mapping: GOOGLE_DEFAULT_MAPPING });
    expect(defaults.body.mapping).toHaveLength(51);
  });

  it.each<[string, Record<string, unknown>, unknown, string]>([
    [
      "the Users API is off",
      { api_enable_users: false },
      {},
      "Users API is not enabled",
    ],
    [
      "the Groups API is off",
      { api_enable_groups: false },
      { synchronize_groups: "all" },
      "Groups API is not enabled",
    ],
    [
      "the administrator has not consented",
      { admin_refresh_token: undefined },
      { synchronize_automatically: true },
      "setup is incomplete",
    ],
    [
      "the email comes from another attribute",
      {},
      { mapping: [{ auth0: "email", idp: "recoveryEmail" }] },
      "Invalid mapping provided",
    ],
    [
      "the mapping targets the user's identity",
      {},
      {
        mapping: [
          { auth0: "email", idp: "primaryEmail" },
          { auth0: "user_id", idp: "id" },
        ],
      },
      "Invalid mapping provided",
    ],
    ["there are unknown properties", {}, { interval: 5 }, "interval"],
    [
      "synchronize_groups is unknown",
      {},
      { synchronize_groups: "some" },
      "synchronize_groups",
    ],
  ])("answers 400 when %s", async (_name, options, body, message) => {
    const { call } = await setup(options);
    const response = await call("POST", PATH, body);
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      statusCode: 400,
      error: "Bad Request",
    });
    expect(response.body.message).toContain(message);
  });

  it("is only for strategies with a directory", async () => {
    const { call } = await setup({}, "okta");
    for (const [method, path] of [
      ["POST", PATH],
      ["GET", `${PATH}/default-mapping`],
    ] as const) {
      const response = await call(
        method,
        path,
        method === "POST" ? {} : undefined,
      );
      expect(response).toMatchObject({
        status: 400,
        body: {
          message:
            "The connection strategy does not support inbound directory provisioning",
        },
      });
    }
    expect(
      await call("GET", "/connections/con_none/directory-provisioning"),
    ).toMatchObject({
      status: 404,
      body: { message: "The connection does not exist" },
    });
  });

  it("is not combined with SCIM on the same connection", async () => {
    const { call } = await setup();
    const scim = `/connections/${CONNECTION}/scim-configuration`;
    expect((await call("POST", scim, {})).status).toBe(201);
    expect((await call("POST", PATH, {})).status).toBe(409);
    expect((await call("DELETE", scim)).status).toBe(204);
    expect((await call("POST", PATH, {})).status).toBe(201);
    expect((await call("POST", scim, {})).status).toBe(409);
  });

  it("warns when a sign-in would overwrite the directory's attributes", async () => {
    const { call } = await setup({ set_user_root_attributes: "on_each_login" });
    const created = await call("POST", PATH, {});
    expect(created.headers.get("warning")).toContain("never_on_login");
    const other = await setup();
    expect(
      (await other.call("POST", PATH, {})).headers.get("warning"),
    ).toBeNull();
  });

  it("requires Auth0's scope for each operation", async () => {
    const { call } = await setup();
    const groups = `${PATH}/synchronized-groups`;
    const operations: [string, string, string, unknown?][] = [
      ["create", "POST", PATH, {}],
      ["read", "GET", PATH],
      ["read", "GET", `${PATH}/default-mapping`],
      ["read", "GET", "/connections-directory-provisionings"],
      ["update", "PATCH", PATH, {}],
      ["read", "GET", groups],
      ["update", "PUT", groups, { groups: [{ id: "g1" }] }],
      ["update", "POST", groups, { groups: [{ id: "g2" }] }],
      ["update", "DELETE", groups, { groups: [{ id: "g2" }] }],
      ["create", "POST", `${PATH}/synchronizations`],
      ["delete", "DELETE", PATH],
    ];
    const all = ["create", "read", "update", "delete"];
    for (const [action, method, path, body] of operations) {
      const scope = (it: string) => `${it}:directory_provisionings`;
      const without = await createToken({
        permissions: all.filter((it) => it !== action).map(scope),
      });
      const only = await createToken({ permissions: [scope(action)] });
      const denied = await call(method, path, body, without);
      expect(denied.status, `${method} ${path}`).toBe(403);
      const allowed = await call(method, path, body, only);
      expect(allowed.status, `${method} ${path}`).toBeLessThan(300);
    }
  });

  it("lists the tenant's configurations with checkpoint pagination", async () => {
    const { call, addConnection } = await setup();
    const ids = [CONNECTION, "con_b", "con_c"];
    for (const id of ids.slice(1)) await addConnection(id);
    for (const id of ids) {
      await call("POST", `/connections/${id}/directory-provisioning`, {});
    }
    const list = "/connections-directory-provisionings";
    const first = await call("GET", `${list}?take=2`);
    expect(first.status).toBe(200);
    expect(first.body.directory_provisionings).toHaveLength(2);
    expect(first.body.next).toEqual(expect.any(String));
    const second = await call(
      "GET",
      `${list}?take=2&from=${encodeURIComponent(first.body.next)}`,
    );
    expect(second.body.next).toBeUndefined();
    const seen = [
      ...first.body.directory_provisionings,
      ...second.body.directory_provisionings,
    ];
    expect(
      seen.map((it: { connection_id: string }) => it.connection_id).sort(),
    ).toEqual([...ids].sort());
    expect(seen[0]).toEqual({
      connection_id: expect.any(String),
      connection_name: expect.any(String),
      strategy: "google-apps",
      mapping: GOOGLE_DEFAULT_MAPPING,
      synchronize_automatically: false,
      synchronize_groups: "off",
      created_at: expect.any(String),
      updated_at: expect.any(String),
    });
    expect((await call("GET", `${list}?take=101`)).status).toBe(400);
    expect((await call("GET", `${list}?from=nonsense`)).status).toBe(400);
  });

  it("manages the selected groups", async () => {
    const { call } = await setup();
    const groups = `${PATH}/synchronized-groups`;
    expect((await call("GET", groups)).status).toBe(404);
    await call("POST", PATH, { synchronize_groups: "selected" });
    expect(await call("GET", groups)).toMatchObject({
      status: 200,
      body: { groups: [] },
    });

    const eng = {
      id: "g1",
      name: "Engineering",
      email: "eng@acme.example",
      direct_members_count: 3,
    };
    expect(
      (await call("PUT", groups, { groups: [eng, { id: "g2" }] })).status,
    ).toBe(204);
    expect(
      (
        await call("POST", groups, {
          groups: [
            { id: "g3", name: "Sales" },
            { id: "g3", name: "Sales 2" },
          ],
        })
      ).status,
    ).toBe(204);
    const all = await call("GET", groups);
    expect(all.body.groups).toHaveLength(3);
    expect(all.body.groups).toEqual(
      expect.arrayContaining([
        eng,
        { id: "g2" },
        { id: "g3", name: "Sales 2" },
      ]),
    );

    const found = await call("GET", `${groups}?q=name:eng*`);
    expect(found.body.groups).toEqual([eng]);
    const byEmail = await call("GET", `${groups}?q=email:eng*`);
    expect(byEmail.body.groups).toEqual([eng]);
    expect((await call("GET", `${groups}?q=id:g1`)).status).toBe(400);

    await call("DELETE", groups, { groups: [{ id: "g1" }, { id: "g9" }] });
    const page = await call("GET", `${groups}?take=1`);
    expect(page.body.groups).toHaveLength(1);
    expect(page.body.next).toEqual(expect.any(String));
    await call("PUT", groups, { groups: [] });
    expect((await call("GET", groups)).body).toEqual({ groups: [] });

    for (const invalid of [
      {},
      { groups: [{ name: "no id" }] },
      { groups: [{ id: "has space" }] },
      { groups: [{ id: "g1", email: "nope" }] },
    ]) {
      expect((await call("POST", groups, invalid)).status).toBe(400);
    }
  });

  it("synchronizes on request, and not again within 30 minutes", async () => {
    const { call, env } = await setup();
    await call("POST", PATH, {});
    const requested = await call("POST", `${PATH}/synchronizations`);
    expect(requested).toMatchObject({
      status: 201,
      body: {
        connection_id: CONNECTION,
        synchronization_id: expect.stringMatching(/^dsync_/),
        status: "pending",
      },
    });
    expect(Object.keys(requested.body)).toHaveLength(3);

    expect(
      await env.data.users.get(TENANT, "google-apps|anna@acme.example"),
    ).toMatchObject({ name: "Anna Lind" });
    const { body } = await call("GET", PATH);
    expect(body).toMatchObject({
      last_synchronization_at: expect.any(String),
      last_synchronization_status: "completed",
    });
    expect(body).not.toHaveProperty("last_synchronization_error");

    const again = await call("POST", `${PATH}/synchronizations`);
    expect(again).toMatchObject({
      status: 400,
      body: {
        message:
          "Connection has been synchronized in the last 30 minutes. Please wait before synchronizing it again.",
      },
    });

    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.now() + 31 * 60 * 1000,
    });
    expect((await call("POST", `${PATH}/synchronizations`)).status).toBe(201);
  });

  it("answers 409 while a synchronization is in progress", async () => {
    const { call } = await setup();
    await call("POST", PATH, {});
    google.failures = [
      {
        path: /^users$/,
        status: 503,
        headers: { "retry-after": "3600" },
        times: 100,
      },
    ];
    expect((await call("POST", `${PATH}/synchronizations`)).status).toBe(201);
    expect(await call("POST", `${PATH}/synchronizations`)).toMatchObject({
      status: 409,
      body: {
        message:
          "A synchronization has already been requested or is in progress for the connection",
      },
    });
  });

  it("doesn't synchronize before the setup is complete", async () => {
    const { call } = await setup({ admin_refresh_token: undefined });
    // The configuration can be prepared.
    expect((await call("POST", PATH, {})).status).toBe(201);
    const response = await call("POST", `${PATH}/synchronizations`);
    expect(response.status).toBe(400);
    expect(response.body.message).toContain("setup is incomplete");
  });

  it("leaves nothing behind when the connection is deleted during a create", async () => {
    const { call, env } = await setup();
    const provisionings = env.data.directoryProvisionings;
    if (!provisionings) throw new Error("no directoryProvisionings adapter");
    const create = provisionings.create.bind(provisionings);
    vi.spyOn(provisionings, "create").mockImplementation(async (...args) => {
      // Deleted, and cleaned up, after the route has checked it.
      await env.data.connections.remove(TENANT, CONNECTION);
      await removeDirectoryProvisioning(env.data, TENANT, CONNECTION);
      return create(...args);
    });
    expect((await call("POST", PATH, {})).status).toBe(404);
    vi.restoreAllMocks();
    expect(await provisionings.get(TENANT, CONNECTION)).toBeNull();
  });

  it.each(["POST", "PUT"])(
    "leaves no selected groups behind when the configuration is deleted during a %s",
    async (method) => {
      const { call, env } = await setup();
      expect(
        (await call("POST", PATH, { synchronize_groups: "selected" })).status,
      ).toBe(201);
      const provisionings = env.data.directoryProvisionings;
      if (!provisionings) throw new Error("no directoryProvisionings adapter");
      const name = method === "POST" ? "addGroups" : "replaceGroups";
      const write = provisionings[name].bind(provisionings);
      vi.spyOn(provisionings, name).mockImplementation(async (...args) => {
        expect((await call("DELETE", PATH)).status).toBe(204);
        return write(...args);
      });
      const response = await call(method, `${PATH}/synchronized-groups`, {
        groups: [{ id: "g1" }],
      });
      expect(response.status).toBe(404);
      vi.restoreAllMocks();

      // A new configuration starts with an empty selection.
      expect(
        (await call("POST", PATH, { synchronize_groups: "selected" })).status,
      ).toBe(201);
      expect(
        (await provisionings.listGroups(TENANT, CONNECTION)).groups,
      ).toEqual([]);
    },
  );
});
