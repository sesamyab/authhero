/**
 * Shared conformance suite for `ErasureStorage` (#1979). Each adapter package
 * that implements it runs this from its own test directory:
 *
 *   defineErasureStorageConformance({ describe, it, expect, name, setup });
 *
 * The test functions are injected so this file needs no test runner of its own.
 * It lives outside `src/` and is not part of the published bundle.
 */
import type { describe, expect, it } from "vitest";
import type {
  ErasureStorage,
  SubjectGuard,
  Tombstone,
  UserKey,
  UserKeyInsert,
  UserSubject,
} from "../src";

/** What the contract has no method for, written straight to the tables. */
export interface ErasureStorageTables {
  /** Every row of `user_keys`. */
  keys(): Promise<unknown[]>;
  tombstoneCount(): Promise<number>;
  addKey(tenant_id: string, key: UserKey): Promise<void>;
  addSubject(
    tenant_id: string,
    subject_id: string,
    user_id: string,
  ): Promise<void>;
  setSubject(
    tenant_id: string,
    subject_id: string,
    values: { status: UserSubject["status"]; user_id?: null },
  ): Promise<void>;
}

export interface ErasureStorageConformanceOptions {
  describe: typeof describe;
  it: typeof it;
  expect: typeof expect;
  /** Adapter name, used in the suite title. */
  name: string;
  /** Returns empty tables. */
  setup: () => Promise<{
    storage: ErasureStorage;
    tables: ErasureStorageTables;
  }>;
}

const GUARD = { auth_generation: 1, traffic_generation: 1 };
const DECIDED_AT = "2026-01-01T00:00:00.000Z";

// Not real keys, but as long as a wrapped 256-bit key.
const wrapped = (marker: string) => `v1.${marker.padEnd(80, "x")}`;

export function candidate(
  subject_id: string,
  marker: string,
  purpose = "audit",
): UserKeyInsert {
  return {
    key_id: `key_${marker}`,
    subject_id,
    purpose,
    wrapped_dek: wrapped(marker),
    kek_id: `kek_${marker}`,
  };
}

function tombstone(entity_id: string, n = 1): Tombstone {
  return {
    kind: "user",
    entity_id,
    operation_id: `op_${n}`,
    journal_seq: n,
    decided_at: DECIDED_AT,
  };
}

async function openSubject(
  storage: ErasureStorage,
  tenant_id = "t1",
  user_id = "auth2|u1",
) {
  await storage.tenantGenerations.install(tenant_id, 1);
  return (await storage.subjects.register(tenant_id, user_id)).subject_id;
}

export function defineErasureStorageConformance({
  describe,
  it,
  expect,
  name,
  setup,
}: ErasureStorageConformanceOptions) {
  describe(`erasure storage conformance: ${name}`, () => {
    describe("tenant generations", () => {
      it("is closed until a generation is installed", async () => {
        const { storage, tables } = await setup();
        expect(await storage.tenantGenerations.get("t1")).toBeNull();
        const { subject_id } = await storage.subjects.register(
          "t1",
          "auth2|u1",
        );
        expect(
          await storage.keys.insertFirst(
            "t1",
            candidate(subject_id, "a"),
            GUARD,
          ),
        ).toBeNull();
        expect(await tables.keys()).toEqual([]);
      });

      it("never goes down", async () => {
        const { storage } = await setup();
        await storage.tenantGenerations.install("t1", 3);
        expect(await storage.tenantGenerations.install("t1", 2)).toMatchObject({
          traffic_generation: 3,
        });
        expect(await storage.tenantGenerations.install("t1", 4)).toMatchObject({
          traffic_generation: 4,
        });
      });
    });

    describe("subjects", () => {
      it("gives a user one random subject, also when calls compete", async () => {
        const { storage } = await setup();
        const [a, b] = await Promise.all([
          storage.subjects.register("t1", "auth2|u1"),
          storage.subjects.register("t1", "auth2|u1"),
        ]);
        expect(b).toEqual(a);
        expect(a).toMatchObject({
          status: "active",
          auth_generation: 1,
          link_revision: 0,
        });
        expect(a.subject_id).toMatch(/^sub_[A-Za-z0-9_-]{21}$/);
        expect(await storage.subjects.get("t1", a.subject_id)).toEqual(a);
      });

      it("gives a user_id a new subject once the old one is erased", async () => {
        const { storage, tables } = await setup();
        const first = await storage.subjects.register("t1", "auth2|u1");
        await tables.setSubject("t1", first.subject_id, {
          status: "erased",
          user_id: null,
        });
        const second = await storage.subjects.register("t1", "auth2|u1");
        expect(second.subject_id).not.toBe(first.subject_id);
        const erased = await storage.subjects.get("t1", first.subject_id);
        expect(erased?.status).toBe("erased");
        expect(erased).not.toHaveProperty("user_id");
      });
    });

    describe("raising the generations of a subject", () => {
      it("raises both by one, for that subject only", async () => {
        const { storage } = await setup();
        const subject = await openSubject(storage);
        const other = await openSubject(storage, "t1", "auth2|u2");
        expect(
          await storage.subjects.raiseGenerations("t1", subject, 1),
        ).toMatchObject({
          subject_id: subject,
          status: "active",
          auth_generation: 2,
          link_revision: 1,
        });
        expect(await storage.subjects.get("t1", other)).toMatchObject({
          auth_generation: 1,
          link_revision: 0,
        });
        expect(
          await storage.subjects.raiseGenerations("t2", subject, 1),
        ).toBeNull();
        expect(await storage.subjects.get("t1", subject)).toMatchObject({
          auth_generation: 2,
          link_revision: 1,
        });
      });

      it("raises to the given generation, and never lowers it", async () => {
        const { storage } = await setup();
        const subject = await openSubject(storage);
        const raise = async (at_least: number) => {
          const raised = await storage.subjects.raiseGenerations(
            "t1",
            subject,
            at_least,
          );
          return [raised?.auth_generation, raised?.link_revision];
        };
        expect(await raise(7)).toEqual([7, 1]);
        expect(await raise(7)).toEqual([8, 2]);
        expect(await raise(3)).toEqual([9, 3]);
        expect(await raise(10)).toEqual([10, 4]);
        await expect(raise(0)).rejects.toThrow();
      });

      it("refuses a generation that leaves no room for later raises", async () => {
        const { storage } = await setup();
        const subject = await openSubject(storage);
        const raise = (at_least: number) =>
          storage.subjects.raiseGenerations("t1", subject, at_least);
        for (const at_least of [2 ** 52 + 1, Number.MAX_SAFE_INTEGER]) {
          await expect(raise(at_least)).rejects.toThrow();
        }
        expect(await storage.subjects.get("t1", subject)).toMatchObject({
          auth_generation: 1,
          link_revision: 0,
        });
        await raise(2 ** 52);
        expect(await raise(2 ** 52)).toMatchObject({
          auth_generation: 2 ** 52 + 1,
        });
      });

      it("loses none when calls compete", async () => {
        const { storage } = await setup();
        const subject = await openSubject(storage);
        await Promise.all(
          [1, 2, 3].map(() =>
            storage.subjects.raiseGenerations("t1", subject, 1),
          ),
        );
        expect(await storage.subjects.get("t1", subject)).toMatchObject({
          auth_generation: 4,
          link_revision: 3,
        });
      });

      it("makes a write that was approved earlier change nothing", async () => {
        const { storage, tables } = await setup();
        const subject = await openSubject(storage);
        // The write comes first: it counts, and repeating it does not.
        await storage.keys.insertFirst("t1", candidate(subject, "a"), GUARD);
        await storage.subjects.raiseGenerations("t1", subject, 1);
        for (const purpose of ["audit", "profile"]) {
          expect(
            await storage.keys.insertFirst(
              "t1",
              candidate(subject, "late", purpose),
              GUARD,
            ),
          ).toBeNull();
        }
        expect(await tables.keys()).toHaveLength(1);
        expect(
          await storage.keys.insertFirst(
            "t1",
            candidate(subject, "b", "profile"),
            { ...GUARD, auth_generation: 2 },
          ),
        ).not.toBeNull();
      });

      it("keeps such a write out after a restore to lower generations", async () => {
        // The subject was raised to 2, and the restored database says 1 again.
        const { storage, tables } = await setup();
        const subject = await openSubject(storage);
        await storage.tenantGenerations.install("t1", 2);
        expect(
          await storage.keys.insertFirst(
            "t1",
            candidate(subject, "late"),
            GUARD,
          ),
        ).toBeNull();
        expect(await tables.keys()).toEqual([]);
      });
    });

    describe("user keys", () => {
      it("keeps one key when two first inserts compete", async () => {
        const { storage, tables } = await setup();
        const subject = await openSubject(storage);
        const [a, b] = await Promise.all([
          storage.keys.insertFirst("t1", candidate(subject, "a"), GUARD),
          storage.keys.insertFirst("t1", candidate(subject, "b"), GUARD),
        ]);
        expect(a).not.toBeNull();
        expect(b).toEqual(a);
        expect(a?.key_version).toBe(1);
        expect(await tables.keys()).toHaveLength(1);
        expect(
          await storage.keys.get("t1", subject, "audit", a?.key_id ?? ""),
        ).toEqual(a);
      });

      it("tells a lost key from the next one with the same version", async () => {
        const { storage, tables } = await setup();
        const subject = await openSubject(storage);
        // As after a restore to a point before "lost" was stored.
        const lost = candidate(subject, "lost");
        const next = await storage.keys.insertFirst(
          "t1",
          candidate(subject, "next"),
          GUARD,
        );
        expect(next?.key_version).toBe(1);
        expect(
          await storage.keys.get("t1", subject, "audit", lost.key_id),
        ).toBeNull();

        // Copied back from the old database, under the next free version.
        await tables.addKey("t1", {
          ...lost,
          key_version: 2,
          created_at: DECIDED_AT,
        });
        expect(
          await storage.keys.get("t1", subject, "audit", lost.key_id),
        ).toMatchObject({ wrapped_dek: wrapped("lost") });
        expect(
          await storage.keys.get("t1", subject, "audit", "key_next"),
        ).toEqual(next);
      });

      it("does not give a key id to two subjects", async () => {
        const { storage, tables } = await setup();
        const first = await openSubject(storage);
        const second = await openSubject(storage, "t1", "auth2|u2");
        await storage.keys.insertFirst("t1", candidate(first, "a"), GUARD);
        await expect(
          storage.keys.insertFirst("t1", candidate(second, "a"), GUARD),
        ).rejects.toThrow("Storing a user key failed");
        expect(await tables.keys()).toHaveLength(1);
      });

      it("resolves with the highest version when one was added since", async () => {
        const { storage, tables } = await setup();
        const subject = await openSubject(storage);
        await storage.keys.insertFirst("t1", candidate(subject, "a"), GUARD);
        await tables.addKey("t1", {
          ...candidate(subject, "rotated"),
          key_version: 2,
          created_at: DECIDED_AT,
        });
        expect(
          await storage.keys.insertFirst("t1", candidate(subject, "c"), GUARD),
        ).toMatchObject({ key_version: 2, wrapped_dek: wrapped("rotated") });
        // The old key still opens what it sealed.
        expect(
          await storage.keys.get("t1", subject, "audit", "key_a"),
        ).toMatchObject({
          wrapped_dek: wrapped("a"),
        });
        expect(
          await storage.keys.get("t1", subject, "audit", "key_c"),
        ).toBeNull();
      });

      it("has a separate key per purpose", async () => {
        const { storage } = await setup();
        const subject = await openSubject(storage);
        await storage.keys.insertFirst("t1", candidate(subject, "a"), GUARD);
        const other = await storage.keys.insertFirst(
          "t1",
          candidate(subject, "b", "profile"),
          GUARD,
        );
        expect(other?.wrapped_dek).toBe(wrapped("b"));
      });

      it.each<[string, SubjectGuard, UserSubject["status"] | null]>([
        ["an older auth generation", { ...GUARD, auth_generation: 2 }, null],
        [
          "another traffic generation",
          { ...GUARD, traffic_generation: 2 },
          null,
        ],
        ["a quarantined subject", GUARD, "quarantined"],
        ["an erased subject", GUARD, "erased"],
      ])("stores and returns nothing for %s", async (_label, guard, status) => {
        const { storage, tables } = await setup();
        const subject = await openSubject(storage);
        await storage.keys.insertFirst("t1", candidate(subject, "a"), GUARD);
        if (status) await tables.setSubject("t1", subject, { status });
        for (const purpose of ["audit", "profile"]) {
          expect(
            await storage.keys.insertFirst(
              "t1",
              candidate(subject, "b", purpose),
              guard,
            ),
          ).toBeNull();
        }
        expect(await tables.keys()).toHaveLength(1);
      });

      it("stores nothing for an unknown subject", async () => {
        const { storage, tables } = await setup();
        await openSubject(storage);
        expect(
          await storage.keys.insertFirst(
            "t1",
            candidate("sub_unknown", "a"),
            GUARD,
          ),
        ).toBeNull();
        expect(await tables.keys()).toEqual([]);
      });

      it("neither creates nor returns a key once there is a tombstone", async () => {
        const { storage, tables } = await setup();
        const subject = await openSubject(storage);
        await storage.keys.insertFirst("t1", candidate(subject, "a"), GUARD);
        // As after a restore: the key is back and the decision is replayed.
        await storage.tombstones.record("t1", tombstone(subject));
        expect(
          await storage.keys.get("t1", subject, "audit", "key_a"),
        ).toBeNull();
        expect(
          await storage.keys.insertFirst("t1", candidate(subject, "b"), GUARD),
        ).toBeNull();
        expect(
          await storage.keys.insertFirst(
            "t1",
            candidate(subject, "c", "profile"),
            GUARD,
          ),
        ).toBeNull();
        expect(await tables.keys()).toHaveLength(1);
      });

      it("rejects a bare 256-bit key without repeating it", async () => {
        const { storage, tables } = await setup();
        const subject = await openSubject(storage);
        const raw = Buffer.alloc(32, 0xfb);
        for (const bare of [
          raw.toString("base64"),
          raw.toString("base64url"),
          raw.toString("hex"),
        ]) {
          const failure = await storage.keys
            .insertFirst(
              "t1",
              { ...candidate(subject, "a"), wrapped_dek: bare },
              GUARD,
            )
            .then(
              () => null,
              (error: unknown) => error,
            );
          expect(failure).toBeInstanceOf(Error);
          expect(String(failure)).toContain("Must be a wrapped key");
          expect(String(failure)).not.toContain(bare);
          expect(JSON.stringify(failure)).not.toContain(bare);
        }
        expect(await tables.keys()).toEqual([]);
      });

      it("rejects an empty wrapped key", async () => {
        const { storage, tables } = await setup();
        const subject = await openSubject(storage);
        await expect(
          storage.keys.insertFirst(
            "t1",
            { ...candidate(subject, "a"), wrapped_dek: "" },
            GUARD,
          ),
        ).rejects.toThrow();
        expect(await tables.keys()).toEqual([]);
      });
    });

    describe("tombstones", () => {
      it("records a decision once and accepts a replay", async () => {
        const { storage, tables } = await setup();
        const decision = tombstone("sub_a");
        expect(await storage.tombstones.record("t1", decision)).toEqual({
          outcome: "recorded",
          tombstone: decision,
        });
        expect(await storage.tombstones.record("t1", decision)).toEqual({
          outcome: "already_recorded",
          tombstone: decision,
        });
        expect(await tables.tombstoneCount()).toBe(1);
      });

      it("has one winner when two decisions for an entity compete", async () => {
        const { storage } = await setup();
        const results = await Promise.all([
          storage.tombstones.record("t1", tombstone("sub_a", 1)),
          storage.tombstones.record("t1", tombstone("sub_a", 2)),
        ]);
        expect(results.map((r) => r.outcome).sort()).toEqual([
          "conflict",
          "recorded",
        ]);
      });

      it.each([
        ["entity", { ...tombstone("sub_a"), operation_id: "op_2" }],
        ["entity and operation", { ...tombstone("sub_a"), journal_seq: 2 }],
        [
          "decision time",
          { ...tombstone("sub_a"), decided_at: "2026-01-02T00:00:00.000Z" },
        ],
        ["operation", { ...tombstone("sub_b", 2), operation_id: "op_1" }],
        ["journal position", { ...tombstone("sub_b", 2), journal_seq: 1 }],
      ])("changes nothing when the %s is taken", async (_label, other) => {
        const { storage, tables } = await setup();
        const decision = tombstone("sub_a");
        await storage.tombstones.record("t1", decision);
        expect(await storage.tombstones.record("t1", other)).toEqual({
          outcome: "conflict",
        });
        expect(await storage.tombstones.get("t1", "user", "sub_a")).toEqual(
          decision,
        );
        expect(await tables.tombstoneCount()).toBe(1);
      });

      it("offers no way to change or remove one", async () => {
        const { storage } = await setup();
        expect(Object.keys(storage.tombstones).sort()).toEqual([
          "get",
          "record",
        ]);
      });

      it("rejects a user_id, which can contain an email address", async () => {
        const { storage } = await setup();
        await expect(
          storage.tombstones.record("t1", tombstone("auth2|u1")),
        ).rejects.toThrow();
        await expect(
          storage.tombstones.record("t1", tombstone("someone")),
        ).rejects.toThrow(/opaque subject id/);
      });
    });

    describe("erasure steps", () => {
      const T0 = "2026-01-01T00:00:00.000Z";
      const T1 = "2026-01-01T00:01:00.000Z";
      const T2 = "2026-01-01T00:02:00.000Z";

      it("queues, retries and completes a step", async () => {
        const { storage } = await setup();
        await storage.steps.schedule("t1", "op_1", ["purge", "archive"], T0);
        await storage.steps.recordFailure("t1", "op_1", "purge", {
          error_code: "d1_timeout",
          next_attempt_at: T2,
        });
        const due = await storage.steps.listDue("t1", { now: T1, limit: 10 });
        expect(due.map((s) => s.step)).toEqual(["archive"]);
        const later = await storage.steps.listDue("t1", { now: T2, limit: 10 });
        expect(later.map((s) => s.step)).toEqual(["archive", "purge"]);
        expect(later[1]).toMatchObject({
          attempts: 1,
          last_error_code: "d1_timeout",
        });

        expect(await storage.steps.complete("t1", "op_1", "purge", T1)).toEqual(
          {
            operation_id: "op_1",
            step: "purge",
            attempts: 1,
            done_at: T1,
          },
        );
      });

      it("keeps a receipt through retries of any kind", async () => {
        const { storage } = await setup();
        const receipt = await storage.steps.complete("t1", "op_1", "purge", T0);
        expect(await storage.steps.complete("t1", "op_1", "purge", T2)).toEqual(
          receipt,
        );
        await storage.steps.schedule("t1", "op_1", ["purge"], T0);
        expect(
          await storage.steps.recordFailure("t1", "op_1", "purge", {
            error_code: "late",
            next_attempt_at: T2,
          }),
        ).toBe(false);
        expect(await storage.steps.list("t1", "op_1")).toEqual([receipt]);
        expect(
          await storage.steps.listDue("t1", { now: T2, limit: 10 }),
        ).toEqual([]);
      });

      it("schedules many steps at once", async () => {
        const { storage } = await setup();
        const steps = Array.from({ length: 45 }, (_, i) => `purge:${100 + i}`);
        await storage.steps.schedule("t1", "op_1", steps, T0);
        const stored = await storage.steps.list("t1", "op_1");
        expect(stored.map((s) => s.step)).toEqual(steps);
      });

      it("rejects timestamps that would not sort as text", async () => {
        const { storage } = await setup();
        await storage.steps.schedule("t1", "op_1", ["purge"], T0);
        for (const other of [
          "2026-01-01T00:00:00.1Z",
          "2026-01-01T00:00:00Z",
        ]) {
          await expect(
            storage.steps.schedule("t1", "op_1", ["archive"], other),
          ).rejects.toThrow();
          await expect(
            storage.steps.recordFailure("t1", "op_1", "purge", {
              error_code: "d1_timeout",
              next_attempt_at: other,
            }),
          ).rejects.toThrow();
          await expect(
            storage.steps.listDue("t1", { now: other, limit: 10 }),
          ).rejects.toThrow();
        }
      });

      it("rejects free text as an error code", async () => {
        const { storage } = await setup();
        await storage.steps.schedule("t1", "op_1", ["purge"], T0);
        await expect(
          storage.steps.recordFailure("t1", "op_1", "purge", {
            error_code: "Failed for user1@example.invalid",
            next_attempt_at: T1,
          }),
        ).rejects.toThrow();
      });
    });

    it("keeps tenants apart", async () => {
      const { storage, tables } = await setup();
      const subject = await openSubject(storage, "t1");
      await storage.tenantGenerations.install("t2", 5);
      const key = await storage.keys.insertFirst(
        "t1",
        candidate(subject, "a"),
        GUARD,
      );
      const t2Guard = { auth_generation: 1, traffic_generation: 5 };

      // Another tenant reaches nothing, whichever tenant's guard it presents.
      expect(await storage.subjects.get("t2", subject)).toBeNull();
      expect(await storage.subjects.getByUserId("t2", "auth2|u1")).toBeNull();
      expect(
        await storage.keys.get("t2", subject, "audit", "key_a"),
      ).toBeNull();
      for (const guard of [GUARD, t2Guard]) {
        expect(
          await storage.keys.insertFirst("t2", candidate(subject, "b"), guard),
        ).toBeNull();
      }

      // The same ids are independent in the other tenant.
      await tables.addSubject("t2", subject, "auth2|u1");
      const other = await storage.keys.insertFirst(
        "t2",
        candidate(subject, "b"),
        t2Guard,
      );
      expect(other?.wrapped_dek).toBe(wrapped("b"));
      expect(await storage.keys.get("t1", subject, "audit", "key_a")).toEqual(
        key,
      );

      const decision = tombstone(subject);
      expect(await storage.tombstones.record("t2", decision)).toMatchObject({
        outcome: "recorded",
      });
      expect(await storage.tombstones.get("t1", "user", subject)).toBeNull();
      expect(await storage.keys.get("t1", subject, "audit", "key_a")).toEqual(
        key,
      );
      expect(
        await storage.keys.get("t2", subject, "audit", "key_b"),
      ).toBeNull();
      expect(await storage.tombstones.record("t1", decision)).toMatchObject({
        outcome: "recorded",
      });

      await storage.steps.schedule("t1", "op_1", ["purge"], DECIDED_AT);
      await storage.steps.complete("t2", "op_1", "purge", DECIDED_AT);
      expect(
        await storage.steps.listDue("t1", { now: DECIDED_AT, limit: 10 }),
      ).toHaveLength(1);
    });

    describe("exact comparison and sizes", () => {
      it("keeps ids apart that differ by case, accent or trailing space", async () => {
        const { storage, tables } = await setup();
        await storage.tenantGenerations.install("t1", 1);
        const users = ["auth2|u", "auth2|U", "auth2|\u00fa", "auth2|u "];
        for (const user_id of users) {
          const subject = await storage.subjects.register("t1", user_id);
          expect(subject.user_id).toBe(user_id);
        }
        const spellings = ["sub_a", "sub_A"];
        for (const subject_id of spellings) {
          await tables.addSubject("t1", subject_id, `for ${subject_id}`);
          const stored = await storage.keys.insertFirst(
            "t1",
            candidate(subject_id, subject_id),
            GUARD,
          );
          expect(stored?.subject_id).toBe(subject_id);
          expect(stored?.wrapped_dek).toBe(wrapped(subject_id));
          // Not found under the other spelling of its id.
          const other = subject_id === "sub_a" ? "key_sub_A" : "key_sub_a";
          expect(
            await storage.keys.get("t1", subject_id, "audit", other),
          ).toBeNull();
        }
        expect(await tables.keys()).toHaveLength(2);

        // Erasing one leaves the other alone.
        await storage.tombstones.record("t1", tombstone("sub_a"));
        expect(
          await storage.keys.get("t1", "sub_a", "audit", "key_sub_a"),
        ).toBeNull();
        expect(
          await storage.keys.get("t1", "sub_A", "audit", "key_sub_A"),
        ).not.toBeNull();
        expect(await storage.tombstones.get("t1", "user", "sub_A")).toBeNull();
        expect(
          await storage.tombstones.record("t1", {
            ...tombstone("sub_A", 2),
            operation_id: "OP_1",
          }),
        ).toMatchObject({ outcome: "recorded" });

        for (const tenant_id of ["T1", "t1 "]) {
          expect(await storage.tenantGenerations.get(tenant_id)).toBeNull();
          expect(await storage.subjects.get(tenant_id, "sub_A")).toBeNull();
          expect(
            await storage.keys.get(tenant_id, "sub_A", "audit", "key_sub_A"),
          ).toBeNull();
          expect(
            await storage.keys.insertFirst(
              tenant_id,
              candidate("sub_A", "x"),
              GUARD,
            ),
          ).toBeNull();
          await storage.steps.complete(tenant_id, "op_1", "purge", DECIDED_AT);
        }
        expect(await storage.steps.list("t1", "op_1")).toEqual([]);
      });

      it("stores the longest values the types allow", async () => {
        const { storage, tables } = await setup();
        const tenant_id = "\u00e5".repeat(191);
        const user_id = "\u{1f511}".repeat(255);
        const subject_id = `sub_${"s".repeat(60)}`;
        const operation_id = "o".repeat(128);
        const step = "p".repeat(64);
        const big = Number.MAX_SAFE_INTEGER;

        const generation = await storage.tenantGenerations.install(
          tenant_id,
          big,
        );
        expect(generation.traffic_generation).toBe(big);
        await tables.addSubject(tenant_id, subject_id, user_id);
        expect(
          (await storage.subjects.getByUserId(tenant_id, user_id))?.subject_id,
        ).toBe(subject_id);
        const key = {
          key_id: `key_${"i".repeat(60)}`,
          subject_id,
          purpose: "q".repeat(64),
          wrapped_dek: "w".repeat(4096),
          kek_id: "k".repeat(128),
        };
        expect(
          await storage.keys.insertFirst(tenant_id, key, {
            auth_generation: 1,
            traffic_generation: big,
          }),
        ).toMatchObject(key);
        expect(
          await storage.keys.get(
            tenant_id,
            subject_id,
            key.purpose,
            key.key_id,
          ),
        ).toMatchObject(key);

        const decision = {
          ...tombstone(subject_id),
          operation_id,
          journal_seq: big,
        };
        await storage.tombstones.record(tenant_id, decision);
        expect(
          await storage.tombstones.get(tenant_id, "user", subject_id),
        ).toEqual(decision);
        await storage.steps.schedule(
          tenant_id,
          operation_id,
          [step],
          DECIDED_AT,
        );
        await storage.steps.recordFailure(tenant_id, operation_id, step, {
          error_code: "e".repeat(64),
          next_attempt_at: DECIDED_AT,
        });
        expect(await storage.steps.list(tenant_id, operation_id)).toMatchObject(
          [{ step, last_error_code: "e".repeat(64) }],
        );
      });

      it("has one result when many calls compete", async () => {
        const { storage, tables } = await setup();
        const many = <T>(call: (i: number) => Promise<T>) =>
          Promise.all(Array.from({ length: 12 }, (_, i) => call(i)));

        const generations = await many((i) =>
          storage.tenantGenerations.install("t1", i + 1),
        );
        expect(generations).toHaveLength(12);
        expect(await storage.tenantGenerations.get("t1")).toMatchObject({
          traffic_generation: 12,
        });
        const subjects = await many(() =>
          storage.subjects.register("t1", "auth2|u1"),
        );
        expect(new Set(subjects.map((s) => s.subject_id)).size).toBe(1);

        const subject = await storage.subjects.register("t1", "auth2|u1");
        const guard = { auth_generation: 1, traffic_generation: 12 };
        const keys = await many((i) =>
          storage.keys.insertFirst(
            "t1",
            candidate(subject.subject_id, `c${i}`),
            guard,
          ),
        );
        expect(keys[0]).not.toBeNull();
        for (const key of keys) expect(key).toEqual(keys[0]);
        expect(await tables.keys()).toHaveLength(1);

        const receipts = await many(() =>
          storage.steps.complete("t1", "op_1", "purge", DECIDED_AT),
        );
        expect(receipts).toHaveLength(12);
        expect(await storage.steps.list("t1", "op_1")).toEqual([receipts[0]]);
      });
    });
  });
}
