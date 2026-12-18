import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DataAdapters,
  DirectoryProvisioningUpdate,
} from "@authhero/adapter-interfaces";
import { runDirectorySync } from "../../src";
import { getAdapterMethodNames } from "../../src/helpers/adapter-methods";
import { GOOGLE_DEFAULT_MAPPING } from "../../src/helpers/directory-sync/mapping";
import { GoogleUser, MockGoogle } from "./mock-google";
import { TestServer, getTestServer } from "./test-server";

/**
 * A sync that is done in several runs: that every run gets further whatever
 * fails, and that nothing it has not got to is taken for missing.
 */

const TENANT = "tenantId";
const CONNECTION = "con_google";
const DUE = "2020-01-01T00:00:00.000Z";

const person = (
  id: string,
  name = id,
  extra: Partial<GoogleUser> = {},
): GoogleUser => ({
  id,
  primaryEmail: `${name}@acme.example`,
  name: { fullName: `${name} Test`, givenName: name, familyName: "Test" },
  suspended: false,
  ...extra,
});
const people = (prefix: string, count: number, extra?: Partial<GoogleUser>) =>
  Array.from({ length: count }, (_, i) =>
    person(`${prefix}${String(i).padStart(3, "0")}`, undefined, extra),
  );
const member = (id: string) => ({ type: "USER" as const, id });
const userId = (id: string) => `google-apps|${id}`;

/**
 * The adapter as it is over a network: every call takes `latency` ms of the
 * (fake) clock. After `killAfter` calls nothing is answered any more, which
 * is what a killed process looks like to the database.
 */
function slowAdapter(
  data: DataAdapters,
  options: { latency?: number; killAfter?: number; onKill?: () => void },
): DataAdapters {
  let calls = 0;
  const call = async <T>(work: () => T | Promise<T>): Promise<T> => {
    calls++;
    if (options.killAfter !== undefined && calls > options.killAfter) {
      options.onKill?.();
      return new Promise<never>(() => {});
    }
    vi.setSystemTime(Date.now() + (options.latency ?? 0));
    return work();
  };
  const wrapped: Record<string, unknown> = {};
  for (const [name, entity] of Object.entries(data)) {
    if (typeof entity === "function") {
      wrapped[name] = (...args: unknown[]) =>
        call(() => Reflect.apply(entity, data, args));
    } else if (entity && typeof entity === "object") {
      const methods: Record<string, unknown> = {};
      for (const method of getAdapterMethodNames(entity)) {
        const implementation: unknown = Reflect.get(entity, method);
        methods[method] =
          typeof implementation === "function"
            ? (...args: unknown[]) =>
                call(() => Reflect.apply(implementation, entity, args))
            : implementation;
      }
      wrapped[name] = methods;
    }
  }
  return { ...data, ...wrapped };
}

describe.each(["kysely", "drizzle"] as const)(
  "progress of a directory sync (%s)",
  (adapter) => {
    let google: MockGoogle;
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.spyOn(console, "error").mockImplementation(() => {});
      google = new MockGoogle().install();
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    async function setup(provisioning: DirectoryProvisioningUpdate = {}) {
      const server = await getTestServer({ adapter });
      await server.env.data.connections.create(TENANT, {
        id: CONNECTION,
        name: "acme",
        strategy: "google-apps",
        options: {
          client_id: "google-client",
          client_secret: "google-secret",
          domain: "acme.example",
          map_user_id_to_id: true,
          api_enable_users: true,
          api_enable_groups: true,
          admin_refresh_token: "refresh",
          set_user_root_attributes: "never_on_login",
        },
      });
      await store(server).create(TENANT, {
        connection_id: CONNECTION,
        strategy: "google-apps",
        mapping: [...GOOGLE_DEFAULT_MAPPING],
        synchronize_automatically: true,
        synchronize_groups: "off",
        next_synchronization_at: DUE,
        ...provisioning,
      });
      return server;
    }

    function store(server: TestServer) {
      const found = server.env.data.directoryProvisionings;
      if (!found) throw new Error("no directoryProvisionings");
      return found;
    }
    function externalIds(server: TestServer) {
      const found = server.env.data.scimExternalIds;
      if (!found) throw new Error("no scimExternalIds");
      return found;
    }

    const pass = (
      server: TestServer,
      options: {
        latency?: number;
        maxWrites?: number;
        killAfter?: number;
        onKill?: () => void;
      } = {},
    ) =>
      runDirectorySync({
        config: { dataAdapter: slowAdapter(server.env.data, options) },
        env: server.env,
        ...(options.maxWrites ? { maxWrites: options.maxWrites } : {}),
      });

    /** A pass whose process is gone after `killAfter` database calls. */
    const killedPass = (
      server: TestServer,
      options: { killAfter: number; maxWrites?: number },
    ) =>
      new Promise<"killed" | "returned">((resolve, reject) => {
        pass(server, { ...options, onKill: () => resolve("killed") }).then(
          () => resolve("returned"),
          reject,
        );
      });

    const due = (server: TestServer) =>
      store(server).update(TENANT, CONNECTION, {
        next_synchronization_at: DUE,
      });
    const configuration = async (server: TestServer) => {
      const found = await store(server).get(TENANT, CONNECTION);
      if (!found) throw new Error("no configuration");
      return found;
    };

    /** Passes until the sync is finished; returns how many it took. */
    async function finish(
      server: TestServer,
      options: Parameters<typeof pass>[1] = {},
      afterPass: () => Promise<void> | void = () => {},
      max = 40,
    ) {
      for (let passes = 1; passes <= max; passes++) {
        const { pending } = await pass(server, options);
        await afterPass();
        if (!pending) return passes;
      }
      throw new Error(`the sync is not finished after ${max} passes`);
    }

    const user = (server: TestServer, id: string) =>
      server.env.data.users.get(TENANT, userId(id));
    async function existing(server: TestServer, users: GoogleUser[]) {
      const found = await Promise.all(users.map((it) => user(server, it.id)));
      return users.filter((_, i) => found[i]).map((it) => it.id);
    }
    async function blocked(server: TestServer, users: GoogleUser[]) {
      const found = await Promise.all(users.map((it) => user(server, it.id)));
      return users.filter((_, i) => found[i]?.blocked).map((it) => it.id);
    }
    const ids = (users: GoogleUser[]) => users.map((it) => it.id);

    /** Other users of the connection have these people's addresses. */
    async function takeEmails(server: TestServer, users: GoogleUser[]) {
      for (const { id, primaryEmail } of users) {
        await server.env.data.users.create(TENANT, {
          user_id: userId(`holder-${id}`),
          email: primaryEmail,
          email_verified: true,
          provider: "google-apps",
          connection: "acme",
          is_social: false,
        });
      }
    }

    async function failedLogs(server: TestServer) {
      const { logs } = await server.env.data.logs.list(TENANT, {
        page: 0,
        per_page: 100,
        include_totals: false,
      });
      return logs.filter((it) => it.type === "directory_sync_failed");
    }

    it("reaches everybody behind 110 users that fail", async () => {
      const server = await setup();
      const known = people("known", 10);
      google.users = known;
      await finish(server);

      const failing = people("bad", 110);
      await takeEmails(server, failing);
      const fresh = people("new", 20);
      google.users = [
        ...failing,
        ...fresh,
        ...known.map((it) => ({ ...it, suspended: true })),
      ];
      await due(server);
      // 25 seconds are used up by about 60 failing users.
      const passes = await finish(server, { latency: 40 });
      expect(passes).toBeLessThanOrEqual(12);

      expect(await existing(server, fresh)).toEqual(ids(fresh));
      expect(await blocked(server, known)).toEqual(ids(known));
      expect(await blocked(server, fresh)).toEqual([]);

      // Reported once each, also beyond the 100 that are listed.
      const result = await configuration(server);
      expect(result.last_synchronization_status).toBe("failed");
      expect(result.last_synchronization_error).toBe(
        "110 users could not be synchronized: email_or_username_is_taken (110)",
      );

      // The next sync tries them again.
      await server.env.data.users.remove(TENANT, userId("holder-bad005"));
      await due(server);
      await finish(server, { latency: 40 });
      expect(await user(server, "bad005")).not.toBeNull();
      expect(
        (await configuration(server)).last_synchronization_error,
      ).toContain("109 users");
    });

    it("counts a user that fails as a write, so a run stays within the query limit", async () => {
      const server = await setup();
      google.users = people("bad", 60);
      await takeEmails(server, google.users);
      const create = vi.spyOn(externalIds(server), "create");
      expect((await pass(server)).pending).toBe(true);
      expect(create.mock.calls.length).toBeLessThanOrEqual(40);
      await finish(server);
      expect(
        (await configuration(server)).last_synchronization_error,
      ).toContain("60 users");
    });

    it("makes progress also when reading the page takes the whole budget", async () => {
      const server = await setup();
      google.users = people("new", 5);
      const handle = google.handle.bind(google);
      vi.spyOn(google, "handle").mockImplementation(async (request) => {
        vi.setSystemTime(Date.now() + 60_000);
        return handle(request);
      });
      await finish(server, {}, undefined, 12);
      expect(await existing(server, google.users)).toEqual(ids(google.users));
    });

    it("gets past failing users at the start of the deleted ones", async () => {
      const server = await setup();
      const failing = people("bad", 80);
      const deleted = people("gone", 5);
      google.users = [...failing, ...deleted];
      await finish(server);
      google.users = [];
      google.deletedUsers = [...failing, ...deleted];
      const adapter = externalIds(server);
      const setStatus = adapter.setStatus?.bind(adapter);
      vi.spyOn(adapter, "setStatus").mockImplementation(
        async (tenant_id, connection_id, user_id, status) => {
          if (user_id.startsWith(userId("bad"))) throw new Error("no");
          return setStatus?.(tenant_id, connection_id, user_id, status);
        },
      );
      await due(server);
      await finish(server, { latency: 400 });
      expect(await blocked(server, deleted)).toEqual(ids(deleted));
      expect(
        (await configuration(server)).last_synchronization_error,
      ).toContain("80 users");
    });

    it("never blocks or removes a user it skipped, failed or has not reached", async () => {
      const server = await setup();
      const before = [
        ...people("a-fails", 45),
        ...people("b-stays", 30),
        ...people("c-unlisted", 10),
        ...people("d-suspended", 3),
        ...people("e-deleted", 3),
        ...people("f-moved", 3),
      ];
      google.users = before;
      await finish(server);
      expect(await existing(server, before)).toEqual(ids(before));

      // Each of the first 45 now wants an address that is taken.
      const failing = people("a-fails", 45).map((it) =>
        person(it.id, `taken-${it.id}`),
      );
      await takeEmails(server, failing);
      google.pageSize = 60;
      google.users = [
        ...failing,
        ...people("b-stays", 30),
        ...people("d-suspended", 3, { suspended: true }),
        ...people("f-moved", 3).map((it) => ({
          ...it,
          primaryEmail: `${it.id}@elsewhere.example`,
        })),
      ];
      google.deletedUsers = people("e-deleted", 3);
      const mayBeBlocked = new Set(
        before.filter((it) => /^[def]-/.test(it.id)).map((it) => it.id),
      );
      const remove = vi.spyOn(server.env.data.users, "remove");

      const check = async () => {
        const wrong = (await blocked(server, before)).filter(
          (id) => !mayBeBlocked.has(id),
        );
        expect(wrong).toEqual([]);
        const all = await externalIds(server).listByExternalIds?.(
          TENANT,
          CONNECTION,
          ids(before),
        );
        expect(
          all
            ?.filter((it) => (it.status ?? "active") !== "active")
            .map((it) => it.external_id)
            .filter((id) => !mayBeBlocked.has(id)),
        ).toEqual([]);
      };
      await due(server);
      // Some runs are killed, the others run out of writes.
      for (let i = 0; i < 4; i++) {
        await killedPass(server, { killAfter: 40 + 30 * i, maxWrites: 10 });
        await check();
        vi.setSystemTime(Date.now() + 4 * 60 * 1000);
      }
      const passes = await finish(server, { maxWrites: 10 }, check);
      expect(passes).toBeGreaterThan(3);
      expect(await existing(server, before)).toEqual(ids(before));
      expect(await blocked(server, before)).toEqual([...mayBeBlocked]);
      expect(remove).not.toHaveBeenCalled();
    });

    it("goes on from the last save when every run is killed in the middle of a page", async () => {
      const server = await setup();
      const failing = people("bad", 90);
      await takeEmails(server, failing);
      const fresh = people("new", 10);
      google.users = [...failing, ...fresh];

      let kills = 0;
      for (; kills < 25; kills++) {
        const result = await killedPass(server, {
          killAfter: 450,
          maxWrites: 1000,
        });
        if (result === "returned") break;
        vi.setSystemTime(Date.now() + 4 * 60 * 1000);
      }
      expect(kills).toBeGreaterThan(0);
      expect(await existing(server, fresh)).toEqual(ids(fresh));
      const result = await configuration(server);
      expect(result.last_synchronization_error).toContain("90 users");
    });

    it("copes with a page that changes between two runs", async () => {
      const server = await setup();
      const failing = people("bad", 30);
      await takeEmails(server, failing);
      const rest = people("new", 20);
      google.users = [...failing, ...rest];
      expect((await pass(server, { maxWrites: 25 })).pending).toBe(true);

      // Some are gone, some are new, and the order is another one.
      const added = people("added", 5);
      google.users = [
        ...added,
        ...rest.slice(2).reverse(),
        ...failing.slice(5).reverse(),
      ];
      await finish(server, { maxWrites: 10 });
      const expected = [...added, ...rest.slice(2)];
      expect(await existing(server, expected)).toEqual(ids(expected));
      expect(await blocked(server, expected)).toEqual([]);
      expect(await existing(server, failing)).toEqual([]);
    });

    it("gives an address that moved between two people to the new one, across runs", async () => {
      const server = await setup();
      google.users = [person("1", "info"), person("2", "bo")];
      await finish(server);
      // The one who takes over the address comes first, and is stopped after
      // the first try.
      google.users = [person("2", "info"), person("1", "anna")];
      await due(server);
      await finish(server, { maxWrites: 1 });
      expect(await configuration(server)).toMatchObject({
        last_synchronization_status: "completed",
      });
      expect((await user(server, "1"))?.email).toBe("anna@acme.example");
      expect((await user(server, "2"))?.email).toBe("info@acme.example");
    });

    it("lifts its own block when the user is active again before the second try", async () => {
      const server = await setup();
      google.users = [person("1", "anna"), person("2", "bo")];
      await finish(server);
      google.users = [
        person("1", "bo", { suspended: true }),
        person("2", "bo"),
      ];
      await due(server);
      // One write for the block, the other for the address that is taken.
      expect((await pass(server, { maxWrites: 2 })).pending).toBe(true);
      expect(await blocked(server, google.users)).toEqual(["1"]);

      google.users = [person("1", "bo"), person("2", "bo")];
      await finish(server);
      expect(await blocked(server, google.users)).toEqual([]);
      expect(
        (await configuration(server)).last_synchronization_error,
      ).toContain("email_or_username_is_taken (1)");
    });

    it("doesn't try the failing users again when a page token has expired", async () => {
      const server = await setup();
      google.pageSize = 30;
      const failing = people("bad", 130);
      await takeEmails(server, failing);
      const rest = people("new", 20);
      google.users = [...failing, ...rest];
      const reads = vi.spyOn(externalIds(server), "getByExternalId");

      // Every second pass the token is refused once.
      let passes = 0;
      await finish(server, {}, () => {
        if (++passes % 2 === 0 && passes <= 10) {
          google.failures.push({
            path: /^users$/,
            status: 400,
            message: "Invalid Input: pageToken",
          });
        }
      });
      expect(await existing(server, rest)).toEqual(ids(rest));
      expect(
        (await configuration(server)).last_synchronization_error,
      ).toContain("130 users");
      // What the tries of one user read, whatever happens to the pages.
      const perUser = new Map<string, number>();
      for (const [, , id] of reads.mock.calls) {
        perUser.set(id, (perUser.get(id) ?? 0) + 1);
      }
      // 22 when the users on the first pages are tried again each time.
      expect(Math.max(...perUser.values())).toBeLessThanOrEqual(6);
    });

    it("continues a sync that 10.4.0 has paused", async () => {
      const server = await setup();
      google.pageSize = 2;
      google.users = people("u", 5);
      google.deletedUsers = [];
      const now = new Date().toISOString();
      // As 10.4.0 stores it.
      const state = {
        scheduled: true,
        created_at: now,
        started_at: now,
        phase: "users",
        cursor: "2",
        summary: {
          users_created: 2,
          users_updated: 0,
          users_blocked: 0,
          users_unblocked: 0,
          groups_created: 0,
          groups_updated: 0,
          groups_removed: 0,
          memberships_added: 0,
          memberships_removed: 0,
        },
        user_errors: [
          { identity_user_id: "x", operation: "upsert", reason: "refused" },
        ],
        user_errors_summary: { refused: 1 },
        group_errors: [],
        stalls: 0,
        restarts: 0,
      };
      await store(server).requestSync(TENANT, CONNECTION, {
        synchronization_id: "dsync_old",
        state,
        now,
        stale_before: now,
      });
      await finish(server);
      // The first page was done already.
      expect(await existing(server, google.users)).toEqual([
        "u002",
        "u003",
        "u004",
      ]);
      const [log] = await failedLogs(server);
      expect(log?.details).toMatchObject({
        synchronization_id: "dsync_old",
        summary: { users_created: 5 },
        error: { user_errors_summary: { refused: 1 } },
      });
    });

    describe("groups", () => {
      const groupsOf = async (server: TestServer) =>
        (
          await server.env.data.groups?.list(TENANT, {
            connection_id: CONNECTION,
            per_page: 100,
          })
        )?.groups ?? [];
      async function members(server: TestServer, name: string) {
        const group = (await groupsOf(server)).find((it) => it.name === name);
        if (!group) throw new Error(`no group ${name}`);
        const found = await server.env.data.userGroups?.listMembers(
          TENANT,
          group.id,
          { per_page: 100 },
        );
        return (found?.members ?? []).map((it) => it.user_id).sort();
      }

      it.each([
        ["never answers", { status: 503, headers: { "retry-after": "3600" } }],
        ["answers nonsense", { status: 418 }],
      ])(
        "syncs the other groups when the member list of one %s",
        async (_name, failure) => {
          const server = await setup({ synchronize_groups: "all" });
          google.users = people("u", 2);
          const [a, b] = ["u000", "u001"];
          google.groups = ["g1", "g2", "g3"].map((id) => ({
            id,
            name: `Group ${id}`,
            members: [member(a), member(b)],
          }));
          await finish(server);

          for (const group of google.groups) group.members = [member(b)];
          google.failures = [
            { path: /^groups\/g2\/members/, ...failure, times: 1000 },
          ];
          await due(server);
          await finish(server);
          expect(await members(server, "Group g1")).toEqual([userId(b)]);
          expect(await members(server, "Group g3")).toEqual([userId(b)]);
          // Nothing is known about this one, so nobody loses it.
          expect(await members(server, "Group g2")).toEqual([
            userId(a),
            userId(b),
          ]);
          const result = await configuration(server);
          expect(result.last_synchronization_status).toBe("failed");
          expect(result.last_synchronization_error).toContain("Group g2");
        },
      );

      it("syncs the other groups when one can't be written", async () => {
        const server = await setup({ synchronize_groups: "all" });
        google.users = people("u", 2);
        google.groups = ["g1", "g2", "g3"].map((id) => ({
          id,
          name: `Group ${id}`,
          members: [member("u000")],
        }));
        const { groups } = server.env.data;
        if (!groups) throw new Error("no groups");
        const create = groups.create.bind(groups);
        vi.spyOn(groups, "create").mockImplementation(
          async (tenant_id, group) => {
            if (group.name === "Group g1")
              throw new Error("params: a@b.example");
            return create(tenant_id, group);
          },
        );
        await finish(server);
        expect(await members(server, "Group g2")).toEqual([userId("u000")]);
        expect(await members(server, "Group g3")).toEqual([userId("u000")]);
        const result = await configuration(server);
        expect(result.last_synchronization_status).toBe("failed");
        expect(result.last_synchronization_error).toContain("Group g1");
        // The text of a database error can have the members' addresses.
        expect(
          JSON.stringify(vi.mocked(console.error).mock.calls),
        ).not.toContain("a@b.example");
      });

      it("gets past a batch of members that can't be added", async () => {
        const server = await setup({ synchronize_groups: "all" });
        // Claims without a user: what a user leaves who can't be created.
        const failing = people("bad", 230);
        for (const { id } of failing) {
          await externalIds(server).create(TENANT, {
            connection_id: CONNECTION,
            external_id: id,
            user_id: userId(id),
          });
        }
        google.users = people("new", 3);
        await finish(server);

        google.groups = [
          {
            id: "g1",
            name: "Staff",
            members: [...failing, ...google.users].map((it) => member(it.id)),
          },
        ];
        // Reading the members takes the whole budget.
        const handle = google.handle.bind(google);
        vi.spyOn(google, "handle").mockImplementation(async (request) => {
          if (request.url.includes("/members")) {
            vi.setSystemTime(Date.now() + 60_000);
          }
          return handle(request);
        });
        await due(server);
        await finish(server, {}, undefined, 10);
        expect(await members(server, "Staff")).toEqual(
          google.users.map((it) => userId(it.id)),
        );
      });
    });
  },
  // Some of these are dozens of runs.
  60_000,
);
