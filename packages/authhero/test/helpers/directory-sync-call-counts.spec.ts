import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runDirectorySync } from "../../src";
import { GOOGLE_DEFAULT_MAPPING } from "../../src/helpers/directory-sync/mapping";
import { withRunScopedReads } from "../../src/helpers/directory-sync/run-data";
import { countingAdapter } from "./counting-adapter";
import { GoogleUser, MockGoogle } from "./mock-google";
import { getTestServer } from "./test-server";

const TENANT = "tenantId";
const CONNECTION = "con_google";
const USERS = 20;

const person = (i: number, givenName = `user${i}`): GoogleUser => ({
  id: `${i}`,
  primaryEmail: `user${i}@acme.example`,
  name: { fullName: `${givenName} Test`, givenName, familyName: "Test" },
  suspended: false,
});

/**
 * A regression guard for the cost of a sync: the adapter calls it makes per
 * user. Every call is a round trip to a database that is reached over the
 * network in production (PlanetScale, D1), where a sync that made 18 of them
 * per created user managed about one user a second.
 */
describe.each(["kysely", "drizzle"] as const)(
  "directory sync adapter calls (%s)",
  (adapter) => {
    let google: MockGoogle;
    beforeEach(() => {
      google = new MockGoogle().install();
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    async function setup() {
      const server = await getTestServer({ adapter });
      const { data } = server.env;
      await data.connections.create(TENANT, {
        id: CONNECTION,
        name: "acme",
        strategy: "google-apps",
        options: {
          client_id: "google-client",
          client_secret: "google-secret",
          domain: "acme.example",
          api_enable_users: true,
          admin_refresh_token: "refresh",
          set_user_root_attributes: "never_on_login",
        },
      });
      const provisionings = data.directoryProvisionings;
      if (!provisionings) throw new Error("no directoryProvisionings");
      await provisionings.create(TENANT, {
        connection_id: CONNECTION,
        strategy: "google-apps",
        mapping: [...GOOGLE_DEFAULT_MAPPING],
        synchronize_automatically: true,
        synchronize_groups: "off",
        next_synchronization_at: "2020-01-01T00:00:00.000Z",
      });
      const counting = countingAdapter(data);
      const sync = async () => {
        await provisionings.update(TENANT, CONNECTION, {
          next_synchronization_at: "2020-01-01T00:00:00.000Z",
        });
        counting.reset();
        const result = await runDirectorySync({
          config: {
            dataAdapter: counting.wrapped,
            outbox: { enabled: true },
          },
          env: server.env,
          maxWrites: 1000,
        });
        expect(result.pending).toBe(false);
        return { ...counting.counts };
      };
      return { server, sync };
    }

    const total = (counts: Record<string, number>) =>
      Object.values(counts).reduce((sum, n) => sum + n, 0);

    /**
     * What a run costs whatever it does: the lease, the connection, the page's
     * lookups, the started/completed logs and their delivery.
     */
    const RUN_OVERHEAD = 25;

    it("creates a user with a claim and one transaction", async () => {
      google.users = Array.from({ length: USERS }, (_, i) => person(i));
      const { sync } = await setup();
      const counts = await sync();

      // Per user: the claim, the transaction that writes the user with its
      // outbox event, and (kysely) the registration finalizer of the event.
      expect(counts["scimExternalIds.create"]).toBe(USERS);
      expect(counts["transaction()"]).toBe(USERS);
      // Read for the whole page, not for each user.
      expect(counts["scimExternalIds.getByExternalId"]).toBeUndefined();
      expect(counts["scimExternalIds.getByUserId"]).toBeUndefined();
      expect(counts["users.get"]).toBeUndefined();
      expect(counts["scimExternalIds.listByUserIds"]).toBe(1);
      // The hooks' reads of the configuration, once per run.
      expect(counts["hooks.list"]).toBeLessThanOrEqual(2);
      expect(counts["connections.list"]).toBeLessThanOrEqual(2);
      expect(counts["directoryProvisionings.get"]).toBeLessThanOrEqual(1);
      expect(total(counts)).toBeLessThanOrEqual(3 * USERS + RUN_OVERHEAD);
    });

    it("updates a user with a read and one transaction", async () => {
      google.users = Array.from({ length: USERS }, (_, i) => person(i));
      const { server, sync } = await setup();
      await sync();
      google.users = Array.from({ length: USERS }, (_, i) =>
        person(i, `renamed${i}`),
      );
      const counts = await sync();

      expect(counts["users.get"]).toBe(USERS);
      expect(counts["transaction()"]).toBe(USERS);
      expect(counts["hooks.list"]).toBeLessThanOrEqual(3);
      expect(total(counts)).toBeLessThanOrEqual(2 * USERS + RUN_OVERHEAD);
      expect(
        (
          await server.env.data.users.get(
            TENANT,
            "google-apps|user7@acme.example",
          )
        )?.given_name,
      ).toBe("renamed7");
    });

    it("writes nothing for users that have not changed", async () => {
      google.users = Array.from({ length: USERS }, (_, i) => person(i));
      const { sync } = await setup();
      await sync();
      const counts = await sync();

      expect(counts["users.update"]).toBeUndefined();
      expect(counts["transaction()"]).toBeUndefined();
      expect(total(counts)).toBeLessThanOrEqual(RUN_OVERHEAD);
    });
  },
  // Two syncs of a directory, cold, on a busy machine.
  30_000,
);

describe("withRunScopedReads", () => {
  it("reads a provisioning once, and calls a class-based adapter on itself", async () => {
    const { env } = await getTestServer();
    const inner = env.data.directoryProvisionings;
    if (!inner) throw new Error("no directoryProvisionings");
    // Private fields only work with the instance itself as the receiver.
    class ClassAdapter {
      readonly #inner = inner;
      gets = 0;
      async get(tenant_id: string, connection_id: string) {
        this.gets++;
        return this.#inner.get(tenant_id, connection_id);
      }
      list(tenant_id: string) {
        return this.#inner.list(tenant_id);
      }
    }
    const adapter = new ClassAdapter();
    const { directoryProvisionings } = withRunScopedReads({
      ...env.data,
      // @ts-expect-error the methods the test calls are enough
      directoryProvisionings: adapter,
    });

    await directoryProvisionings?.get(TENANT, CONNECTION);
    await directoryProvisionings?.get(TENANT, CONNECTION);
    expect(adapter.gets).toBe(1);
    await expect(directoryProvisionings?.list(TENANT)).resolves.toMatchObject({
      directory_provisionings: [],
    });
  });
});
