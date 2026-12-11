import { afterEach, describe, expect, it, vi } from "vitest";
import { testClient } from "hono/testing";
import { nanoid } from "nanoid";
import { HTTPException } from "hono/http-exception";
import { DataAdapters } from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { mintScimToken } from "../../../src/helpers/scim/mint-token";
import { defaultUserIdAttribute } from "../../../src/helpers/scim/default-mapping";

const TENANT = "tenantId";

type Server = Awaited<ReturnType<typeof getTestServer>>;

async function setupScim(
  server: Server,
  options: {
    name?: string;
    strategy?: string;
    user_id_attribute?: string;
    connectionOptions?: Record<string, unknown>;
  } = {},
) {
  const { app, env } = server;
  const strategy = options.strategy ?? "samlp";
  const connection = await env.data.connections.create(TENANT, {
    name: options.name ?? "corp-saml",
    strategy,
    options: options.connectionOptions ?? {},
  });
  await env.data.scimConfigurations!.create(TENANT, {
    connection_id: connection.id,
    user_id_attribute:
      options.user_id_attribute ?? defaultUserIdAttribute(strategy),
    mapping: [],
  });
  const minted = await mintScimToken();
  await env.data.scimTokens!.create(TENANT, {
    token_id: minted.token_id,
    connection_id: connection.id,
    token_hash: minted.token_hash,
    scopes: [],
  });
  const base = `/scim/v2/connections/${connection.id}`;
  const request = (method: string, path: string, body?: unknown) =>
    app.request(
      `${base}${path}`,
      {
        method,
        headers: {
          authorization: `Bearer ${minted.token}`,
          "tenant-id": TENANT,
          "content-type": "application/scim+json",
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      },
      env,
    );
  return { connection, base, request };
}

async function connectionUserIds(server: Server, connection: string) {
  const { users } = await server.env.data.users.list(TENANT, {
    page: 0,
    per_page: 100,
    include_totals: false,
    q: `connection:${connection}`,
  });
  return users.map((user) => user.user_id);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SCIM user ids", () => {
  it("builds samlp|{connection}|{userName}, keeping the case", async () => {
    const server = await getTestServer();
    const { request } = await setupScim(server);

    const response = await request("POST", "/Users", {
      userName: "Alice@Example.com",
      externalId: "00u1",
      active: true,
    });
    expect(response.status).toBe(201);
    const created = await response.json();
    expect(created.id).toBe("samlp|corp-saml|Alice@Example.com");

    // Only the email is normalized.
    const user = await server.env.data.users.get(TENANT, created.id);
    expect(user).toMatchObject({
      email: "alice@example.com",
      provider: "samlp",
      connection: "corp-saml",
    });
  });

  it.each([
    ["oidc", "oidc|corp|Sub-1"],
    ["okta", "okta|corp|Sub-1"],
    ["oauth2", "oauth2|corp|Sub-1"],
    ["waad", "waad|Sub-1"],
  ])(
    "builds the login's user id on an %s connection",
    async (strategy, expected) => {
      const server = await getTestServer();
      const { request } = await setupScim(server, {
        name: "corp",
        strategy,
      });
      const response = await request("POST", "/Users", {
        userName: "alice@example.com",
        externalId: "Sub-1",
      });
      expect(response.status).toBe(201);
      expect((await response.json()).id).toBe(expected);
    },
  );

  it("prefixes a value that already starts with the connection name", async () => {
    const server = await getTestServer();
    const { request } = await setupScim(server, {
      name: "corp",
      strategy: "oidc",
    });
    const response = await request("POST", "/Users", {
      userName: "alice@example.com",
      externalId: "corp|Sub-1",
    });
    expect(response.status).toBe(201);
    expect((await response.json()).id).toBe("oidc|corp|corp|Sub-1");
  });

  it.each(["oidc", "okta", "oauth2"])(
    "answers 409 when a user of the %s connection has the id without the connection",
    async (strategy) => {
      const server = await getTestServer();
      const { request } = await setupScim(server, { name: "corp", strategy });
      await server.env.data.users.create(TENANT, {
        user_id: `${strategy}|Sub-1`,
        email: "alice@example.com",
        provider: strategy,
        connection: "corp",
        is_social: false,
        email_verified: true,
      });

      const response = await request("POST", "/Users", {
        userName: "alice.smith@example.com",
        externalId: "Sub-1",
      });
      expect(response.status).toBe(409);
      expect((await response.json()).scimType).toBe("uniqueness");
      expect(await connectionUserIds(server, "corp")).toEqual([
        `${strategy}|Sub-1`,
      ]);
    },
  );

  it("ignores a user of another connection with the id without the connection", async () => {
    const server = await getTestServer();
    const { request } = await setupScim(server, {
      name: "corp",
      strategy: "oidc",
    });
    await server.env.data.users.create(TENANT, {
      user_id: "oidc|Sub-1",
      email: "alice@other.example.com",
      provider: "oidc",
      connection: "other",
      is_social: false,
      email_verified: true,
    });

    const response = await request("POST", "/Users", {
      userName: "alice@example.com",
      externalId: "Sub-1",
    });
    expect(response.status).toBe(201);
    expect((await response.json()).id).toBe("oidc|corp|Sub-1");
  });

  it.each([
    ["externalId", "ext-1"],
    ["username", "alice@example.com"],
    ["name.givenName", "Alice"],
    ["emails[primary eq true].value", "alice@work.example.com"],
    ['emails[type eq "home"].value', "alice@home.example.com"],
  ])("reads the id from user_id_attribute %s", async (attribute, value) => {
    const server = await getTestServer();
    const { request } = await setupScim(server, {
      user_id_attribute: attribute,
    });
    const response = await request("POST", "/Users", {
      userName: "alice@example.com",
      externalId: "ext-1",
      name: { givenName: "Alice" },
      emails: [
        { value: "alice@home.example.com", type: "home" },
        { value: "alice@work.example.com", type: "work", primary: true },
      ],
    });
    expect(response.status).toBe(201);
    expect((await response.json()).id).toBe(`samlp|corp-saml|${value}`);
  });

  it("gives an OIDC login the provisioned user, also when the email differs", async () => {
    const server = await getTestServer();
    const { env, oauthApp } = server;
    const { connection, request } = await setupScim(server, {
      name: "corp-oidc",
      strategy: "oidc",
      connectionOptions: {
        client_id: "upstream-client",
        client_secret: "upstream-secret",
        authorization_endpoint: "https://idp.example.com/authorize",
        token_endpoint: "https://idp.example.com/token",
      },
    });
    const created = await request("POST", "/Users", {
      userName: "alice@example.com",
      externalId: "Sub-42",
    });
    expect(created.status).toBe(201);

    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const idToken = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
      iss: "https://idp.example.com",
      sub: "Sub-42",
      aud: "upstream-client",
      exp: Math.floor(Date.now() / 1000) + 3600,
      iat: Math.floor(Date.now() / 1000),
      email: "alice.smith@example.com",
    })}.signature`;
    vi.stubGlobal("fetch", async () =>
      Response.json({
        access_token: "access",
        token_type: "bearer",
        id_token: idToken,
      }),
    );

    const loginSession = await env.data.loginSessions.create(TENANT, {
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      csrf_token: "csrfToken",
      authParams: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
      },
    });
    const state = await env.data.codes.create(TENANT, {
      code_id: nanoid(),
      code_type: "oauth2_state",
      login_id: loginSession.id,
      connection_id: connection.id,
      code_verifier: "verifier",
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    const response = await testClient(oauthApp, env).callback.$get({
      query: { state: state.code_id, code: "code" },
    });
    expect(response.headers.get("location")).toBe(
      `/authorize/resume?state=${loginSession.id}`,
    );

    expect((await env.data.loginSessions.get(TENANT, loginSession.id))!.user_id)
      // The login resolved to the provisioned user and created no other.
      .toBe("oidc|corp-oidc|Sub-42");
    expect(await connectionUserIds(server, "corp-oidc")).toEqual([
      "oidc|corp-oidc|Sub-42",
    ]);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["blank", "  "],
    ["not a string", 42],
  ])("rejects a create whose attribute is %s", async (_case, externalId) => {
    const server = await getTestServer();
    const { request } = await setupScim(server, {
      name: "corp-oidc",
      strategy: "oidc",
    });
    const response = await request("POST", "/Users", {
      userName: "alice@example.com",
      externalId,
    });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.scimType).toBe("invalidValue");
    expect(body.detail).toContain("externalId");
    expect(await connectionUserIds(server, "corp-oidc")).toEqual([]);
  });

  it.each(["samlp", "oidc"])(
    "rejects a userName that is not a string (%s)",
    async (strategy) => {
      const server = await getTestServer();
      const { request } = await setupScim(server, { strategy });
      const response = await request("POST", "/Users", {
        userName: 42,
        externalId: "ext-1",
      });
      expect(response.status).toBe(400);
      expect((await response.json()).scimType).toBe("invalidValue");
    },
  );

  it("rejects a create when the configured path can't be parsed", async () => {
    const server = await getTestServer();
    const { request } = await setupScim(server, {
      user_id_attribute: "emails[primary].value",
    });
    const response = await request("POST", "/Users", {
      userName: "alice@example.com",
    });
    expect(response.status).toBe(400);
    expect((await response.json()).scimType).toBe("invalidValue");
  });

  it("rejects identifiers the user columns can't hold", async () => {
    const server = await getTestServer();
    const { request } = await setupScim(server, {
      name: "corp-oidc",
      strategy: "oidc",
    });
    // `oidc|corp-oidc|` plus 176 characters is the 191 that roles can refer
    // to.
    const longest = "x".repeat(176);
    for (const body of [
      { userName: "a@example.com", externalId: `${longest}x` },
      { userName: "u".repeat(129), externalId: "ext-1" },
      { userName: `${"e".repeat(250)}@example.com`, externalId: "ext-1" },
    ]) {
      const response = await request("POST", "/Users", body);
      expect(response.status).toBe(400);
      expect((await response.json()).scimType).toBe("invalidValue");
    }
    const fits = await request("POST", "/Users", {
      userName: "a@example.com",
      externalId: longest,
    });
    expect(fits.status).toBe(201);
  });

  it("answers 409 when the user id exists, in this connection or another", async () => {
    const server = await getTestServer();
    // waad ids don't include the connection, so two connections can build the
    // same one.
    const first = await setupScim(server, { name: "one", strategy: "waad" });
    const second = await setupScim(server, { name: "two", strategy: "waad" });
    expect(
      (
        await first.request("POST", "/Users", {
          userName: "alice@example.com",
          externalId: "same-sub",
        })
      ).status,
    ).toBe(201);

    for (const { request } of [first, second]) {
      const response = await request("POST", "/Users", {
        userName: "someone.else@example.com",
        externalId: "same-sub",
      });
      expect(response.status).toBe(409);
      expect((await response.json()).scimType).toBe("uniqueness");
    }
    expect(await connectionUserIds(server, "two")).toEqual([]);
  });

  it("keeps the same userName apart on two SAML connections", async () => {
    const server = await getTestServer();
    const one = await setupScim(server, { name: "one" });
    const two = await setupScim(server, { name: "two" });
    expect(
      (
        await (
          await one.request("POST", "/Users", { userName: "alice" })
        ).json()
      ).id,
    ).toBe("samlp|one|alice");

    // The ids differ, but (username, provider) is unique in a tenant.
    const response = await two.request("POST", "/Users", { userName: "alice" });
    expect(response.status).toBe(409);
    expect((await response.json()).scimType).toBe("uniqueness");
  });

  it("creates one user from concurrent requests and answers 409 to the rest", async () => {
    // Both requests pass every lookup before either writes.
    let waiting: (() => void)[] = [];
    const server = await getTestServer({
      wrapDataAdapter: (data) => ({
        ...data,
        users: {
          ...data.users,
          get: async (tenantId, userId) => {
            const user = await data.users.get(tenantId, userId);
            if (userId === "samlp|corp-saml|alice" && waiting.length < 2) {
              await new Promise<void>((resolve) => {
                waiting.push(resolve);
                if (waiting.length === 2) waiting.forEach((go) => go());
              });
            }
            return user;
          },
        },
      }),
    });
    const { request } = await setupScim(server);
    const responses = await Promise.all(
      ["ext-1", "ext-2"].map((externalId) =>
        request("POST", "/Users", { userName: "alice", externalId }),
      ),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
    const conflict = responses.find((r) => r.status === 409)!;
    expect((await conflict.json()).scimType).toBe("uniqueness");
    expect(await connectionUserIds(server, "corp-saml")).toEqual([
      "samlp|corp-saml|alice",
    ]);
  });
});

describe("SCIM create when the externalId mapping fails", () => {
  function failMapping(error: Error, vetoDeletion = false) {
    return getTestServer({
      hooks: vetoDeletion
        ? {
            onExecutePreUserDeletion: async (_event, api) => api.cancel(),
          }
        : undefined,
      wrapDataAdapter: (data: DataAdapters): DataAdapters => ({
        ...data,
        scimExternalIds: {
          ...data.scimExternalIds!,
          create: async () => {
            throw error;
          },
        },
      }),
    });
  }
  const unique = () =>
    Object.assign(new Error("UNIQUE constraint failed: scim_external_ids"), {
      code: "SQLITE_CONSTRAINT_UNIQUE",
    });

  it.each([false, true])(
    "answers 409 and leaves no user (deletion vetoed by a hook: %s)",
    async (veto) => {
      const server = await failMapping(unique(), veto);
      const { request } = await setupScim(server);
      const response = await request("POST", "/Users", {
        userName: "alice@example.com",
        externalId: "ext-1",
      });
      expect(response.status).toBe(409);
      expect((await response.json()).scimType).toBe("uniqueness");
      expect(await connectionUserIds(server, "corp-saml")).toEqual([]);
    },
  );

  it("reports another failure as a 500, not a conflict, and leaves no user", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const server = await failMapping(new Error("connection lost"));
    const { request } = await setupScim(server);
    const response = await request("POST", "/Users", {
      userName: "alice@example.com",
      externalId: "ext-1",
    });
    expect(response.status).toBe(500);
    expect(await connectionUserIds(server, "corp-saml")).toEqual([]);
  });

  it("provisions a user again after they were deleted outside SCIM", async () => {
    const server = await getTestServer();
    const { connection, request } = await setupScim(server);
    // A user from before ids were derived, then deleted in the admin UI.
    await server.env.data.scimExternalIds!.create(TENANT, {
      connection_id: connection.id,
      external_id: "ext-1",
      user_id: "samlp|5f7c8ec7c33c6c004bbafe82",
    });
    const response = await request("POST", "/Users", {
      userName: "alice@example.com",
      externalId: "ext-1",
    });
    expect(response.status).toBe(201);
    expect(
      await server.env.data.scimExternalIds!.getByExternalId(
        TENANT,
        connection.id,
        "ext-1",
      ),
    ).toMatchObject({ user_id: "samlp|corp-saml|alice@example.com" });
  });

  it("doesn't pass on the externalId of a deleted user with the same id", async () => {
    const server = await getTestServer();
    const { connection, request } = await setupScim(server);
    await server.env.data.scimExternalIds!.create(TENANT, {
      connection_id: connection.id,
      external_id: "ext-1",
      user_id: "samlp|corp-saml|alice@example.com",
    });
    const response = await request("POST", "/Users", {
      userName: "alice@example.com",
    });
    expect(response.status).toBe(201);
    expect(await response.json()).not.toHaveProperty("externalId");
  });
});

it("keeps the mapping of a user provisioned again while it is reclaimed", async () => {
  const stale = "samlp|corp-saml|alice";
  let reads = 0;
  const server = await getTestServer({
    wrapDataAdapter: (data) => ({
      ...data,
      users: {
        ...data.users,
        get: async (tenantId, userId) => {
          const user = await data.users.get(tenantId, userId);
          // The concurrent create lands right after the reclaim's check. The
          // first read is the duplicate check on the externalId.
          if (userId === stale && ++reads === 2) {
            await data.users.create(tenantId, {
              user_id: stale,
              provider: "samlp",
              connection: "corp-saml",
              email_verified: true,
              is_social: false,
            });
          }
          return user;
        },
      },
    }),
  });
  const { connection, request } = await setupScim(server);
  await server.env.data.scimExternalIds!.create(TENANT, {
    connection_id: connection.id,
    external_id: "ext-1",
    user_id: stale,
  });

  const response = await request("POST", "/Users", {
    userName: "bob",
    externalId: "ext-1",
  });
  expect(response.status).toBe(409);
  expect((await response.json()).scimType).toBe("uniqueness");
  expect(await connectionUserIds(server, "corp-saml")).toEqual([stale]);
  expect(
    await server.env.data.scimExternalIds!.getByExternalId(
      TENANT,
      connection.id,
      "ext-1",
    ),
  ).toMatchObject({ user_id: stale });
});

it("keeps the mapping of a user provisioned between two other reclaims of it", async () => {
  const gate = () => {
    let open = () => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { opened, open };
  };
  const carolReached = gate();
  const carolMayRemove = gate();
  const bobRemoved = gate();
  const bobMayCreate = gate();
  let removals = 0;
  const server = await getTestServer({
    wrapDataAdapter: (data) => {
      const externalIds = data.scimExternalIds!;
      return {
        ...data,
        scimExternalIds: {
          ...externalIds,
          removeOrphaned: async (...args) => {
            if (++removals === 1) {
              // Carol's request decided to remove the mapping, but is slow.
              carolReached.open();
              await carolMayRemove.opened;
              return externalIds.removeOrphaned(...args);
            }
            const removed = await externalIds.removeOrphaned(...args);
            bobRemoved.open();
            await bobMayCreate.opened;
            return removed;
          },
        },
      };
    },
  });
  const { connection, request } = await setupScim(server);
  const alice = "samlp|corp-saml|alice";
  await server.env.data.scimExternalIds!.create(TENANT, {
    connection_id: connection.id,
    external_id: "ext-1",
    user_id: alice,
  });
  const provision = (userName: string) =>
    request("POST", "/Users", { userName, externalId: "ext-1" });

  const carol = provision("carol");
  await carolReached.opened;
  const bob = provision("bob");
  await bobRemoved.opened;
  expect((await provision("alice")).status).toBe(201);
  carolMayRemove.open();
  expect((await carol).status).toBe(409);
  bobMayCreate.open();
  expect((await bob).status).toBe(409);

  expect(await connectionUserIds(server, "corp-saml")).toEqual([alice]);
  expect(
    await server.env.data.scimExternalIds!.getByExternalId(
      TENANT,
      connection.id,
      "ext-1",
    ),
  ).toMatchObject({ user_id: alice });
});

it("answers an error instead of the linked user when the provisioned identity can't be read back", async () => {
  // The identity disappears right after the create (with account linking)
  // committed.
  let committed = false;
  const server = await getTestServer({
    wrapDataAdapter: (data) => ({
      ...data,
      transaction: async (fn) => {
        const result = await data.transaction(fn);
        committed = true;
        return result;
      },
      users: {
        ...data.users,
        get: async (tenantId, userId) =>
          committed && userId === "samlp|corp-saml|alice@example.com"
            ? null
            : data.users.get(tenantId, userId),
      },
    }),
  });
  await server.env.data.users.create(TENANT, {
    user_id: "auth2|existing",
    email: "alice@example.com",
    email_verified: true,
    provider: "auth2",
    connection: "Username-Password-Authentication",
    is_social: false,
  });
  const { request } = await setupScim(server);
  const response = await request("POST", "/Users", {
    userName: "alice@example.com",
    externalId: "ext-1",
  });
  expect(response.status).toBe(500);
  expect(JSON.stringify(await response.json())).not.toContain("auth2|existing");
});

describe("SCIM attribute names and values", () => {
  it("reads attribute names in any case", async () => {
    const server = await getTestServer();
    const { request } = await setupScim(server, {
      name: "corp",
      strategy: "oidc",
    });
    const response = await request("POST", "/Users", {
      USERNAME: "alice@example.com",
      EXTERNALID: "Sub-1",
      Name: { GIVENNAME: "Alice" },
    });
    expect(response.status).toBe(201);
    const created = await response.json();
    expect(created.id).toBe("oidc|corp|Sub-1");
    expect(created.externalId).toBe("Sub-1");
    expect(created.name?.givenName).toBe("Alice");

    const found = await request(
      "GET",
      `/Users?filter=${encodeURIComponent('externalId eq "Sub-1"')}`,
    );
    const body = await found.json();
    expect(body.totalResults).toBe(1);
    expect(body.Resources[0].id).toBe("oidc|corp|Sub-1");
  });

  it("answers 400 invalidSyntax when the body is not a JSON object", async () => {
    const server = await getTestServer();
    const { request } = await setupScim(server, {
      name: "corp",
      strategy: "oidc",
    });

    for (const body of [null, ["alice@example.com"]]) {
      const response = await request("POST", "/Users", body);
      expect(response.status).toBe(400);
      expect((await response.json()).scimType).toBe("invalidSyntax");
    }

    const created = await request("POST", "/Users", {
      userName: "alice@example.com",
      externalId: "Sub-1",
    });
    expect(created.status).toBe(201);
    const { id } = await created.json();
    const replaced = await request(
      "PUT",
      `/Users/${encodeURIComponent(id)}`,
      null,
    );
    expect(replaced.status).toBe(400);
    expect((await replaced.json()).scimType).toBe("invalidSyntax");
  });

  it("rejects a value with a lone surrogate before writing anything", async () => {
    const server = await getTestServer();
    const { request } = await setupScim(server, {
      name: "corp",
      strategy: "oidc",
    });
    const response = await request("POST", "/Users", {
      userName: "alice@example.com",
      externalId: "Sub-\ud800",
    });
    expect(response.status).toBe(400);
    expect((await response.json()).scimType).toBe("invalidValue");
    expect(await connectionUserIds(server, "corp")).toEqual([]);
  });

  it("keeps valid non-ASCII values as sent", async () => {
    const server = await getTestServer();
    const { request } = await setupScim(server, {
      name: "corp",
      strategy: "oidc",
    });
    const response = await request("POST", "/Users", {
      userName: "asa@example.com",
      externalId: "Åsa-😀",
    });
    expect(response.status).toBe(201);
    expect((await response.json()).id).toBe("oidc|corp|Åsa-😀");
  });

  it("treats boolean filter literals in any case", async () => {
    const server = await getTestServer();
    const { request } = await setupScim(server, {
      user_id_attribute: "emails[primary eq TRUE].value",
    });
    const response = await request("POST", "/Users", {
      userName: "alice@example.com",
      emails: [
        { value: "alice@home.example.com", type: "home", primary: false },
        { value: "alice@work.example.com", type: "work", primary: true },
      ],
    });
    expect(response.status).toBe(201);
    expect((await response.json()).id).toBe(
      "samlp|corp-saml|alice@work.example.com",
    );
  });
});

it("returns the provisioned identity when account linking attaches it to an existing user", async () => {
  const server = await getTestServer();
  const { env } = server;
  await env.data.users.create(TENANT, {
    user_id: "auth2|existing",
    email: "alice@example.com",
    email_verified: true,
    provider: "auth2",
    connection: "Username-Password-Authentication",
    is_social: false,
  });
  const { connection, request } = await setupScim(server);
  const response = await request("POST", "/Users", {
    userName: "alice@example.com",
    externalId: "ext-1",
  });
  expect(response.status).toBe(201);
  const { id } = await response.json();
  expect(id).toBe("samlp|corp-saml|alice@example.com");
  expect(
    (await env.data.users.get(TENANT, "auth2|existing"))!.identities,
  ).toHaveLength(2);
  // The client can address what it just created, by id and by externalId.
  expect(
    (await request("GET", `/Users/${encodeURIComponent(id)}`)).status,
  ).toBe(200);
  expect(
    await env.data.scimExternalIds!.getByUserId(TENANT, connection.id, id),
  ).toMatchObject({ external_id: "ext-1" });
});

describe("SCIM user ids in URLs", () => {
  it.each([
    "alice@example.com",
    "CORP/alice smith",
    "50%/a%2Fb",
    "a?b#c&d+e",
    "åsa|1",
  ])("round-trips %s", async (value) => {
    const server = await getTestServer();
    const { base, request } = await setupScim(server, {
      user_id_attribute: "externalId",
    });
    const response = await request("POST", "/Users", {
      userName: "alice@example.com",
      externalId: value,
    });
    expect(response.status).toBe(201);
    const created = await response.json();
    const id = `samlp|corp-saml|${value}`;
    const path = `/Users/${encodeURIComponent(id)}`;
    expect(created.id).toBe(id);
    expect(created.meta.location.endsWith(`${base}${path}`)).toBe(true);
    expect(response.headers.get("location")).toBe(created.meta.location);

    const got = await request("GET", path);
    expect(got.status).toBe(200);
    expect((await got.json()).id).toBe(id);

    // Neither PUT nor PATCH changes the id, also when they change the
    // attribute it was built from.
    const put = await request("PUT", path, {
      userName: "alice@example.com",
      externalId: "renamed-1",
      active: true,
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ id, externalId: "renamed-1" });
    const patch = await request("PATCH", path, {
      Operations: [
        { op: "replace", path: "externalId", value: "renamed-2" },
        { op: "replace", path: "userName", value: "renamed@example.com" },
      ],
    });
    expect(patch.status).toBe(200);
    expect(await patch.json()).toMatchObject({ id, externalId: "renamed-2" });

    // As a group member, by value and by value filter.
    const group = await request("POST", "/Groups", {
      displayName: "Team",
      members: [{ value: id }],
    });
    expect(group.status).toBe(201);
    const groupBody = await group.json();
    expect(groupBody.members).toEqual([
      expect.objectContaining({
        value: id,
        $ref: created.meta.location,
      }),
    ]);
    const removed = await request("PATCH", `/Groups/${groupBody.id}`, {
      Operations: [{ op: "remove", path: `members[value eq "${id}"]` }],
    });
    expect(removed.status).toBeLessThan(300);
    const after = await (
      await request("GET", `/Groups/${groupBody.id}`)
    ).json();
    expect(after.members ?? []).toEqual([]);

    expect((await request("DELETE", path)).status).toBe(204);
    expect((await request("GET", path)).status).toBe(404);
  });
});

it("maps an adapter conflict to 409 whatever HTTPException class it comes from", async () => {
  const server = await getTestServer({
    wrapDataAdapter: (data) => ({
      ...data,
      users: {
        ...data.users,
        rawCreate: async () => {
          throw new HTTPException(409, { message: "User already exists" });
        },
      },
      transaction: (fn) =>
        data.transaction((trx) =>
          fn({
            ...trx,
            users: {
              ...trx.users,
              rawCreate: async () => {
                throw Object.assign(new Error("exists"), { status: 409 });
              },
            },
          }),
        ),
    }),
  });
  const { request } = await setupScim(server);
  const response = await request("POST", "/Users", { userName: "alice" });
  expect(response.status).toBe(409);
  expect((await response.json()).scimType).toBe("uniqueness");
});
