import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testClient } from "hono/testing";
import {
  AuthorizationResponseType,
  ConnectionInsert,
} from "@authhero/adapter-interfaces";
import { findHrdConnection } from "../../src/helpers/hrd";
import {
  IdentityConflictError,
  findFederatedUser,
} from "../../src/helpers/provisioning/identity";
import { DIRECTORY_SCOPES, MockGoogle } from "../helpers/mock-google";
import { TestServer, getTestServer } from "../helpers/test-server";
import { getAdminToken } from "../helpers/token";

const TENANT = "tenantId";
const CONNECTION = "con_google";
const OPTIONS: NonNullable<ConnectionInsert["options"]> = {
  client_id: "google-client",
  client_secret: "google-secret",
  domain: "acme.example",
};

describe("google-apps connections", () => {
  let google: MockGoogle;

  beforeEach(() => {
    google = new MockGoogle().install();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function setup(
    options: Partial<ConnectionInsert["options"]> = {},
    provisioning = false,
  ) {
    const server = await getTestServer();
    await server.env.data.connections.create(TENANT, {
      id: CONNECTION,
      name: "acme",
      strategy: "google-apps",
      options: { ...OPTIONS, ...options },
    });
    if (provisioning) await enableProvisioning(server);
    return server;
  }

  async function enableProvisioning(server: TestServer) {
    await server.env.data.directoryProvisionings?.create(TENANT, {
      connection_id: CONNECTION,
      strategy: "google-apps",
      mapping: [{ auth0: "email", idp: "primaryEmail" }],
      synchronize_automatically: false,
      synchronize_groups: "off",
    });
  }

  async function startLogin(server: TestServer) {
    const response = await testClient(
      server.oauthApp,
      server.env,
    ).authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        state: "state",
        connection: "acme",
        response_type: AuthorizationResponseType.CODE,
      },
    });
    expect(response.status).toBe(302);
    return new URL(response.headers.get("location") ?? "");
  }

  async function signIn(server: TestServer, claims: Record<string, unknown>) {
    google.claims = {
      sub: "1001",
      email: "anna@acme.example",
      email_verified: true,
      hd: "acme.example",
      name: "Anna Berg",
      given_name: "Anna",
      family_name: "Berg",
      ...claims,
    };
    const state = (await startLogin(server)).searchParams.get("state") ?? "";
    const visit = async (url: string) => {
      const response = await server.oauthApp.request(url, {}, server.env);
      return new URL(
        response.headers.get("location") ?? "none:",
        "http://localhost:3000",
      );
    };
    const location = await visit(
      `/login/callback?${new URLSearchParams({ state, code: "code" })}`,
    );
    return location.pathname === "/authorize/resume"
      ? visit(location.pathname + location.search)
      : location;
  }

  const listUsers = async (server: TestServer, q: string) =>
    (
      await server.env.data.users.list(TENANT, {
        page: 0,
        per_page: 10,
        include_totals: false,
        q,
      })
    ).users;

  describe("sign-in", () => {
    it("sends the user to Google with the customer's domain", async () => {
      const server = await setup();
      const url = await startLogin(server);
      expect(url.origin).toBe("https://accounts.google.com");
      expect(url.searchParams.get("hd")).toBe("acme.example");
      expect(url.searchParams.get("scope")).toBe("openid email profile");
      expect(url.searchParams.get("redirect_uri")).toBe(
        "http://localhost:3000/login/callback",
      );
    });

    it("creates an enterprise user with Auth0's id", async () => {
      const server = await setup();
      const location = await signIn(server, {});
      expect(location.href).toContain("code=");

      const user = await server.env.data.users.get(
        TENANT,
        "google-apps|anna@acme.example",
      );
      expect(user).toMatchObject({
        email: "anna@acme.example",
        name: "Anna Berg",
        provider: "google-apps",
        connection: "acme",
        is_social: false,
      });
      expect(user?.profileData).not.toContain("external_id");
      const mapping = await server.env.data.scimExternalIds?.getByExternalId(
        TENANT,
        CONNECTION,
        "1001",
      );
      expect(mapping?.user_id).toBe(user?.user_id);
    });

    it("uses the Google id with map_user_id_to_id", async () => {
      const server = await setup({ map_user_id_to_id: true });
      await signIn(server, {});
      expect(
        await server.env.data.users.get(TENANT, "google-apps|1001"),
      ).toMatchObject({ email: "anna@acme.example" });
    });

    it("keeps the user when the email is changed in Google", async () => {
      const server = await setup();
      await signIn(server, {});
      await signIn(server, { email: "anna.lind@acme.example" });

      const users = await listUsers(server, "provider:google-apps");
      expect(users.map((it) => it.user_id)).toEqual([
        "google-apps|anna@acme.example",
      ]);
    });

    it("does not hand a reused email to another person", async () => {
      const server = await setup();
      await signIn(server, {});
      // Another employee is given the address of somebody who changed theirs.
      const location = await signIn(server, { sub: "2002" });
      expect(location.searchParams.get("error")).toBe("access_denied");
      expect(await listUsers(server, "provider:google-apps")).toHaveLength(1);
    });

    it.each([
      ["email as the user id", {}, "google-apps|anna@acme.example"],
      [
        "the Google id as the user id",
        { map_user_id_to_id: true },
        "google-apps|9009",
      ],
      [
        "the same Google id as the user id",
        { map_user_id_to_id: true },
        "google-apps|1001",
      ],
    ])(
      "never signs in as a user of another connection, with %s",
      async (_name, options, user_id) => {
        const server = await setup(options);
        await server.env.data.connections.create(TENANT, {
          id: "con_other",
          name: "other",
          strategy: "google-apps",
          options: { ...OPTIONS, ...options },
        });
        const theirs = await server.env.data.users.create(TENANT, {
          user_id,
          email: "anna@acme.example",
          email_verified: true,
          name: "Theirs",
          provider: "google-apps",
          connection: "other",
          is_social: false,
        });

        const location = await signIn(server, {});
        expect(location.searchParams.get("error")).toBe("access_denied");
        expect(await listUsers(server, "provider:google-apps")).toHaveLength(1);
        expect(await server.env.data.users.get(TENANT, user_id)).toMatchObject({
          name: "Theirs",
          connection: "other",
          login_count: theirs.login_count,
        });
        // At most the person's claim of their own, unused id is left. It is
        // shared with the sync, so a failed create doesn't remove it.
        const claim = await server.env.data.scimExternalIds?.getByExternalId(
          TENANT,
          CONNECTION,
          "1001",
        );
        if (claim) {
          expect(claim.user_id).not.toBe(user_id);
          expect(
            await server.env.data.users.get(TENANT, claim.user_id),
          ).toBeNull();
        }
      },
    );

    it("adopts a migrated user without a stored Google id", async () => {
      const server = await setup();
      await server.env.data.users.create(TENANT, {
        user_id: "google-apps|anna@acme.example",
        email: "anna@acme.example",
        email_verified: true,
        provider: "google-apps",
        connection: "acme",
        is_social: false,
      });
      const location = await signIn(server, {});
      expect(location.href).toContain("code=");
      expect(await listUsers(server, "provider:google-apps")).toHaveLength(1);
      expect(
        (
          await server.env.data.scimExternalIds?.getByExternalId(
            TENANT,
            CONNECTION,
            "1001",
          )
        )?.user_id,
      ).toBe("google-apps|anna@acme.example");
    });

    it.each([
      ["another company", { hd: "other.example", email: "a@other.example" }],
      // Anybody can make a consumer Google account with a company address.
      ["a consumer account with a company email", { hd: undefined }],
      ["a subdomain", { hd: "sub.acme.example", email: "a@sub.acme.example" }],
      ["an unverified email", { email_verified: false }],
      ["an email outside the domain", { email: "anna@gmail.example" }],
    ])("refuses %s", async (_name, claims) => {
      const server = await setup();
      const location = await signIn(server, claims);
      expect(location.searchParams.get("error")).toBe("access_denied");
      expect(await listUsers(server, "provider:google-apps")).toHaveLength(0);
    });

    it("accepts the aliases of the domain", async () => {
      const server = await setup({ domain_aliases: ["acme-labs.example"] });
      const location = await signIn(server, {
        hd: "acme-labs.example",
        email: "anna@acme-labs.example",
      });
      expect(location.href).toContain("code=");
    });

    it("is found by the email domain (home realm discovery)", async () => {
      const server = await setup();
      const connection = await server.env.data.connections.get(
        TENANT,
        CONNECTION,
      );
      const connections = connection ? [connection] : [];
      expect(findHrdConnection("x@acme.example", connections)?.name).toBe(
        "acme",
      );
      expect(findHrdConnection("x@other.example", connections)).toBeFalsy();
    });
  });

  describe("linking", () => {
    const olderUser = (server: TestServer) =>
      server.env.data.users.create(TENANT, {
        user_id: "email|older",
        email: "anna@acme.example",
        email_verified: true,
        provider: "email",
        connection: "email",
        is_social: false,
      });

    it("links to an existing user by email without directory sync", async () => {
      const server = await setup();
      await olderUser(server);
      await signIn(server, {});
      expect(
        await server.env.data.users.get(
          TENANT,
          "google-apps|anna@acme.example",
        ),
      ).toMatchObject({ linked_to: "email|older" });
    });

    it("keeps a provisioned user primary", async () => {
      const server = await setup({ api_enable_users: true }, true);
      await olderUser(server);
      await signIn(server, {});
      const user = await server.env.data.users.get(
        TENANT,
        "google-apps|anna@acme.example",
      );
      expect(user?.linked_to ?? null).toBeNull();

      const token = await getAdminToken();
      const link = (primary: string, provider: string, user_id: string) =>
        server.managementApp.request(
          `/users/${encodeURIComponent(primary)}/identities`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "tenant-id": TENANT,
              "content-type": "application/json",
            },
            body: JSON.stringify({ provider, user_id }),
          },
          server.env,
        );
      const refused = await link(
        "email|older",
        "google-apps",
        "anna@acme.example",
      );
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain("must be the primary account");

      const accepted = await link(
        "google-apps|anna@acme.example",
        "email",
        "older",
      );
      expect(accepted.status, await accepted.clone().text()).toBe(201);
    });

    it("refuses a link that a pre-update hook adds to a provisioned user", async () => {
      const server = await setup({ api_enable_users: true }, true);
      await olderUser(server);
      await signIn(server, {});
      const userId = "google-apps|anna@acme.example";
      server.env.hooks = {
        onExecutePreUserUpdate: async (_event, api) => {
          await api.user.setUserMetadata("linked_to", "email|older");
        },
      };
      const response = await server.managementApp.request(
        `/users/${encodeURIComponent(userId)}`,
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${await getAdminToken()}`,
            "tenant-id": TENANT,
            "content-type": "application/json",
          },
          body: JSON.stringify({ given_name: "Anna" }),
        },
        server.env,
      );
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("must be the primary account");
      const user = await server.env.data.users.get(TENANT, userId);
      expect(user?.linked_to ?? null).toBeNull();
    });
  });

  describe("claims", () => {
    const userId = "google-apps|anna@acme.example";
    const identity = (external_id: string) => ({
      tenant_id: TENANT,
      connection: { id: CONNECTION, name: "acme" },
      external_id,
      user_id: userId,
    });

    it("claims a new user before it is created", async () => {
      const server = await setup();
      const externalIds = server.env.data.scimExternalIds;
      if (!externalIds) throw new Error("no scimExternalIds");
      const create = externalIds.create.bind(externalIds);
      const existed: boolean[] = [];
      vi.spyOn(externalIds, "create").mockImplementation(
        async (tenant_id, insert) => {
          existed.push(
            !!(await server.env.data.users.get(tenant_id, insert.user_id)),
          );
          return create(tenant_id, insert);
        },
      );
      await signIn(server, {});
      expect(existed).toEqual([false]);
      expect(await server.env.data.users.get(TENANT, userId)).toBeTruthy();
    });

    it("keeps another identity out while a new user is created", async () => {
      const server = await setup();
      const data = server.env.data;
      await data.scimExternalIds?.create(TENANT, {
        connection_id: CONNECTION,
        external_id: "first",
        user_id: userId,
      });
      await expect(
        findFederatedUser(data, identity("second")),
      ).rejects.toBeInstanceOf(IdentityConflictError);
      // The same identity goes on.
      await expect(
        findFederatedUser(data, identity("first")),
      ).resolves.toBeNull();
    });

    it("keeps a recent claim of the same person for another id", async () => {
      const server = await setup();
      const data = server.env.data;
      // An operation that saw the person's previous email claimed that id and
      // is still creating the user.
      const previous = "google-apps|anna.old@acme.example";
      await data.scimExternalIds?.create(TENANT, {
        connection_id: CONNECTION,
        external_id: "first",
        user_id: previous,
      });
      await expect(
        findFederatedUser(data, identity("first")),
      ).rejects.toBeInstanceOf(IdentityConflictError);
      expect(
        await data.scimExternalIds?.getByExternalId(
          TENANT,
          CONNECTION,
          "first",
        ),
      ).toMatchObject({ user_id: previous });

      // A claim that old was left by a creation that failed.
      const later = Date.now() + 6 * 60 * 1000;
      vi.spyOn(Date, "now").mockReturnValue(later);
      await expect(
        findFederatedUser(data, identity("first")),
      ).resolves.toBeNull();
      expect(
        await data.scimExternalIds?.getByExternalId(
          TENANT,
          CONNECTION,
          "first",
        ),
      ).toBeNull();
    });

    it("removes the old claim of a user that was never created", async () => {
      const server = await setup();
      const data = server.env.data;
      await data.scimExternalIds?.create(TENANT, {
        connection_id: CONNECTION,
        external_id: "first",
        user_id: userId,
      });
      const later = Date.now() + 6 * 60 * 1000;
      vi.spyOn(Date, "now").mockReturnValue(later);
      await expect(
        findFederatedUser(data, identity("second")),
      ).resolves.toBeNull();
      expect(
        await data.scimExternalIds?.getByUserId(TENANT, CONNECTION, userId),
      ).toBeNull();
    });

    it("keeps an old claim whose user is created right then", async () => {
      const server = await setup();
      const data = server.env.data;
      const externalIds = data.scimExternalIds;
      if (!externalIds) throw new Error("no scimExternalIds");
      await externalIds.create(TENANT, {
        connection_id: CONNECTION,
        external_id: "first",
        user_id: userId,
      });
      const later = Date.now() + 6 * 60 * 1000;
      vi.spyOn(Date, "now").mockReturnValue(later);
      // The first identity's creation finishes after the claim was read.
      const getByUserId = externalIds.getByUserId.bind(externalIds);
      vi.spyOn(externalIds, "getByUserId").mockImplementation(
        async (...args) => {
          const claim = await getByUserId(...args);
          await data.users.create(TENANT, {
            user_id: userId,
            email: "anna@acme.example",
            email_verified: true,
            provider: "google-apps",
            connection: "acme",
            is_social: false,
          });
          return claim;
        },
      );
      await findFederatedUser(data, identity("second"));
      vi.restoreAllMocks();
      expect(
        await externalIds.getByUserId(TENANT, CONNECTION, userId),
      ).toMatchObject({ external_id: "first" });
    });
  });

  describe("automatic linking of a provisioned user", () => {
    const SYNCED = "google-apps|anna@acme.example";
    const synced = {
      user_id: SYNCED,
      email: "anna@acme.example",
      email_verified: true,
      provider: "google-apps",
      connection: "acme",
      is_social: false,
    };

    it.each([
      ["with directory sync", true, SYNCED],
      ["without it, where the older account wins", false, "email|older"],
    ])("chooses the primary %s", async (_name, provisioning, primary) => {
      const server = await setup({ api_enable_users: true }, provisioning);
      const { data } = server.env;
      await data.users.create(TENANT, {
        ...synced,
        user_id: "email|older",
        email: "old@acme.example",
        provider: "email",
        connection: "email",
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await data.users.create(TENANT, synced);

      // The older account changes its email to the synced user's.
      const response = await server.managementApp.request(
        `/users/${encodeURIComponent("email|older")}`,
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${await getAdminToken()}`,
            "tenant-id": TENANT,
            "content-type": "application/json",
          },
          body: JSON.stringify({ email: synced.email, email_verified: true }),
        },
        server.env,
      );
      expect(response.status, await response.clone().text()).toBe(200);

      const secondary = primary === SYNCED ? "email|older" : SYNCED;
      expect((await data.users.get(TENANT, secondary))?.linked_to).toBe(
        primary,
      );
      expect(
        (await data.users.get(TENANT, primary))?.linked_to ?? null,
      ).toBeNull();
    });

    it("is respected by the account-linking template", async () => {
      const server = await setup({ api_enable_users: true }, true);
      const { data } = server.env;
      await data.hooks.create(TENANT, {
        trigger_id: "post-user-login",
        template_id: "account-linking",
        enabled: true,
      });
      await data.users.create(TENANT, {
        ...synced,
        user_id: "email|older",
        provider: "email",
        connection: "email",
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await data.users.create(TENANT, synced);

      expect((await signIn(server, {})).href).toContain("code=");
      expect((await data.users.get(TENANT, "email|older"))?.linked_to).toBe(
        SYNCED,
      );
    });
  });

  describe("setup", () => {
    const API = { api_enable_users: true, api_enable_groups: true };
    const openLink = (server: TestServer, ticket = CONNECTION) =>
      server.oauthApp.request(
        `/p/google-apps/${ticket}?tenant_id=${TENANT}`,
        {},
        server.env,
      );

    async function begin(server: TestServer) {
      const response = await openLink(server);
      expect(response.status, await response.clone().text()).toBe(302);
      return new URL(response.headers.get("location") ?? "");
    }

    /** An administrator of the customer who allows everything. */
    function consent(overrides: Record<string, unknown> = {}) {
      google.claims = {
        sub: "1",
        email: "admin@acme.example",
        email_verified: true,
        hd: "acme.example",
        ...overrides,
      };
      google.tokens = {
        refresh_token: "refresh-1",
        scope: ["openid", ...DIRECTORY_SCOPES].join(" "),
      };
    }

    const finish = (server: TestServer, state: string | null, extra = {}) =>
      server.oauthApp.request(
        `/login/callback?${new URLSearchParams({
          state: state ?? "",
          code: "code",
          ...extra,
        })}`,
        {},
        server.env,
      );

    const storedOptions = async (server: TestServer) =>
      (await server.env.data.connections.get(TENANT, CONNECTION))?.options;

    it("asks for read access to the directory and stores the tokens", async () => {
      const server = await setup(API);
      const url = await begin(server);
      expect(url.origin).toBe("https://accounts.google.com");
      expect(url.searchParams.get("access_type")).toBe("offline");
      expect(url.searchParams.get("prompt")).toBe("consent");
      expect(url.searchParams.get("scope")?.split(" ")).toEqual([
        "openid",
        "email",
        "profile",
        ...DIRECTORY_SCOPES,
      ]);
      expect(url.searchParams.get("code_challenge")).toBeTruthy();
      expect(url.href).not.toContain("google-secret");

      consent();
      const response = await finish(server, url.searchParams.get("state"));
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("Setup completed");
      expect(await storedOptions(server)).toMatchObject({
        ...OPTIONS,
        ...API,
        admin_refresh_token: "refresh-1",
        admin_access_token: "access-1",
        admin_access_token_expiresin: expect.stringMatching(/Z$/),
      });
    });

    it("only asks for users when groups are off", async () => {
      const server = await setup({ api_enable_users: true });
      const url = await begin(server);
      expect(url.searchParams.get("scope")).not.toContain("group");
    });

    it("needs directory access to be turned on", async () => {
      const server = await setup();
      const response = await openLink(server);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("not turned on");
    });

    it("refuses links to other connections", async () => {
      const server = await setup(API);
      for (const ticket of ["unknown", "mock-strategy"]) {
        expect((await openLink(server, ticket)).status).toBe(400);
      }
    });

    it("uses a state once", async () => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      consent();
      expect((await finish(server, state)).status).toBe(200);
      const again = await finish(server, state);
      expect(again.status).toBe(400);
      expect(await again.text()).toContain("already completed");
      expect(google.tokenRequests).toHaveLength(1);
    });

    it("refuses an expired or unknown state", async () => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60_000 });
      try {
        expect((await finish(server, state)).status).toBe(400);
      } finally {
        vi.useRealTimers();
      }
      expect((await finish(server, "directory.unknown")).status).toBe(400);
      expect(google.tokenRequests).toHaveLength(0);
    });

    it("refuses a state of another tenant", async () => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      const response = await server.oauthApp.request(
        `/login/callback?state=${state}&code=code`,
        { headers: { "tenant-id": "otherTenant" } },
        server.env,
      );
      expect(response.status).toBe(400);
      expect(google.tokenRequests).toHaveLength(0);
    });

    it("keeps setup and sign-in states apart", async () => {
      const server = await setup(API);
      const login = (await startLogin(server)).searchParams.get("state");
      consent();
      await finish(server, login);
      expect((await storedOptions(server))?.admin_refresh_token).toBe(
        undefined,
      );
    });

    it.each([
      [
        "an administrator of another company",
        { hd: "other.example" },
        /domain/,
      ],
      ["a consumer account", { hd: undefined }, /domain/],
    ])("refuses %s", async (_name, claims, message) => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      consent(claims);
      const response = await finish(server, state);
      expect(response.status).toBe(400);
      expect(await response.text()).toMatch(message);
      expect((await storedOptions(server))?.admin_refresh_token).toBe(
        undefined,
      );
    });

    it("refuses an employee who is not an administrator, and keeps the working consent", async () => {
      const server = await setup({ ...API, admin_refresh_token: "working" });
      const state = (await begin(server)).searchParams.get("state");
      consent();
      google.failures.push({
        path: /^users$/,
        status: 403,
        reason: "forbidden",
        message: "Not Authorized to access this resource/api",
      });
      const response = await finish(server, state);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("administrator");
      expect((await storedOptions(server))?.admin_refresh_token).toBe(
        "working",
      );
    });

    it("refuses a partial consent", async () => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      consent();
      google.tokens.scope = `openid ${DIRECTORY_SCOPES[0]}`;
      const response = await finish(server, state);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("Some of the access");
    });

    it("refuses a consent for settings that have changed since", async () => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      await server.env.data.connections.update(TENANT, CONNECTION, {
        options: { ...OPTIONS, ...API, domain: "other.example" },
      });
      consent();
      const response = await finish(server, state);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("was changed");
      expect(google.tokenRequests).toHaveLength(0);
    });

    /** Run `edit` while the setup is checking the directory with Google. */
    function editDuringCheck(edit: () => Promise<unknown>) {
      const handle = google.handle.bind(google);
      vi.spyOn(google, "handle").mockImplementation(async (request) => {
        if (new URL(request.url).pathname.endsWith("/users")) await edit();
        return handle(request);
      });
    }

    it("keeps edits made to the connection during the setup", async () => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      consent();
      editDuringCheck(() =>
        server.env.data.connections.update(TENANT, CONNECTION, {
          options: { ...OPTIONS, ...API, client_secret: "rotated-secret" },
        }),
      );
      expect((await finish(server, state)).status).toBe(200);
      expect(await storedOptions(server)).toMatchObject({
        client_secret: "rotated-secret",
        admin_refresh_token: "refresh-1",
      });
    });

    it("refuses a consent when the domains change during the setup", async () => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      consent();
      editDuringCheck(() =>
        server.env.data.connections.update(TENANT, CONNECTION, {
          options: { ...OPTIONS, ...API, domain: "other.example" },
        }),
      );
      const response = await finish(server, state);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("was changed");
      const options = await storedOptions(server);
      expect(options?.domain).toBe("other.example");
      expect(options?.admin_refresh_token).toBeUndefined();
    });

    it("refuses a consent when directory access was turned off since", async () => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      await server.env.data.connections.update(TENANT, CONNECTION, {
        options: { ...OPTIONS, ...API, api_enable_users: false },
      });
      consent();
      const response = await finish(server, state);
      expect(response.status).toBe(400);
      expect((await storedOptions(server))?.admin_refresh_token).toBe(
        undefined,
      );
    });

    it("refuses a consent when directory access is turned off during the setup", async () => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      consent();
      editDuringCheck(() =>
        server.env.data.connections.update(TENANT, CONNECTION, {
          options: { ...OPTIONS, ...API, api_enable_users: false },
        }),
      );
      const response = await finish(server, state);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("was changed");
      const options = await storedOptions(server);
      expect(options?.api_enable_users).toBe(false);
      expect(options?.admin_refresh_token).toBeUndefined();
    });

    it("refuses a consent when the connection is edited right before the write", async () => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      consent();
      const { connections } = server.env.data;
      const get = connections.get.bind(connections);
      const update = connections.update.bind(connections);
      let checked = false;
      let edited = false;
      editDuringCheck(async () => {
        checked = true;
      });
      // The setup's last read sees the connection as it was; the edit lands
      // between that read and the write, in the same millisecond.
      vi.spyOn(connections, "get").mockImplementation(async (...args) => {
        const read = await get(...args);
        if (checked && !edited && read?.updated_at) {
          edited = true;
          vi.useFakeTimers({
            toFake: ["Date"],
            now: Date.parse(read.updated_at),
          });
          try {
            await update(TENANT, CONNECTION, {
              options: { ...OPTIONS, ...API, client_secret: "rotated-secret" },
            });
          } finally {
            vi.useRealTimers();
          }
        }
        return read;
      });
      const response = await finish(server, state);
      expect(edited).toBe(true);
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("was changed");
      vi.restoreAllMocks();
      const options = await storedOptions(server);
      expect(options?.client_secret).toBe("rotated-secret");
      expect(options?.admin_refresh_token).toBeUndefined();
    });

    it("shows a page when the administrator declines, without Google's text", async () => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      const response = await finish(server, state, {
        error: "<script>alert(1)</script>",
      });
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain("<script>alert");
    });

    it("logs the result without tokens", async () => {
      const server = await setup(API);
      const state = (await begin(server)).searchParams.get("state");
      consent();
      await finish(server, state);
      const { logs } = await server.env.data.logs.list(TENANT, {
        page: 0,
        per_page: 50,
        include_totals: false,
      });
      const text = JSON.stringify(logs);
      expect(text).toContain("administrator setup completed");
      expect(text).toContain("admin@acme.example");
      expect(text).not.toMatch(/refresh-1|access-1|google-secret/);
    });
  });

  describe("Management API", () => {
    async function request(
      server: TestServer,
      method: string,
      path: string,
      body?: unknown,
    ) {
      return server.managementApp.request(
        path,
        {
          method,
          headers: {
            authorization: `Bearer ${await getAdminToken()}`,
            "tenant-id": TENANT,
            "content-type": "application/json",
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
        server.env,
      );
    }
    const path = `/connections/${CONNECTION}`;
    const CONSENTED = {
      api_enable_users: true,
      admin_access_token: "secret-access",
      admin_access_token_expiresin: "2030-01-01T00:00:00.000Z",
      admin_refresh_token: "secret-refresh",
    };

    it("creates a connection from an Auth0 body", async () => {
      const server = await getTestServer();
      const response = await request(server, "POST", "/connections", {
        name: "acme",
        strategy: "google-apps",
        options: { ...OPTIONS, scope: ["email", "profile"] },
      });
      expect(response.status, await response.clone().text()).toBe(201);
      const connection = await response.json();
      expect(connection).toMatchObject({
        strategy: "google-apps",
        options: { domain: "acme.example" },
        provisioning_ticket_url: `http://localhost:3000/p/google-apps/${connection.id}?tenant_id=${TENANT}`,
      });
    });

    it.each([
      ["no domain", { domain: undefined }, /options.domain/],
      ["groups without users", { api_enable_groups: true }, /api_enable_users/],
    ])("refuses %s", async (_name, options, message) => {
      const server = await getTestServer();
      const response = await request(server, "POST", "/connections", {
        name: "acme",
        strategy: "google-apps",
        options: { ...OPTIONS, ...options },
      });
      expect(response.status).toBe(400);
      expect(await response.text()).toMatch(message);
    });

    it("never returns or logs the administrator's tokens", async () => {
      const server = await setup(CONSENTED);
      for (const response of [
        await request(server, "GET", path),
        await request(server, "GET", "/connections"),
        await request(server, "GET", "/clients/clientId/connections"),
        await request(server, "PATCH", path, {
          options: { ...OPTIONS, api_enable_users: true },
        }),
      ]) {
        expect(response.status).toBe(200);
        expect(await response.text()).not.toMatch(
          /secret-access|secret-refresh/,
        );
      }
      const { logs } = await server.env.data.logs.list(TENANT, {
        page: 0,
        per_page: 50,
        include_totals: false,
      });
      expect(JSON.stringify(logs)).not.toMatch(/secret-access|secret-refresh/);
    });

    it("lets only the setup write the administrator's tokens", async () => {
      const FORGED = {
        admin_access_token: "forged-access",
        admin_access_token_expiresin: "2099-01-01T00:00:00.000Z",
        admin_refresh_token: "forged-refresh",
      };
      const server = await getTestServer();
      const created = await request(server, "POST", "/connections", {
        id: CONNECTION,
        name: "acme",
        strategy: "google-apps",
        options: { ...OPTIONS, api_enable_users: true, ...FORGED },
      });
      expect(created.status, await created.clone().text()).toBe(201);
      const stored = async () =>
        (await server.env.data.connections.get(TENANT, CONNECTION))?.options;
      expect(await stored()).not.toHaveProperty("admin_refresh_token");
      expect(await stored()).not.toHaveProperty("admin_access_token");
      expect(await stored()).not.toHaveProperty("admin_access_token_expiresin");

      const patched = await request(server, "PATCH", path, {
        options: { ...OPTIONS, api_enable_users: true, ...FORGED },
      });
      expect(patched.status, await patched.clone().text()).toBe(200);
      expect(await stored()).not.toHaveProperty("admin_refresh_token");

      // A consent that was given is kept, not replaced.
      await server.env.data.connections.update(TENANT, CONNECTION, {
        options: { ...OPTIONS, ...CONSENTED },
      });
      await request(server, "PATCH", path, {
        options: { ...OPTIONS, api_enable_users: true, ...FORGED },
      });
      expect(await stored()).toMatchObject(CONSENTED);
    });

    it("doesn't undo a setup that finishes during a write of the options", async () => {
      const server = await setup();
      const { connections } = server.env.data;
      const update = connections.update.bind(connections);
      let consented = false;
      vi.spyOn(connections, "update").mockImplementation(async (...args) => {
        if (!consented) {
          consented = true;
          await update(TENANT, CONNECTION, {
            options: { ...OPTIONS, ...CONSENTED },
          });
        }
        return update(...args);
      });
      const response = await request(server, "PATCH", path, {
        options: { ...OPTIONS, api_enable_users: true, scope: ["email"] },
      });
      expect(response.status).toBe(409);
      vi.restoreAllMocks();
      expect(
        (await connections.get(TENANT, CONNECTION))?.options,
      ).toMatchObject(CONSENTED);
    });

    it("keeps the consent through a read and write of the options", async () => {
      const server = await setup(CONSENTED);
      const read = await (await request(server, "GET", path)).json();
      const response = await request(server, "PATCH", path, {
        options: {
          ...read.options,
          set_user_root_attributes: "never_on_login",
        },
      });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(
        (await server.env.data.connections.get(TENANT, CONNECTION))?.options,
      ).toMatchObject(CONSENTED);
    });

    it.each([
      ["client id", { client_id: "another-client" }],
      ["domain", { domain: "other.example" }],
      ["Users API", { api_enable_users: false }],
    ])("drops the consent when the %s changes", async (_name, options) => {
      const server = await setup(CONSENTED);
      const response = await request(server, "PATCH", path, {
        options: { ...OPTIONS, api_enable_users: true, ...options },
      });
      expect(response.status, await response.clone().text()).toBe(200);
      const stored = await server.env.data.connections.get(TENANT, CONNECTION);
      expect(stored?.options.admin_refresh_token).toBeUndefined();
      expect(stored?.options.admin_access_token).toBeUndefined();
    });

    it("refuses changes that would break user ids", async () => {
      const server = await setup();
      for (const body of [
        { options: { ...OPTIONS, map_user_id_to_id: true } },
        { name: "renamed" },
        { strategy: "oidc" },
      ]) {
        expect((await request(server, "PATCH", path, body)).status).toBe(400);
      }
    });

    it("refuses to turn off the Users API while provisioning is on", async () => {
      const server = await setup(CONSENTED, true);
      const response = await request(server, "PATCH", path, {
        options: { ...OPTIONS, api_enable_users: false },
      });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("api_enable_users");
    });

    it("cleans up when the connection is deleted", async () => {
      const server = await setup(CONSENTED, true);
      await signIn(server, {});
      expect((await request(server, "DELETE", path)).status).toBe(200);
      const { directoryProvisionings, scimExternalIds } = server.env.data;
      expect(await directoryProvisionings?.get(TENANT, CONNECTION)).toBeNull();
      expect(
        await scimExternalIds?.getByExternalId(TENANT, CONNECTION, "1001"),
      ).toBeNull();
    });
  });
});
