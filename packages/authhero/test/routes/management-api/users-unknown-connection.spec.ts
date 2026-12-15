import { describe, it, expect, vi, afterEach } from "vitest";
import { DataAdapters, Log } from "@authhero/adapter-interfaces";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";

/**
 * Auth0 refuses `POST /users` for a connection that doesn't exist. AuthHero
 * accepts it, marks the tenant log entry, and refuses it only for tenants with
 * `flags.reject_unknown_user_connections`.
 */

const TENANT_ID = "tenantId";
const UNKNOWN_DESCRIPTION = "User created with unknown connection";

type TestServer = Awaited<ReturnType<typeof getTestServer>>;
type ServerArgs = Parameters<typeof getTestServer>[0];

async function setup({
  flag,
  ...args
}: ServerArgs & { flag?: boolean } = {}): Promise<TestServer> {
  const server = await getTestServer(args);
  if (flag !== undefined) {
    const response = await request(server, "PATCH", "/tenants/settings", {
      flags: { reject_unknown_user_connections: flag },
    });
    expect(response.status).toBe(200);
  }
  return server;
}

async function request(
  { managementApp, env }: TestServer,
  method: string,
  path: string,
  body?: Record<string, unknown>,
) {
  return managementApp.request(
    path,
    {
      method,
      headers: {
        authorization: `Bearer ${await getAdminToken()}`,
        "tenant-id": TENANT_ID,
        ...(body && { "content-type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    },
    env,
  );
}

async function searchLogs(server: TestServer, q: string): Promise<Log[]> {
  const response = await request(
    server,
    "GET",
    `/logs?${new URLSearchParams({ q })}`,
  );
  expect(response.status).toBe(200);
  return response.json();
}

async function createConnection(
  { env }: TestServer,
  connection: { id: string; name: string; strategy: string },
) {
  await env.data.connections.create(TENANT_ID, { ...connection, options: {} });
}

async function userIds({ env }: TestServer): Promise<string[]> {
  const { users } = await env.data.users.list(TENANT_ID, { per_page: 100 });
  return users.map((user) => user.user_id);
}

describe("POST /users with an unknown connection", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe.each([undefined, false])("with the flag %s", (flag) => {
    it("creates the user and marks the log entry with the connection", async () => {
      const server = await setup({ flag });

      const response = await request(server, "POST", "/users", {
        email: "member@acme.test",
        connection: "acme-legacy",
      });
      expect(response.status).toBe(201);
      const user = await response.json();
      expect(user.user_id).toMatch(/^acme-legacy\|/);

      const logs = await searchLogs(
        server,
        `type:sapi description:"${UNKNOWN_DESCRIPTION}"`,
      );
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        type: "sapi",
        description: UNKNOWN_DESCRIPTION,
        connection: "acme-legacy",
        user_id: user.user_id,
      });

      // The route still writes one entry per created user.
      expect(await searchLogs(server, `user_id:"${user.user_id}"`)).toEqual(
        logs,
      );
      // And the entries can be narrowed to one connection name.
      const byName = `description:"${UNKNOWN_DESCRIPTION}" connection:`;
      expect(await searchLogs(server, `${byName}"acme-legacy"`)).toEqual(logs);
      expect(await searchLogs(server, `${byName}"other"`)).toEqual([]);
    });
  });

  it("does not mark the entry of a known connection", async () => {
    const server = await setup();

    const response = await request(server, "POST", "/users", {
      email: "member@acme.test",
      connection: "mock-strategy",
    });

    expect(response.status).toBe(201);
    expect(
      await searchLogs(server, `description:"${UNKNOWN_DESCRIPTION}"`),
    ).toEqual([]);
    const [log] = await searchLogs(server, "type:sapi");
    expect(log?.description).toBe("User created");
  });

  it("creates the user when the log entry cannot be stored", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const create = vi.fn().mockRejectedValue(new Error("log store is down"));
    const server = await setup({
      wrapDataAdapter: (data): DataAdapters => ({
        ...data,
        logs: { ...data.logs, create },
      }),
    });

    const response = await request(server, "POST", "/users", {
      email: "member@acme.test",
      connection: "acme-legacy",
    });

    expect(response.status).toBe(201);
    expect(create).toHaveBeenCalledWith(
      TENANT_ID,
      expect.objectContaining({ description: UNKNOWN_DESCRIPTION }),
    );
    expect(error).toHaveBeenCalled();
  });

  it("marks the entry when logs go through the outbox", async () => {
    const server = await setup({ outbox: true });

    const response = await request(server, "POST", "/users", {
      email: "member@acme.test",
      connection: "acme-legacy",
    });
    expect(response.status).toBe(201);

    expect(
      await searchLogs(server, `description:"${UNKNOWN_DESCRIPTION}"`),
    ).toEqual([expect.objectContaining({ connection: "acme-legacy" })]);
  });

  describe("with the flag on", () => {
    it.each([
      ["acme-legacy", undefined],
      ["acme-legacy", "acme"],
      ["acme-legacy", "auth2"],
      ["", undefined],
      ["mock*", undefined],
      ["nope OR name:mock-strategy", undefined],
    ])(
      "refuses connection %j with provider %s and writes nothing",
      async (connection, provider) => {
        const server = await setup({ flag: true });
        const usersBefore = await userIds(server);
        const logsBefore = await searchLogs(server, "type:sapi");

        const response = await request(server, "POST", "/users", {
          email: "member@acme.test",
          password: "Password1!",
          connection,
          ...(provider && { provider }),
        });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
          statusCode: 400,
          error: "Bad Request",
          message: "The connection does not exist.",
          errorCode: "inexistent_connection",
        });
        expect(await userIds(server)).toEqual(usersBefore);
        expect(await searchLogs(server, "type:sapi")).toEqual(logsBefore);
      },
    );

    it.each(["con_acme", "acme-login"])(
      "accepts a stored connection named as %s",
      async (connection) => {
        const server = await setup({ flag: true });
        await createConnection(server, {
          id: "con_acme",
          name: "acme-login",
          strategy: "acme",
        });

        const response = await request(server, "POST", "/users", {
          email: "member@acme.test",
          connection,
          user_id: "member-42",
        });

        expect(response.status).toBe(201);
        expect(await response.json()).toMatchObject({
          user_id: "acme|member-42",
        });
      },
    );

    // AuthHero stores these names itself, whatever the tenant's connection of
    // the type is called.
    describe.each([
      ["email", "email", { email: "member@acme.test" }],
      ["sms", "sms", { phone_number: "+46707123456" }],
      [
        "Username-Password-Authentication",
        "auth0",
        { email: "member@acme.test" },
      ],
    ])("and the built-in name %s", (connection, strategy, identifier) => {
      async function setupWithoutBuiltIns() {
        const server = await setup({ flag: true });
        for (const id of ["email", "Username-Password-Authentication"]) {
          await server.env.data.connections.remove(TENANT_ID, id);
        }
        return server;
      }

      it("accepts it for a stored connection of the type", async () => {
        const server = await setupWithoutBuiltIns();
        await createConnection(server, {
          id: "con_renamed",
          name: "renamed",
          strategy,
        });

        const response = await request(server, "POST", "/users", {
          ...identifier,
          connection,
        });

        expect(response.status).toBe(201);
        expect(
          await searchLogs(server, `description:"${UNKNOWN_DESCRIPTION}"`),
        ).toEqual([]);
      });

      it("refuses it when the tenant has none", async () => {
        const server = await setupWithoutBuiltIns();

        const response = await request(server, "POST", "/users", {
          ...identifier,
          connection,
        });

        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          errorCode: "inexistent_connection",
        });
      });
    });

    it("leaves other tenants unchanged", async () => {
      const server = await setup({ flag: true });
      await server.env.data.tenants.create({
        id: "otherTenant",
        friendly_name: "Other",
        audience: "https://example.com",
        sender_email: "login@example.com",
        sender_name: "Other",
      });

      const response = await server.managementApp.request(
        "/users",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${await getAdminToken()}`,
            "tenant-id": "otherTenant",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            email: "member@acme.test",
            connection: "acme-legacy",
          }),
        },
        server.env,
      );

      expect(response.status).toBe(201);
    });
  });
});
