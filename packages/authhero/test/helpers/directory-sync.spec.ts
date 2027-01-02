import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthorizationResponseType,
  DirectoryProvisioning,
  DirectoryProvisioningUpdate,
  Group,
} from "@authhero/adapter-interfaces";
import { runDirectorySync } from "../../src";
import {
  adminConsentTokenProvider,
  createGoogleDirectory,
} from "../../src/helpers/directory-sync/google-directory";
import { GOOGLE_DEFAULT_MAPPING } from "../../src/helpers/directory-sync/mapping";
import { newSyncState } from "../../src/helpers/directory-sync/state";
import { listAllMemberIds } from "../../src/helpers/scim/group-members";
import { resolveUserPermissionNames } from "../../src/helpers/effective-authorization";
import { parseJWT } from "../../src/utils/jwt";
import { GoogleUser, MockGoogle } from "./mock-google";
import { getAdminToken } from "./token";
import { TestServer, getTestServer } from "./test-server";

const TENANT = "tenantId";
const CONNECTION = "con_google";
const AUDIENCE = "https://example.com";

const person = (
  id: string,
  name: string,
  extra: Partial<GoogleUser> = {},
): GoogleUser => ({
  id,
  primaryEmail: `${name}@acme.example`,
  name: { fullName: `${name} Test`, givenName: name, familyName: "Test" },
  suspended: false,
  ...extra,
});
const userId = (name: string) => `google-apps|${name}@acme.example`;
const member = (id: string) => ({ type: "USER" as const, id });

describe("directory sync", () => {
  let google: MockGoogle;

  beforeEach(() => {
    google = new MockGoogle().install();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function setup(
    provisioning: DirectoryProvisioningUpdate = {},
    options: Record<string, unknown> = {},
  ) {
    const server = await getTestServer();
    await server.env.data.connections.create(TENANT, {
      id: CONNECTION,
      name: "acme",
      strategy: "google-apps",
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
    });
    await store(server).create(TENANT, {
      connection_id: CONNECTION,
      strategy: "google-apps",
      mapping: [...GOOGLE_DEFAULT_MAPPING],
      synchronize_automatically: true,
      synchronize_groups: "all",
      next_synchronization_at: "2020-01-01T00:00:00.000Z",
      ...provisioning,
    });
    return server;
  }

  function store(server: TestServer) {
    const adapter = server.env.data.directoryProvisionings;
    if (!adapter) throw new Error("no directoryProvisionings adapter");
    return adapter;
  }

  const run = (
    server: TestServer,
    options: { maxWrites?: number; budgetMs?: number } = {},
  ) =>
    runDirectorySync({
      config: { dataAdapter: server.env.data },
      env: server.env,
      ...options,
    });

  const configuration = async (
    server: TestServer,
  ): Promise<DirectoryProvisioning> => {
    const found = await store(server).get(TENANT, CONNECTION);
    if (!found) throw new Error("no configuration");
    return found;
  };

  /** Make the next sync due and run it to the end. */
  async function sync(server: TestServer, options = {}) {
    await store(server).update(TENANT, CONNECTION, {
      next_synchronization_at: "2020-01-01T00:00:00.000Z",
    });
    for (let runs = 0; runs < 50; runs++) {
      const { pending } = await run(server, options);
      if (!pending) return configuration(server);
    }
    throw new Error("the sync does not finish");
  }

  /** Leaves a mapping whose user doesn't exist. */
  async function removeUserButNotMapping(server: TestServer, name: string) {
    const { users, scimExternalIds } = server.env.data;
    const mapping = await scimExternalIds?.getByUserId(
      TENANT,
      CONNECTION,
      userId(name),
    );
    if (!scimExternalIds || !mapping) throw new Error(`no mapping of ${name}`);
    await users.remove(TENANT, userId(name));
    const { external_id, user_id, status } = mapping;
    await scimExternalIds.create(TENANT, {
      connection_id: CONNECTION,
      external_id,
      user_id,
      status,
    });
  }

  const user = (server: TestServer, name: string) =>
    server.env.data.users.get(TENANT, userId(name));

  async function groups(server: TestServer): Promise<Group[]> {
    const found = await server.env.data.groups?.list(TENANT, {
      connection_id: CONNECTION,
      per_page: 100,
    });
    return found?.groups ?? [];
  }
  const groupNames = async (server: TestServer) =>
    (await groups(server)).map((it) => it.name).sort();

  async function members(server: TestServer, name: string) {
    const group = (await groups(server)).find((it) => it.name === name);
    if (!group) throw new Error(`no group ${name}`);
    const found = await server.env.data.userGroups?.listMembers(
      TENANT,
      group.id,
      { per_page: 100 },
    );
    return (found?.members ?? []).map((it) => it.user_id).sort();
  }

  async function logs(server: TestServer, type: string) {
    const found = await server.env.data.logs.list(TENANT, {
      page: 0,
      per_page: 100,
      include_totals: false,
    });
    return found.logs.filter((it) => it.type === type);
  }

  describe("users", () => {
    it("creates enterprise users with the default mapping", async () => {
      google.users = [
        person("1", "anna", { gender: { type: "female" }, isAdmin: true }),
      ];
      const server = await setup();
      const result = await sync(server);
      expect(result).toMatchObject({
        last_synchronization_status: "completed",
        last_synchronization_at: expect.any(String),
      });
      expect(result.last_synchronization_error).toBeUndefined();

      const anna = await user(server, "anna");
      expect(anna).toMatchObject({
        email: "anna@acme.example",
        email_verified: true,
        name: "anna Test",
        given_name: "anna",
        family_name: "Test",
        provider: "google-apps",
        connection: "acme",
        is_social: false,
        blocked: false,
        app_metadata: { external_id: "1" },
      });
      // An object doesn't fit the user's `gender`.
      expect(anna?.gender).toBeUndefined();
      expect(JSON.parse(anna?.profileData ?? "{}")).toMatchObject({
        gender: { type: "female" },
        is_admin: true,
        primaryEmail: "anna@acme.example",
      });
    });

    it("pages through the directory, within the domain", async () => {
      google.pageSize = 2;
      google.users = [
        ...["a", "b", "c", "d", "e"].map((name, i) => person(`${i}`, name)),
        person("99", "x", { primaryEmail: "x@other.example" }),
      ];
      const server = await setup();
      await sync(server);
      const { users } = await server.env.data.users.list(TENANT, {
        page: 0,
        per_page: 100,
        include_totals: false,
        q: "provider:google-apps",
      });
      expect(users.map((it) => it.email).sort()).toEqual(
        ["a", "b", "c", "d", "e"].map((name) => `${name}@acme.example`),
      );
      expect(google.calls(/\/users$/).length).toBeGreaterThanOrEqual(3);
    });

    it("writes nothing when nothing has changed", async () => {
      google.users = [person("1", "anna", { etag: "a", lastLoginTime: "x" })];
      google.groups = [{ id: "g1", name: "Staff", members: [member("1")] }];
      const server = await setup();
      await sync(server);
      const before = await user(server, "anna");

      // These change all the time and are no reason to write.
      google.users = [person("1", "anna", { etag: "b", lastLoginTime: "y" })];
      const update = vi.spyOn(server.env.data.users, "update");
      const create = vi.spyOn(server.env.data.users, "create");
      await sync(server);
      expect(update).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(await user(server, "anna")).toEqual(before);
      const completed = await logs(server, "directory_sync_completed");
      expect(completed).toHaveLength(2);
    });

    it("updates changed attributes and keeps other metadata", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      await sync(server);
      await server.env.data.users.update(TENANT, userId("anna"), {
        app_metadata: { external_id: "1", plan: "gold" },
      });

      google.users = [
        person("1", "anna", {
          name: {
            fullName: "Anna Lind",
            givenName: "Anna",
            familyName: "Lind",
          },
          orgUnitPath: "/Sales",
        }),
      ];
      await sync(server);
      const anna = await user(server, "anna");
      expect(anna).toMatchObject({
        name: "Anna Lind",
        family_name: "Lind",
        app_metadata: { external_id: "1", plan: "gold" },
      });
      expect(JSON.parse(anna?.profileData ?? "{}").orgUnitPath).toBe("/Sales");
    });

    it("keeps the user when the email changes, with the default user id", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      await sync(server);
      google.users = [
        person("1", "anna", { primaryEmail: "anna.lind@acme.example" }),
      ];
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({
        email: "anna.lind@acme.example",
      });
      expect(
        await server.env.data.users.get(
          TENANT,
          "google-apps|anna.lind@acme.example",
        ),
      ).toBeNull();
    });

    it("moves an email from one person to another", async () => {
      google.users = [person("1", "info"), person("2", "bo")];
      const server = await setup({}, { map_user_id_to_id: true });
      await sync(server);
      // The one who takes over the address comes first.
      google.users = [person("2", "info"), person("1", "anna")];
      const result = await sync(server);
      expect(result.last_synchronization_status).toBe("completed");
      const emails = await Promise.all(
        ["1", "2"].map(
          async (id) =>
            (await server.env.data.users.get(TENANT, `google-apps|${id}`))
              ?.email,
        ),
      );
      expect(emails).toEqual(["anna@acme.example", "info@acme.example"]);
    });

    it("reports a reused address with the default user id, and syncs the others", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      await sync(server);
      // Anna left, and a new Anna got her address.
      google.users = [person("2", "anna"), person("3", "bo")];
      google.deletedUsers = [person("1", "anna")];
      const result = await sync(server);
      expect(result.last_synchronization_status).toBe("failed");
      expect(result.last_synchronization_error).toBe(
        "1 user could not be synchronized: user_id_belongs_to_another_user (1)",
      );
      expect(await user(server, "bo")).not.toBeNull();
      expect(await user(server, "anna")).toMatchObject({
        blocked: true,
        app_metadata: { external_id: "1" },
      });
      const [failed] = await logs(server, "directory_sync_failed");
      expect(failed?.details).toMatchObject({
        sync_status: "failed",
        error: {
          user_errors: [
            {
              identity_user_id: "2",
              operation: "upsert",
              reason: "user_id_belongs_to_another_user",
            },
          ],
          user_errors_summary: { user_id_belongs_to_another_user: 1 },
          user_errors_truncated: false,
        },
      });
    });

    it("blocks suspended users, ends their sessions, and unblocks them again", async () => {
      google.users = [person("1", "anna"), person("2", "bo")];
      const server = await setup();
      await sync(server);
      const session = await server.env.data.sessions.create(TENANT, {
        id: "session-1",
        user_id: userId("anna"),
        clients: ["clientId"],
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        used_at: new Date().toISOString(),
        login_session_id: "login",
        device: {
          last_ip: "",
          initial_ip: "",
          last_user_agent: "",
          initial_user_agent: "",
          initial_asn: "",
          last_asn: "",
        },
      });

      google.users = [
        person("1", "anna", { suspended: true }),
        person("2", "bo", { archived: true }),
      ];
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: true });
      expect(await user(server, "bo")).toMatchObject({ blocked: true });
      const after = await server.env.data.sessions.get(TENANT, session.id);
      expect(after === null || !!after.revoked_at).toBe(true);

      google.users = [person("1", "anna"), person("2", "bo")];
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: false });
    });

    it("blocks a suspended user also when their new email is taken", async () => {
      google.users = [person("1", "anna"), person("2", "bo")];
      const server = await setup();
      await sync(server);
      google.users = [
        person("1", "anna", {
          suspended: true,
          primaryEmail: "bo@acme.example",
        }),
        person("2", "bo"),
      ];
      const result = await sync(server);
      expect(result.last_synchronization_error).toContain(
        "email_or_username_is_taken",
      );
      expect(await user(server, "anna")).toMatchObject({
        blocked: true,
        email: "anna@acme.example",
      });
      expect(result.last_synchronization_error).toMatch(/^1 user /);
    });

    it("can still lift its own block after a failed write", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      await sync(server);
      const externalIds = server.env.data.scimExternalIds;
      if (!externalIds?.setStatus) throw new Error("no setStatus");
      const setStatus = externalIds.setStatus.bind(externalIds);

      // The block is recorded first, so a failed record blocks nothing yet.
      vi.spyOn(externalIds, "setStatus").mockRejectedValueOnce(
        new Error("database unavailable"),
      );
      google.users = [person("1", "anna", { suspended: true })];
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: false });
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: true });
      google.users = [person("1", "anna")];
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: false });

      // A block is never written before it is recorded as the sync's own.
      const blockedWhenRecorded: boolean[] = [];
      vi.spyOn(externalIds, "setStatus").mockImplementation(
        async (tenant_id, connection_id, user_id, status) => {
          const before = await server.env.data.users.get(tenant_id, user_id);
          if (status !== "active") blockedWhenRecorded.push(!!before?.blocked);
          return setStatus(tenant_id, connection_id, user_id, status);
        },
      );
      google.users = [person("1", "anna", { suspended: true })];
      await sync(server);
      google.users = [person("2", "bo")];
      google.deletedUsers = [person("1", "anna")];
      await sync(server);
      expect(blockedWhenRecorded[0]).toBe(false);
    });

    it("leaves a user of another connection alone when the id has moved there", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      await sync(server);
      await removeUserButNotMapping(server, "anna");
      await server.env.data.users.create(TENANT, {
        user_id: userId("anna"),
        email: "anna@acme.example",
        email_verified: true,
        name: "Other",
        provider: "google-apps",
        connection: "other",
        is_social: false,
      });

      google.users = [person("1", "anna", { suspended: true })];
      const result = await sync(server);
      expect(result.last_synchronization_error).toContain(
        "user_id_belongs_to_another_user",
      );
      expect(await user(server, "anna")).toMatchObject({
        connection: "other",
        name: "Other",
        blocked: false,
      });
    });

    it("blocks suspended users also when the mapping leaves it out", async () => {
      google.users = [person("1", "anna", { suspended: true })];
      const server = await setup({
        mapping: [{ auth0: "email", idp: "primaryEmail" }],
      });
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: true });
    });

    it("leaves an administrator's block alone", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      await sync(server);
      await server.env.data.users.update(TENANT, userId("anna"), {
        blocked: true,
      });
      for (const suspended of [false, true, false]) {
        google.users = [person("1", "anna", { suspended })];
        await sync(server);
        expect(await user(server, "anna")).toMatchObject({ blocked: true });
      }
    });

    it("keeps an administrator's block that came after the sync's own", async () => {
      google.users = [person("1", "anna", { suspended: true })];
      const server = await setup();
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: true });

      const response = await server.managementApp.request(
        `/users/${encodeURIComponent(userId("anna"))}`,
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${await getAdminToken()}`,
            "tenant-id": TENANT,
            "content-type": "application/json",
          },
          body: JSON.stringify({ blocked: true }),
        },
        server.env,
      );
      expect(response.status).toBe(200);

      google.users = [person("1", "anna")];
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: true });
    });

    it("records a new user's block before the user exists", async () => {
      const server = await setup();
      const externalIds = server.env.data.scimExternalIds;
      if (!externalIds) throw new Error("no scimExternalIds");
      const create = externalIds.create.bind(externalIds);
      const claims: { existed: boolean; status?: string }[] = [];
      vi.spyOn(externalIds, "create").mockImplementation(
        async (tenant_id, insert) => {
          const existing = await server.env.data.users.get(
            tenant_id,
            insert.user_id,
          );
          claims.push({ existed: !!existing, status: insert.status });
          return create(tenant_id, insert);
        },
      );
      google.users = [person("1", "anna", { suspended: true })];
      await sync(server);
      expect(claims).toEqual([{ existed: false, status: "suspended" }]);
      expect(await user(server, "anna")).toMatchObject({ blocked: true });

      google.users = [person("1", "anna")];
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: false });
    });

    it("brings a claim left by a failed creation up to date", async () => {
      const server = await setup();
      // A creation failed while Anna was active, and kept its claim.
      await server.env.data.scimExternalIds?.create(TENANT, {
        connection_id: CONNECTION,
        external_id: "1",
        user_id: userId("anna"),
        status: "active",
      });
      google.users = [person("1", "anna", { suspended: true })];
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: true });
      // The block is the sync's own, so it is lifted again.
      google.users = [person("1", "anna")];
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: false });
    });

    it("keeps the shared claim when a sign-in creates the user first", async () => {
      const server = await setup();
      const externalIds = server.env.data.scimExternalIds;
      if (!externalIds) throw new Error("no scimExternalIds");
      const create = externalIds.create.bind(externalIds);
      let signedIn = false;
      // A sign-in of the same person makes the same claim and creates the
      // user right after the sync's claim, so the sync's create fails on the
      // id.
      vi.spyOn(externalIds, "create").mockImplementation(
        async (tenant_id, insert) => {
          const claim = await create(tenant_id, insert);
          if (!signedIn) {
            signedIn = true;
            await server.env.data.users.create(tenant_id, {
              user_id: insert.user_id,
              email: "anna@acme.example",
              email_verified: true,
              provider: "google-apps",
              connection: "acme",
              is_social: false,
            });
          }
          return claim;
        },
      );
      // Not even for a moment: a sign-in meanwhile would find no mapping.
      const remove = vi.spyOn(externalIds, "remove");
      google.users = [person("1", "anna", { suspended: true })];
      const result = await sync(server);
      expect(signedIn).toBe(true);
      expect(remove).not.toHaveBeenCalled();
      vi.restoreAllMocks();

      expect(result.last_synchronization_status).not.toBe("failed");
      expect(
        await server.env.data.scimExternalIds?.getByExternalId(
          TENANT,
          CONNECTION,
          "1",
        ),
      ).toMatchObject({ user_id: userId("anna") });
      // The sync goes on with the user the sign-in created, and blocks it.
      expect(await user(server, "anna")).toMatchObject({ blocked: true });
    });

    it("blocks deleted and moved users, but not those that are only missing", async () => {
      const everybody = ["anna", "bo", "cia"].map((name, i) =>
        person(`${i + 1}`, name),
      );
      google.users = everybody;
      const server = await setup();
      await sync(server);

      google.users = [
        person("2", "bo", { primaryEmail: "bo@subsidiary.example" }),
      ];
      google.deletedUsers = [person("1", "anna")];
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: true });
      expect(await user(server, "bo")).toMatchObject({ blocked: true });
      // Google said nothing about Cia.
      expect(await user(server, "cia")).toMatchObject({ blocked: false });

      // An administrator can restore a deleted Google user for 20 days.
      google.users = everybody;
      google.deletedUsers = [];
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: false });
    });

    it.each([
      ["email as the user id", {}, userId("anna")],
      [
        "the Google id as the user id",
        { map_user_id_to_id: true },
        "google-apps|9",
      ],
      [
        "the same Google id as the user id",
        { map_user_id_to_id: true },
        "google-apps|1",
      ],
    ])(
      "never touches users of another connection, with %s",
      async (_name, options, user_id) => {
        const server = await setup({}, options);
        await server.env.data.connections.create(TENANT, {
          id: "con_other",
          name: "other",
          strategy: "google-apps",
          options: { domain: "acme.example" },
        });
        await server.env.data.users.create(TENANT, {
          user_id,
          email: "anna@acme.example",
          email_verified: true,
          name: "Theirs",
          provider: "google-apps",
          connection: "other",
          is_social: false,
        });
        const before = await server.env.data.users.get(TENANT, user_id);
        // The other connection knows the same person.
        await server.env.data.scimExternalIds?.create(TENANT, {
          connection_id: "con_other",
          external_id: "1",
          user_id,
        });

        // Present, then suspended, then deleted.
        google.users = [person("1", "anna"), person("2", "bo")];
        const result = await sync(server);
        expect(result.last_synchronization_status).toBe("failed");
        google.users = [person("1", "anna", { suspended: true })];
        await sync(server);
        google.users = [person("2", "bo")];
        google.deletedUsers = [person("1", "anna")];
        await sync(server);

        expect(await server.env.data.users.get(TENANT, user_id)).toEqual(
          before,
        );
        // At most the person's claim of their own, unused id is left. It is
        // shared with sign-ins, so a failed create doesn't remove it.
        const claim = await server.env.data.scimExternalIds?.getByExternalId(
          TENANT,
          CONNECTION,
          "1",
        );
        if (claim) {
          expect(claim.user_id).not.toBe(user_id);
          expect(
            await server.env.data.users.get(TENANT, claim.user_id),
          ).toBeNull();
        }
        const everybody = await server.env.data.users.list(TENANT, {
          page: 0,
          per_page: 10,
          include_totals: false,
          q: "provider:google-apps",
        });
        expect(everybody.users.map((it) => it.connection).sort()).toEqual([
          "acme",
          "other",
        ]);
      },
    );

    it("finishes blocking a deleted user when the block failed before", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      await sync(server);
      // What a failed block leaves: the deletion recorded, the user not
      // blocked.
      await server.env.data.scimExternalIds?.setStatus?.(
        TENANT,
        CONNECTION,
        userId("anna"),
        "deleted",
      );
      google.users = [];
      google.deletedUsers = [person("1", "anna")];
      await sync(server);
      expect(await user(server, "anna")).toMatchObject({ blocked: true });
    });

    it("creates a user again that was deleted with the account it was linked to", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      await sync(server);
      await server.env.data.users.update(TENANT, userId("anna"), {
        linked_to: "email|userId",
      });
      await server.env.data.transaction((trx) =>
        trx.users.remove(TENANT, "email|userId"),
      );
      expect(await user(server, "anna")).toBeNull();

      await sync(server);
      const anna = await user(server, "anna");
      expect(anna).toMatchObject({ email: "anna@acme.example" });
      expect(anna?.linked_to).toBeUndefined();
      expect(anna?.blocked).toBeFalsy();
      expect(
        await server.env.data.users.get(TENANT, "email|userId"),
      ).toBeNull();
    });

    it("reports a user who is a secondary account, and still blocks them", async () => {
      google.users = [person("1", "anna", { suspended: true })];
      const server = await setup();
      const { users } = server.env.data;
      const common = {
        email: "anna@acme.example",
        email_verified: true,
        is_social: false,
      };
      await users.create(TENANT, {
        ...common,
        user_id: "email|primary",
        provider: "email",
        connection: "email",
      });
      await users.create(TENANT, {
        ...common,
        user_id: userId("anna"),
        provider: "google-apps",
        connection: "acme",
        linked_to: "email|primary",
      });
      const result = await sync(server);
      expect(result.last_synchronization_error).toContain(
        "synced_user_is_not_primary (1)",
      );
      expect(await user(server, "anna")).toMatchObject({ blocked: true });
    });
  });

  describe("groups", () => {
    it("creates connection groups with their members, transitively", async () => {
      google.users = [person("1", "anna"), person("2", "bo")];
      google.groups = [
        {
          id: "g1",
          // Not ASCII: Google's names are kept.
          name: "Försäljning",
          members: [
            member("1"),
            { type: "GROUP", id: "g2" },
            { type: "EXTERNAL", id: "777" },
            member("888"),
          ],
        },
        { id: "g2", name: "Sales EMEA", members: [member("2")] },
      ];
      const server = await setup();
      const result = await sync(server);
      expect(result.last_synchronization_status).toBe("completed");
      expect(await groups(server)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "Försäljning",
            type: "connection",
            connection_id: CONNECTION,
            external_id: "g1",
          }),
        ]),
      );
      expect(await members(server, "Försäljning")).toEqual([
        userId("anna"),
        userId("bo"),
      ]);
      expect(await members(server, "Sales EMEA")).toEqual([userId("bo")]);
    });

    it("never adds a user of another connection to a group", async () => {
      google.users = [person("1", "anna"), person("2", "bo")];
      google.groups = [
        { id: "g1", name: "Staff", members: [member("1"), member("2")] },
        { id: "g2", name: "All staff", members: [{ type: "CUSTOMER" }] },
      ];
      const server = await setup();
      await sync(server);
      // Anna's user is gone but not her mapping, and her id goes to a user of
      // another connection.
      await removeUserButNotMapping(server, "anna");
      await server.env.data.users.create(TENANT, {
        user_id: userId("anna"),
        email: "anna@acme.example",
        email_verified: true,
        provider: "google-apps",
        connection: "other",
        is_social: false,
      });
      // Google says nothing about Anna, so the users leave her mapping alone.
      google.users = [person("2", "bo")];
      const result = await sync(server);
      expect(await members(server, "Staff")).toEqual([userId("bo")]);
      expect(await members(server, "All staff")).toEqual([userId("bo")]);
      expect(result.last_synchronization_error).toContain(
        "user_id_belongs_to_another_user",
      );
    });

    it("stops a paused sync's groups when groups are turned off", async () => {
      google.users = [person("1", "anna")];
      google.groups = [{ id: "g1", name: "Alpha", members: [member("1")] }];
      const server = await setup();
      // Paused after the users, then after the groups, before their members.
      expect((await run(server, { maxWrites: 1 })).pending).toBe(true);
      expect((await run(server, { maxWrites: 1 })).pending).toBe(true);
      expect(await groupNames(server)).toEqual(["Alpha"]);
      expect(await members(server, "Alpha")).toEqual([]);

      await store(server).update(TENANT, CONNECTION, {
        synchronize_groups: "off",
      });
      for (let runs = 0; runs < 10; runs++) {
        if (!(await run(server)).pending) break;
      }
      expect((await configuration(server)).last_synchronization_status).toBe(
        "completed",
      );
      expect(await members(server, "Alpha")).toEqual([]);
    });

    it("understands a group with everyone in the company", async () => {
      google.users = [person("1", "anna"), person("2", "bo")];
      google.groups = [
        { id: "g1", name: "All staff", members: [{ type: "CUSTOMER" }] },
      ];
      const server = await setup();
      await sync(server);
      expect(await members(server, "All staff")).toEqual([
        userId("anna"),
        userId("bo"),
      ]);
      google.deletedUsers = [person("2", "bo")];
      google.users = [person("1", "anna")];
      await sync(server);
      expect(await members(server, "All staff")).toEqual([userId("anna")]);
    });

    it("updates names and members, and keeps the roles of a renamed group", async () => {
      google.users = [person("1", "anna"), person("2", "bo")];
      google.groups = [
        { id: "g1", name: "Alpha", members: [member("1")] },
        { id: "g2", name: "Beta", members: [] },
      ];
      const server = await setup();
      await sync(server);
      const before = (await groups(server)).find((it) => it.name === "Alpha");

      // Alpha takes over the name that Beta leaves, and is written first.
      google.groups = [
        { id: "g1", name: "Beta", members: [member("2")] },
        { id: "g2", name: "Gamma", members: [] },
      ];
      const result = await sync(server);
      expect(result.last_synchronization_status).toBe("completed");
      expect(await groupNames(server)).toEqual(["Beta", "Gamma"]);
      expect((await groups(server)).find((it) => it.name === "Beta")?.id).toBe(
        before?.id,
      );
      expect(await members(server, "Beta")).toEqual([userId("bo")]);
    });

    it("skips duplicate names, ignoring case, and fails the sync", async () => {
      google.users = [person("1", "anna")];
      google.groups = [
        { id: "g1", name: "Staff", email: "s1@acme.example", members: [] },
        { id: "g2", name: "STAFF", email: "s2@acme.example", members: [] },
        { id: "g3", name: "Ops", members: [member("1")] },
        { id: "g4", name: "x".repeat(151), members: [] },
        { id: "g5", name: "y".repeat(150), members: [] },
      ];
      const server = await setup();
      const result = await sync(server);
      expect(result.last_synchronization_status).toBe("failed");
      expect(result.last_synchronization_error).toContain(
        '2 groups are named "Staff" and were not synchronized, because group names must be unique: s1@acme.example, s2@acme.example',
      );
      expect(result.last_synchronization_error).toContain(
        "its name must be 1–150 characters",
      );
      expect(await groupNames(server)).toEqual(["Ops", "y".repeat(150)]);
      expect(await members(server, "Ops")).toEqual([userId("anna")]);
    });

    it("removes deleted groups, but only when Google confirms it", async () => {
      google.groups = [
        { id: "g1", name: "Alpha", members: [] },
        { id: "g2", name: "Beta", members: [] },
      ];
      const server = await setup({ synchronize_groups: "selected" });
      await store(server).addGroups(TENANT, CONNECTION, [
        { id: "g1" },
        { id: "g2" },
      ]);
      await sync(server);
      expect(await groupNames(server)).toEqual(["Alpha", "Beta"]);

      google.groups = [{ id: "g2", name: "Beta", members: [] }];
      await sync(server);
      expect(await groupNames(server)).toEqual(["Beta"]);
      expect(
        (await store(server).listGroups(TENANT, CONNECTION)).groups.map(
          (it) => it.id,
        ),
      ).toEqual(["g2"]);

      // The list is empty by mistake; the group itself still answers.
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          return new URL(request.url).pathname.endsWith("/groups")
            ? Response.json({ kind: "admin#directory#groups" })
            : google.handle(request);
        },
      );
      await sync(server);
      expect(await groupNames(server)).toEqual(["Beta"]);
    });

    it("only syncs selected groups, and removes deselected ones", async () => {
      google.groups = [
        { id: "g1", name: "Alpha", members: [] },
        { id: "g2", name: "Beta", members: [] },
      ];
      const server = await setup({ synchronize_groups: "selected" });
      await store(server).addGroups(TENANT, CONNECTION, [{ id: "g1" }]);
      await sync(server);
      expect(await groupNames(server)).toEqual(["Alpha"]);
      await store(server).replaceGroups(TENANT, CONNECTION, [{ id: "g2" }]);
      await sync(server);
      expect(await groupNames(server)).toEqual(["Beta"]);
    });

    it("removes a deselected group also when Google's list misses it", async () => {
      google.groups = [
        { id: "g1", name: "Alpha", members: [] },
        { id: "g2", name: "Beta", members: [] },
      ];
      const server = await setup({ synchronize_groups: "selected" });
      await store(server).addGroups(TENANT, CONNECTION, [
        { id: "g1" },
        { id: "g2" },
      ]);
      await sync(server);
      await store(server).removeGroups(TENANT, CONNECTION, ["g1"]);
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          return new URL(request.url).pathname.endsWith("/groups")
            ? Response.json({ kind: "admin#directory#groups" })
            : google.handle(request);
        },
      );
      await sync(server);
      expect(await groupNames(server)).toEqual(["Beta"]);
    });

    it("keeps the members when a group's member list fails halfway", async () => {
      google.pageSize = 1;
      google.users = [person("1", "anna"), person("2", "bo")];
      google.groups = [
        { id: "g1", name: "Alpha", members: [member("1"), member("2")] },
      ];
      const server = await setup();
      await sync(server);
      const both = [userId("anna"), userId("bo")].sort();
      expect(await members(server, "Alpha")).toEqual(both);

      // The group is deleted after the first page of its members.
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const url = new URL(request.url);
          return url.pathname.endsWith("/members") &&
            url.searchParams.has("pageToken")
            ? Response.json(
                {
                  error: {
                    message: "Resource Not Found: groupKey",
                    errors: [{ reason: "notFound" }],
                  },
                },
                { status: 404 },
              )
            : google.handle(request);
        },
      );
      await sync(server);
      expect(await members(server, "Alpha")).toEqual(both);
    });

    it("refuses to run without the adapter methods it needs", async () => {
      google.users = [person("1", "anna")];
      google.groups = [{ id: "g1", name: "Alpha", members: [member("1")] }];
      const server = await setup();
      await sync(server);
      const externalIds = server.env.data.scimExternalIds;
      if (!externalIds) throw new Error("no scimExternalIds");
      externalIds.listByConnection = undefined;

      google.groups = [{ id: "g1", name: "Alpha", members: [] }];
      const result = await sync(server);
      expect(result).toMatchObject({
        last_synchronization_status: "failed",
        last_synchronization_error: expect.stringContaining(
          "scimExternalIds.listByConnection",
        ),
      });
      expect(await members(server, "Alpha")).toEqual([userId("anna")]);
    });

    it("leaves groups as they are when groups are turned off", async () => {
      google.groups = [{ id: "g1", name: "Alpha", members: [] }];
      const server = await setup();
      await sync(server);
      await store(server).update(TENANT, CONNECTION, {
        synchronize_groups: "off",
      });
      google.groups = [];
      google.requests = [];
      await sync(server);
      expect(await groupNames(server)).toEqual(["Alpha"]);
      expect(google.calls(/groups/)).toHaveLength(0);
    });

    it("adopts a group that was prepared under the same name", async () => {
      google.groups = [{ id: "g1", name: "Alpha", members: [] }];
      const server = await setup();
      const prepared = await server.env.data.groups?.create(TENANT, {
        name: "Alpha",
        type: "connection",
        connection_id: CONNECTION,
      });
      await sync(server);
      expect(await groups(server)).toMatchObject([
        { id: prepared?.id, external_id: "g1" },
      ]);
    });
  });

  describe("roles", () => {
    async function withRole(server: TestServer, groupName: string) {
      const { data } = server.env;
      const [api] = (await data.resourceServers.list(TENANT)).resource_servers;
      await data.resourceServers.update(TENANT, api?.id ?? "", {
        scopes: [{ value: "read:orders" }],
        options: {
          enforce_policies: true,
          token_dialect: "access_token_authz",
        },
      });
      const role = await data.roles.create(TENANT, { name: "orders" });
      await data.rolePermissions.assign(TENANT, role.id, [
        {
          role_id: role.id,
          resource_server_identifier: AUDIENCE,
          permission_name: "read:orders",
        },
      ]);
      const group = (await groups(server)).find((it) => it.name === groupName);
      await data.groupRoles?.assign(TENANT, group?.id ?? "", [role.id]);
    }

    const permissions = (server: TestServer, name: string) =>
      resolveUserPermissionNames(server.env.data, {
        tenantId: TENANT,
        userId: userId(name),
        audience: AUDIENCE,
      });

    it("gives synced members the group's roles, and takes them away again", async () => {
      google.users = [person("1", "anna"), person("2", "bo")];
      google.groups = [
        { id: "g1", name: "Orders", members: [{ type: "GROUP", id: "g2" }] },
        { id: "g2", name: "Stockholm", members: [member("1")] },
      ];
      const server = await setup();
      await sync(server);
      await withRole(server, "Orders");
      expect(await permissions(server, "anna")).toEqual(["read:orders"]);
      expect(await permissions(server, "bo")).toEqual([]);

      google.groups = [
        { id: "g1", name: "Orders", members: [{ type: "GROUP", id: "g2" }] },
        { id: "g2", name: "Stockholm", members: [member("2")] },
      ];
      await sync(server);
      expect(await permissions(server, "anna")).toEqual([]);
      expect(await permissions(server, "bo")).toEqual(["read:orders"]);
    });

    it("signs a synced user in as the same user, with the permissions in the token", async () => {
      google.users = [person("1", "anna")];
      google.groups = [{ id: "g1", name: "Orders", members: [member("1")] }];
      const server = await setup();
      await sync(server);
      await withRole(server, "Orders");
      const synced = await user(server, "anna");

      google.claims = {
        sub: "1",
        email: "anna@acme.example",
        email_verified: true,
        hd: "acme.example",
        name: "Something Else",
      };
      const redirect = async (path: string) => {
        const response = await server.oauthApp.request(path, {}, server.env);
        return new URL(
          response.headers.get("location") ?? "none:",
          "http://localhost:3000",
        );
      };
      const authorize = await redirect(
        `/authorize?${new URLSearchParams({
          client_id: "clientId",
          redirect_uri: "https://example.com/callback",
          scope: "openid",
          state: "state",
          audience: AUDIENCE,
          connection: "acme",
          response_type: AuthorizationResponseType.CODE,
        })}`,
      );
      const resume = await redirect(
        `/login/callback?code=x&state=${authorize.searchParams.get("state")}`,
      );
      const callback = await redirect(resume.pathname + resume.search);
      const response = await server.oauthApp.request(
        "/oauth/token",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            grant_type: "authorization_code",
            client_id: "clientId",
            client_secret: "clientSecret",
            redirect_uri: "https://example.com/callback",
            code: callback.searchParams.get("code"),
          }),
        },
        server.env,
      );
      expect(response.status, await response.clone().text()).toBe(200);
      const { access_token } = await response.json();
      expect(parseJWT(access_token)?.payload).toMatchObject({
        sub: userId("anna"),
        permissions: ["read:orders"],
      });

      const { users } = await server.env.data.users.list(TENANT, {
        page: 0,
        per_page: 10,
        include_totals: false,
        q: "provider:google-apps",
      });
      expect(users).toHaveLength(1);
      // never_on_login: the directory decides the profile.
      expect(users[0]).toMatchObject({
        name: synced?.name,
        profileData: synced?.profileData,
      });
    });
  });

  describe("running", () => {
    it("waits 30 minutes after the sync has finished", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      const { next_synchronization_at, last_synchronization_at } =
        await sync(server);
      expect(
        Date.parse(next_synchronization_at ?? "") -
          Date.parse(last_synchronization_at ?? ""),
      ).toBe(30 * 60 * 1000);
      google.requests = [];
      expect(await run(server)).toEqual({ connections: [], pending: false });
      expect(google.requests).toHaveLength(0);
    });

    it("keeps one broken connection from stopping the others", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      const get = server.env.data.connections.get;
      await server.env.data.connections.create(TENANT, {
        id: "con_broken",
        name: "broken",
        strategy: "google-apps",
        options: { domain: "broken.example" },
      });
      await store(server).create(TENANT, {
        connection_id: "con_broken",
        strategy: "google-apps",
        mapping: [...GOOGLE_DEFAULT_MAPPING],
        synchronize_automatically: true,
        synchronize_groups: "off",
        next_synchronization_at: "2019-01-01T00:00:00.000Z",
      });
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(server.env.data.connections, "get").mockImplementation(
        async (tenantId, id) => {
          if (id === "con_broken") throw new Error("database is down");
          return get(tenantId, id);
        },
      );
      const { connections } = await run(server);
      expect(connections).toEqual([
        { tenant_id: TENANT, connection_id: "con_broken", result: "finished" },
        { tenant_id: TENANT, connection_id: CONNECTION, result: "finished" },
      ]);
      // The claimed sync is finished as failed, not left to its lease.
      const broken = await store(server).get(TENANT, "con_broken");
      expect(broken?.last_synchronization_status).toBe("failed");
    });

    it("doesn't start by itself when automatic sync is off", async () => {
      const server = await setup({ synchronize_automatically: false });
      expect((await run(server)).connections).toEqual([]);
    });

    it("runs once when started several times at once", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      await Promise.all([run(server), run(server), run(server)]);
      expect(await logs(server, "directory_sync_started")).toHaveLength(1);
      expect(await logs(server, "directory_sync_completed")).toHaveLength(1);
      expect(
        google
          .calls(/\/users$/)
          .filter((it) => !it.searchParams.has("showDeleted")),
      ).toHaveLength(1);
    });

    it("finishes a large directory over several runs", async () => {
      google.pageSize = 4;
      google.users = Array.from({ length: 11 }, (_, i) =>
        person(`${100 + i}`, `user${i}`),
      );
      google.groups = Array.from({ length: 3 }, (_, i) => ({
        id: `g${i}`,
        name: `Group ${i}`,
        members: google.users.map((it) => member(it.id)),
      }));
      const server = await setup();
      const first = await run(server, { maxWrites: 3 });
      expect(first).toMatchObject({
        pending: true,
        connections: [{ result: "paused" }],
      });
      const result = await sync(server, { maxWrites: 3 });
      expect(result.last_synchronization_status).toBe("completed");
      expect(await members(server, "Group 2")).toHaveLength(11);
      expect(await logs(server, "directory_sync_started")).toHaveLength(1);
      const [completed] = await logs(server, "directory_sync_completed");
      expect(completed?.details).toMatchObject({
        scheduled: true,
        sync_status: "completed",
        summary: {
          users_created: 11,
          groups_created: 3,
          memberships_added: 33,
        },
      });
    });

    it("stops between batches of members when the budget is used up", async () => {
      const everybody = Array.from({ length: 101 }, (_, i) =>
        person(`${i + 1}`, `p${i + 1}`),
      );
      google.users = everybody;
      google.groups = [{ id: "g1", name: "Staff", members: [] }];
      const server = await setup();
      await sync(server);

      google.groups = [
        {
          id: "g1",
          name: "Staff",
          members: everybody.map((it) => member(it.id)),
        },
      ];
      await store(server).update(TENANT, CONNECTION, {
        next_synchronization_at: "2020-01-01T00:00:00.000Z",
      });
      const staff = async () => {
        const group = (await groups(server)).find((it) => it.name === "Staff");
        return listAllMemberIds(server.env.data, TENANT, group?.id ?? "");
      };
      expect((await run(server, { maxWrites: 1 })).pending).toBe(true);
      expect(await staff()).toHaveLength(100);
      for (let runs = 0; runs < 10; runs++) {
        if (!(await run(server)).pending) break;
      }
      expect(await staff()).toHaveLength(101);
    });

    it("waits and tries again when Google limits the rate", async () => {
      google.users = [person("1", "anna")];
      google.failures = [
        { path: /^users$/, status: 403, reason: "userRateLimitExceeded" },
        {
          path: /^users$/,
          status: 429,
          headers: { "retry-after": "0.01" },
        },
        { path: /^groups$/, status: 503 },
      ];
      const server = await setup();
      const result = await sync(server);
      expect(result.last_synchronization_status).toBe("completed");
      expect(await user(server, "anna")).not.toBeNull();
    });

    it("leaves the rest for later when Google stays unavailable, and gives up in the end", async () => {
      google.failures = [
        {
          path: /^users$/,
          status: 503,
          message: "Backend Error",
          headers: { "retry-after": "3600" },
          times: 1000,
        },
      ];
      const server = await setup();
      expect((await run(server)).connections[0]?.result).toBe("paused");
      expect(
        (await configuration(server)).last_synchronization_status,
      ).toBeUndefined();
      const result = await sync(server);
      expect(result.last_synchronization_status).toBe("failed");
      expect(result.last_synchronization_error).toContain("503");
      expect(await logs(server, "directory_sync_started")).toHaveLength(1);
    });

    it("writes nothing after another run has taken over the lease", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      vi.useFakeTimers({ toFake: ["Date"] });
      let tookOver = false;
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          if (!tookOver && new URL(request.url).pathname.endsWith("/users")) {
            // The answer is so slow that the lease expires, and another run
            // takes over.
            tookOver = true;
            vi.setSystemTime(Date.now() + 4 * 60 * 1000);
            const claimed = await store(server).claim(TENANT, CONNECTION, {
              token: "other-run",
              now: new Date(Date.now()).toISOString(),
              expires_at: new Date(Date.now() + 60_000).toISOString(),
            });
            expect(claimed).toBeTruthy();
          }
          return google.handle(request);
        },
      );
      // A budget longer than the lease, so only the lease stops the run.
      await run(server, { budgetMs: 10 * 60 * 1000 });
      expect(tookOver).toBe(true);
      expect(await user(server, "anna")).toBeNull();
    });

    it("writes nothing when the lease is taken over while a resumed run starts", async () => {
      google.users = [person("1", "anna"), person("2", "bo")];
      const server = await setup();
      // The first run stops after one user.
      expect((await run(server, { maxWrites: 1 })).pending).toBe(true);
      expect(await user(server, "anna")).toBeTruthy();

      vi.useFakeTimers({ toFake: ["Date"] });
      const connections = server.env.data.connections;
      const get = connections.get.bind(connections);
      let tookOver = false;
      vi.spyOn(connections, "get").mockImplementation(async (...args) => {
        if (!tookOver) {
          // Reading the connection is so slow that the lease expires, and
          // another run takes over.
          tookOver = true;
          vi.setSystemTime(Date.now() + 4 * 60 * 1000);
          const claimed = await store(server).claim(TENANT, CONNECTION, {
            token: "other-run",
            now: new Date(Date.now()).toISOString(),
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          });
          expect(claimed).toBeTruthy();
        }
        return get(...args);
      });
      await run(server, { budgetMs: 10 * 60 * 1000 });
      expect(tookOver).toBe(true);
      expect(await user(server, "bo")).toBeNull();
    });

    it("writes nothing when the lease is taken over between two writes of a user", async () => {
      google.users = [person("1", "anna")];
      const server = await setup();
      await sync(server);

      vi.useFakeTimers({ toFake: ["Date"] });
      const externalIds = server.env.data.scimExternalIds;
      if (!externalIds?.setStatus) throw new Error("no setStatus");
      const setStatus = externalIds.setStatus.bind(externalIds);
      let tookOver = false;
      vi.spyOn(externalIds, "setStatus").mockImplementation(async (...args) => {
        const result = await setStatus(...args);
        if (!tookOver) {
          // The block is recorded; then the run is paused, and another
          // run takes over before the block itself is written.
          tookOver = true;
          vi.setSystemTime(Date.now() + 4 * 60 * 1000);
          const claimed = await store(server).claim(TENANT, CONNECTION, {
            token: "other-run",
            now: new Date(Date.now()).toISOString(),
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          });
          expect(claimed).toBeTruthy();
        }
        return result;
      });
      google.users = [person("1", "anna", { suspended: true })];
      await store(server).update(TENANT, CONNECTION, {
        next_synchronization_at: "2020-01-01T00:00:00.000Z",
      });
      await run(server, { budgetMs: 10 * 60 * 1000 });
      expect(tookOver).toBe(true);
      expect(await user(server, "anna")).toMatchObject({ blocked: false });
    });

    it("changes no members after another run has taken over the lease", async () => {
      google.users = [person("1", "anna"), person("2", "bo")];
      google.groups = [
        { id: "g1", name: "Alpha", members: [member("1"), member("2")] },
      ];
      const server = await setup();
      await sync(server);
      const both = [userId("anna"), userId("bo")].sort();
      expect(await members(server, "Alpha")).toEqual(both);

      google.groups = [{ id: "g1", name: "Alpha", members: [member("1")] }];
      let tookOver = false;
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const url = new URL(request.url);
          if (
            !tookOver &&
            url.pathname.endsWith("/members") &&
            url.searchParams.get("includeDerivedMembership") === "true"
          ) {
            // The run is paused, its lease expires, and another run takes
            // over. Within the run, too little time passes for a heartbeat,
            // so only the write itself can notice.
            tookOver = true;
            const later = Date.now() + 10 * 60 * 1000;
            const claimed = await store(server).claim(TENANT, CONNECTION, {
              token: "other-run",
              now: new Date(later).toISOString(),
              expires_at: new Date(later + 60_000).toISOString(),
            });
            expect(claimed).toBeTruthy();
          }
          return google.handle(request);
        },
      );
      await store(server).update(TENANT, CONNECTION, {
        next_synchronization_at: "2020-01-01T00:00:00.000Z",
      });
      await run(server);
      expect(tookOver).toBe(true);
      expect(await members(server, "Alpha")).toEqual(both);
    });

    it("finishes the groups also when reading them takes the whole budget", async () => {
      google.pageSize = 1;
      google.groups = ["Alpha", "Beta", "Gamma"].map((name, i) => ({
        id: `g${i}`,
        name,
        members: [],
      }));
      const server = await setup();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          // Every page of groups takes longer than a run may.
          if (new URL(request.url).pathname.endsWith("/groups")) {
            vi.setSystemTime(Date.now() + 60_000);
          }
          return google.handle(request);
        },
      );
      const result = await sync(server);
      expect(result.last_synchronization_status).toBe("completed");
      expect(await groupNames(server)).toEqual(["Alpha", "Beta", "Gamma"]);
    });

    it("gives up on a request that doesn't answer", async () => {
      vi.stubGlobal(
        "fetch",
        (_input: URL, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          }),
      );
      const source = createGoogleDirectory({
        options: {},
        getAccessToken: async () => "token",
        deadline: Date.now(),
      });
      const started = Date.now();
      await expect(source.listUsers({})).rejects.toMatchObject({
        code: "unavailable",
      });
      expect(Date.now() - started).toBeLessThan(5_000);
    });

    it("gives up on a token renewal that doesn't answer", async () => {
      vi.stubGlobal(
        "fetch",
        (input: RequestInfo | URL, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            const signal = new Request(input, init).signal;
            signal.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          }),
      );
      const getAccessToken = adminConsentTokenProvider(
        {
          client_id: "google-client",
          client_secret: "google-secret",
          admin_refresh_token: "refresh",
        },
        Date.now(),
      );
      const started = Date.now();
      await expect(getAccessToken(false)).rejects.toMatchObject({
        code: "unavailable",
      });
      expect(Date.now() - started).toBeLessThan(5_000);
    });

    it("starts the users again when a page token has expired", async () => {
      google.pageSize = 1;
      google.users = [person("1", "anna"), person("2", "bo")];
      const server = await setup();
      await run(server, { maxWrites: 1 });
      // Every token from before has expired, and keeps being refused. New
      // ones are told apart by a prefix.
      const tokens: (string | null)[] = [];
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const url = new URL(request.url);
          if (
            !url.pathname.endsWith("/users") ||
            url.searchParams.has("showDeleted")
          ) {
            return google.handle(request);
          }
          const token = url.searchParams.get("pageToken");
          tokens.push(token);
          if (token && !token.startsWith("new-")) {
            return Response.json(
              { error: { message: "Invalid Input: pageToken" } },
              { status: 400 },
            );
          }
          if (token) url.searchParams.set("pageToken", token.slice(4));
          const response = await google.handle(new Request(url, request));
          const body = await response.json();
          return Response.json(
            body.nextPageToken
              ? { ...body, nextPageToken: `new-${body.nextPageToken}` }
              : body,
            { status: response.status },
          );
        },
      );
      const result = await sync(server);
      expect(result.last_synchronization_status).toBe("completed");
      expect(await user(server, "bo")).not.toBeNull();
      // The expired token, then a new start without one.
      expect(tokens.slice(0, 2)).toEqual(["1", null]);
    });

    it.each([
      [
        "the consent was withdrawn",
        () => {
          google.consentRevoked = true;
        },
        "setup again",
      ],
      [
        "the account is no longer an administrator",
        () => {
          google.failures = [
            { path: /^users$/, status: 403, reason: "forbidden", times: 9 },
          ];
        },
        "administrator",
      ],
    ])("fails without touching users when %s", async (_name, arrange, text) => {
      google.users = [person("1", "anna")];
      const server = await setup();
      await sync(server);
      google.users = [];
      arrange();
      const result = await sync(server);
      expect(result.last_synchronization_status).toBe("failed");
      expect(result.last_synchronization_error).toContain(text);
      expect(await user(server, "anna")).toMatchObject({ blocked: false });
      // It is tried again after the usual wait.
      expect(Date.parse(result.next_synchronization_at ?? "")).toBeGreaterThan(
        Date.now(),
      );
    });

    it("renews an access token that Google rejects", async () => {
      google.users = [person("1", "anna")];
      const server = await setup(
        {},
        {
          admin_access_token: "revoked",
          admin_access_token_expiresin: "2099-01-01T00:00:00.000Z",
        },
      );
      const result = await sync(server);
      expect(result.last_synchronization_status).toBe("completed");
      expect(google.tokenRequests).toHaveLength(1);
      expect(google.tokenRequests[0]?.get("refresh_token")).toBe("refresh");
    });

    it("stops when the configuration is deleted meanwhile", async () => {
      google.users = [person("1", "anna"), person("2", "bo")];
      const server = await setup();
      await run(server, { maxWrites: 1 });
      await store(server).remove(TENANT, CONNECTION);
      expect(await run(server)).toEqual({ connections: [], pending: false });
    });

    it("runs a requested sync, marked as not scheduled", async () => {
      google.users = [person("1", "anna")];
      const server = await setup({ synchronize_automatically: false });
      const now = new Date().toISOString();
      await store(server).requestSync(TENANT, CONNECTION, {
        synchronization_id: "sync-1",
        state: newSyncState({ scheduled: false, created_at: now }),
        now,
        stale_before: now,
      });
      await run(server);
      const [completed] = await logs(server, "directory_sync_completed");
      expect(completed).toMatchObject({
        connection: "acme",
        details: { synchronization_id: "sync-1", scheduled: false },
      });
    });
  });
});
