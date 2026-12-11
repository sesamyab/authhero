import { describe, it, expect } from "vitest";
import { createToken, getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";
import { z } from "@hono/zod-openapi";
import { clientInsertSchema } from "@authhero/adapter-interfaces";

// Auth0 returns client_secret, encryption_key, signing_keys and
// client_authentication_methods only to callers holding read:client_keys (or
// read:client_credentials). With read:clients alone the client comes back
// without them; creating a client always returns its secret.
const KEY_FIELDS = [
  "client_secret",
  "encryption_key",
  "signing_keys",
  "client_authentication_methods",
];

const SECRET = "s3cr3t-value-for-write-only-tests";

type TestServer = Awaited<ReturnType<typeof getTestServer>>;

async function setup() {
  const server = await getTestServer();
  await server.env.data.clients.create("tenantId", {
    client_id: "keyed-client",
    name: "Keyed client",
    client_secret: SECRET,
    encryption_key: { pub: "pub", cert: "cert" },
    signing_keys: [{ cert: "cert", pkcs7: "pkcs7", subject: "CN=x" }],
    client_authentication_methods: { private_key_jwt: { credentials: [] } },
  });
  return server;
}

function request(
  server: TestServer,
  path: string,
  token: string,
  init: RequestInit = {},
) {
  return server.managementApp.request(
    path,
    {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "tenant-id": "tenantId",
        "content-type": "application/json",
        ...init.headers,
      },
    },
    server.env,
  );
}

async function readOnlyToken(extra: string[] = []) {
  return createToken({ permissions: ["read:clients", ...extra] });
}

function expectNoKeyFields(client: Record<string, unknown>) {
  for (const field of KEY_FIELDS) {
    expect(client).not.toHaveProperty(field);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The list is a bare array, or under `clients` with include_totals or
// checkpoint paging.
function clientsOf(body: unknown): Record<string, unknown>[] {
  const list = Array.isArray(body)
    ? body
    : isRecord(body) && Array.isArray(body.clients)
      ? body.clients
      : [];
  return list.filter(isRecord);
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return response.json();
}

describe("clients: write-only fields", () => {
  describe("GET /clients/{id}", () => {
    it("omits the key fields with read:clients only", async () => {
      const server = await setup();
      const response = await request(
        server,
        "/clients/keyed-client",
        await readOnlyToken(),
      );
      expect(response.status).toBe(200);
      const client = await json(response);
      expectNoKeyFields(client);
      expect(client.client_id).toBe("keyed-client");
      expect(client.name).toBe("Keyed client");
    });

    it("ignores fields/include_fields asking for the key fields", async () => {
      const server = await setup();
      const response = await request(
        server,
        "/clients/keyed-client?fields=client_secret,encryption_key&include_fields=true",
        await readOnlyToken(),
      );
      expect(response.status).toBe(200);
      expectNoKeyFields(await json(response));
    });

    it.each([
      [
        "read:client_keys in permissions",
        { permissions: ["read:client_keys"] },
      ],
      [
        "read:client_credentials in permissions",
        { permissions: ["read:clients", "read:client_credentials"] },
      ],
      ["read:client_keys in the scope claim", { scope: "read:client_keys" }],
      [
        "the reversed client_keys:read form",
        { permissions: ["read:clients", "client_keys:read"] },
      ],
    ])("returns the key fields with %s", async (_label, claims) => {
      const server = await setup();
      const response = await request(
        server,
        "/clients/keyed-client",
        await createToken(claims),
      );
      expect(response.status).toBe(200);
      const client = await json(response);
      expect(client.client_secret).toBe(SECRET);
      expect(client.encryption_key).toEqual({ pub: "pub", cert: "cert" });
      expect(client.signing_keys).toEqual([
        { cert: "cert", pkcs7: "pkcs7", subject: "CN=x" },
      ]);
      expect(client.client_authentication_methods).toEqual({
        private_key_jwt: { credentials: [] },
      });
    });

    it("still refuses a token with neither read scope", async () => {
      const server = await setup();
      const response = await request(
        server,
        "/clients/keyed-client",
        await createToken({ permissions: ["read:client_credentials"] }),
      );
      expect(response.status).toBe(403);
    });
  });

  describe("GET /clients", () => {
    it.each([
      ["a plain list", ""],
      ["include_totals", "?include_totals=true"],
      ["checkpoint paging", "?take=10"],
    ])("omits the key fields in %s", async (_label, query) => {
      const server = await setup();
      const withoutScope = await request(
        server,
        `/clients${query}`,
        await readOnlyToken(),
      );
      expect(withoutScope.status).toBe(200);
      const clients = clientsOf(await withoutScope.json());
      expect(clients.length).toBeGreaterThan(0);
      for (const client of clients) expectNoKeyFields(client);

      const withScope = await request(
        server,
        `/clients${query}`,
        await readOnlyToken(["read:client_keys"]),
      );
      const keyed = clientsOf(await withScope.json());
      expect(
        keyed.find((client) => client.client_id === "keyed-client")
          ?.client_secret,
      ).toBe(SECRET);
    });

    it.each([
      `q=${encodeURIComponent(`client_secret:${SECRET}`)}`,
      `q=${encodeURIComponent(`CLIENT_SECRET:>a`)}`,
      `q=${encodeURIComponent("_exists_:encryption_key")}`,
      `q=${encodeURIComponent("-signing_keys:x")}`,
      `q=${encodeURIComponent("client_secret=x")}`,
      `q=${encodeURIComponent('name:"a b" client_authentication_methods:x')}`,
      `q=${encodeURIComponent("name:x OR client_secret:y")}`,
      "sort=client_secret:1",
    ])("rejects filtering or sorting on a key field: %s", async (query) => {
      const server = await setup();
      const response = await request(
        server,
        `/clients?${query}`,
        await readOnlyToken(),
      );
      expect(response.status).toBe(400);
      const body = await json(response);
      expect(body.errorCode).toBe("invalid_query_string");
    });

    it.each([
      `q=${encodeURIComponent('name:"client_secret"')}`,
      `q=${encodeURIComponent("name:client_secret")}`,
      `q=${encodeURIComponent("client_secret")}`,
    ])("allows a key field name as a value: %s", async (query) => {
      const server = await setup();
      const response = await request(
        server,
        `/clients?${query}`,
        await readOnlyToken(),
      );
      expect(response.status).toBe(200);
    });

    it("allows such a filter with read:client_keys", async () => {
      const server = await setup();
      const response = await request(
        server,
        `/clients?q=${encodeURIComponent(`client_secret:${SECRET}`)}`,
        await readOnlyToken(["read:client_keys"]),
      );
      expect(response.status).toBe(200);
    });
  });

  describe("POST /clients", () => {
    it("returns the generated secret without read:client_keys", async () => {
      const server = await setup();
      const response = await request(
        server,
        "/clients",
        await getAdminToken(),
        {
          method: "POST",
          body: JSON.stringify({ name: "new app" }),
        },
      );
      expect(response.status).toBe(201);
      const client = await json(response);
      expect(typeof client.client_secret).toBe("string");
      expect(client.client_secret).not.toBe("");
    });
  });

  describe("PATCH /clients/{id}", () => {
    it("omits the key fields from the response without read:client_keys", async () => {
      const server = await setup();
      const response = await request(
        server,
        "/clients/keyed-client",
        await getAdminToken(),
        { method: "PATCH", body: JSON.stringify({ name: "Renamed" }) },
      );
      expect(response.status).toBe(200);
      const client = await json(response);
      expect(client.name).toBe("Renamed");
      expectNoKeyFields(client);

      const stored = await server.env.data.clients.get(
        "tenantId",
        "keyed-client",
      );
      expect(stored?.client_secret).toBe(SECRET);
    });

    it("returns the key fields with read:client_keys", async () => {
      const server = await setup();
      const response = await request(
        server,
        "/clients/keyed-client",
        await getAdminToken({
          permissions: ["update:clients", "read:client_keys"],
        }),
        { method: "PATCH", body: JSON.stringify({ name: "Renamed" }) },
      );
      expect(response.status).toBe(200);
      expect((await json(response)).client_secret).toBe(SECRET);
    });

    it.each(["", "   "])(
      "keeps the stored secret when the update sends %j",
      async (blank) => {
        const server = await setup();
        const response = await request(
          server,
          "/clients/keyed-client",
          await getAdminToken(),
          {
            method: "PATCH",
            body: JSON.stringify({ name: "Saved", client_secret: blank }),
          },
        );
        expect(response.status).toBe(200);
        const stored = await server.env.data.clients.get(
          "tenantId",
          "keyed-client",
        );
        expect(stored?.name).toBe("Saved");
        expect(stored?.client_secret).toBe(SECRET);
      },
    );

    it("writes only the fields the update names", async () => {
      const server = await setup();
      await server.env.data.clients.create("tenantId", {
        client_id: "spa-client",
        name: "SPA",
        app_type: "spa",
        callbacks: ["https://app.example.com/callback"],
        client_secret: SECRET,
      });
      const response = await request(
        server,
        "/clients/spa-client",
        await getAdminToken(),
        { method: "PATCH", body: JSON.stringify({ name: "Renamed SPA" }) },
      );
      expect(response.status).toBe(200);
      const stored = await server.env.data.clients.get(
        "tenantId",
        "spa-client",
      );
      expect(stored?.name).toBe("Renamed SPA");
      expect(stored?.app_type).toBe("spa");
      expect(stored?.callbacks).toEqual(["https://app.example.com/callback"]);
      expect(stored?.client_secret).toBe(SECRET);
    });

    it("sets a new secret with update:client_keys", async () => {
      const server = await setup();
      const response = await request(
        server,
        "/clients/keyed-client",
        await createToken({
          permissions: ["update:clients", "update:client_keys"],
        }),
        {
          method: "PATCH",
          body: JSON.stringify({ client_secret: "a-new-secret-value" }),
        },
      );
      expect(response.status).toBe(200);
      const stored = await server.env.data.clients.get(
        "tenantId",
        "keyed-client",
      );
      expect(stored?.client_secret).toBe("a-new-secret-value");
    });

    it.each([
      ["client_secret", { client_secret: "a-new-secret-value" }],
      ["encryption_key", { encryption_key: { pub: "other" } }],
      ["encryption_key (cleared)", { encryption_key: {} }],
      ["signing_keys", { signing_keys: [] }],
    ])(
      "refuses to change %s with update:clients only",
      async (_label, update) => {
        const server = await setup();
        const response = await request(
          server,
          "/clients/keyed-client",
          await getAdminToken(),
          { method: "PATCH", body: JSON.stringify(update) },
        );
        expect(response.status).toBe(403);
        expect(await json(response)).toMatchObject({
          statusCode: 403,
          error: "Forbidden",
          message: "Insufficient scope, expected any of: update:client_keys",
          errorCode: "insufficient_scope",
        });
        const stored = await server.env.data.clients.get(
          "tenantId",
          "keyed-client",
        );
        expect(stored?.client_secret).toBe(SECRET);
        expect(stored?.encryption_key).toEqual({ pub: "pub", cert: "cert" });
        expect(stored?.signing_keys).toHaveLength(1);
      },
    );

    it("changes client_authentication_methods with update:client_credentials", async () => {
      const methods = { private_key_jwt: { credentials: [{ id: "cred_1" }] } };
      const server = await setup();
      const refused = await request(
        server,
        "/clients/keyed-client",
        await getAdminToken(),
        {
          method: "PATCH",
          body: JSON.stringify({ client_authentication_methods: methods }),
        },
      );
      expect(refused.status).toBe(403);
      expect((await json(refused)).message).toBe(
        "Insufficient scope, expected any of: update:client_credentials,update:client_keys",
      );

      const allowed = await request(
        server,
        "/clients/keyed-client",
        await createToken({
          permissions: ["update:clients", "update:client_credentials"],
        }),
        {
          method: "PATCH",
          body: JSON.stringify({ client_authentication_methods: methods }),
        },
      );
      expect(allowed.status).toBe(200);
      const stored = await server.env.data.clients.get(
        "tenantId",
        "keyed-client",
      );
      expect(stored?.client_authentication_methods).toEqual(methods);
    });

    it("accepts the stored key fields sent back unchanged", async () => {
      // What the admin form does when the token can read the keys but not
      // update them: it saves the whole record it loaded.
      const server = await setup();
      const loaded = await json(
        await request(
          server,
          "/clients/keyed-client",
          await readOnlyToken(["read:client_keys"]),
        ),
      );
      const response = await request(
        server,
        "/clients/keyed-client",
        await createToken({
          permissions: ["read:clients", "read:client_keys", "update:clients"],
        }),
        {
          method: "PATCH",
          body: JSON.stringify({
            name: "Saved",
            client_secret: loaded.client_secret,
            encryption_key: loaded.encryption_key,
            signing_keys: loaded.signing_keys,
            client_authentication_methods: loaded.client_authentication_methods,
          }),
        },
      );
      expect(response.status).toBe(200);
      const stored = await server.env.data.clients.get(
        "tenantId",
        "keyed-client",
      );
      expect(stored?.name).toBe("Saved");
      expect(stored?.client_secret).toBe(SECRET);
      expect(stored?.encryption_key).toEqual(loaded.encryption_key);
      expect(stored?.signing_keys).toEqual(loaded.signing_keys);
      expect(stored?.client_authentication_methods).toEqual(
        loaded.client_authentication_methods,
      );
    });

    it("answers 404 for a missing client before checking key scopes", async () => {
      const server = await setup();
      const response = await request(
        server,
        "/clients/missing-client",
        await getAdminToken(),
        {
          method: "PATCH",
          body: JSON.stringify({ client_secret: "a-new-secret-value" }),
        },
      );
      expect(response.status).toBe(404);
    });
  });

  describe("POST /clients with key fields", () => {
    function create(server: TestServer, token: string, body: object) {
      return request(server, "/clients", token, {
        method: "POST",
        body: JSON.stringify({ name: "new app", ...body }),
      });
    }

    it("generates a secret without extra scopes, also for a blank one", async () => {
      const server = await setup();
      const token = await createToken({ permissions: ["create:clients"] });
      for (const body of [{}, { client_secret: "" }]) {
        const response = await create(server, token, body);
        expect(response.status).toBe(201);
        const client = await json(response);
        expect(typeof client.client_secret).toBe("string");
        expect(client.client_secret).not.toBe("");
      }
    });

    it("refuses a chosen secret with create:clients only", async () => {
      const server = await setup();
      const response = await create(
        server,
        await createToken({ permissions: ["create:clients"] }),
        { client_secret: "a-chosen-secret-value" },
      );
      expect(response.status).toBe(403);
      expect((await json(response)).message).toBe(
        "Insufficient scope, expected any of: create:client_keys,update:client_keys",
      );
    });

    it.each(["create:client_keys", "update:client_keys"])(
      "accepts a chosen secret with %s",
      async (scope) => {
        const server = await setup();
        const response = await create(
          server,
          await createToken({ permissions: ["create:clients", scope] }),
          { client_secret: "a-chosen-secret-value" },
        );
        expect(response.status).toBe(201);
        expect((await json(response)).client_secret).toBe(
          "a-chosen-secret-value",
        );
      },
    );

    it("needs create:client_credentials for client_authentication_methods", async () => {
      const server = await setup();
      const body = {
        client_authentication_methods: {
          private_key_jwt: { credentials: [{ id: "cred_1" }] },
        },
      };
      const refused = await create(
        server,
        await createToken({ permissions: ["create:clients"] }),
        body,
      );
      expect(refused.status).toBe(403);

      const allowed = await create(
        server,
        await createToken({
          permissions: ["create:clients", "create:client_credentials"],
        }),
        body,
      );
      expect(allowed.status).toBe(201);
    });

    it("accepts empty key fields without extra scopes", async () => {
      const server = await setup();
      const response = await create(
        server,
        await createToken({ permissions: ["create:clients"] }),
        {
          encryption_key: {},
          signing_keys: [],
          client_authentication_methods: {},
        },
      );
      expect(response.status).toBe(201);
    });
  });

  describe("PATCH body schema", () => {
    it("adds no defaults inside nested objects", () => {
      // Only top-level defaults are dropped by the route (see pickProvided), so
      // a nested default would overwrite stored values on a partial update.
      const schema = z.object(clientInsertSchema.shape).partial();
      const nested = {
        refresh_token: { leeway: 5 },
        oidc_logout: { backchannel_logout_initiators: {} },
        session_transfer: { can_create_session_transfer_token: true },
        token_exchange: {},
        jwt_configuration: { alg: "RS256" },
        addons: { samlp: {} },
      };
      const parsed = Object.entries(schema.parse(nested)).filter(
        ([key]) => key in nested,
      );
      expect(Object.fromEntries(parsed)).toEqual(nested);
    });
  });
});
