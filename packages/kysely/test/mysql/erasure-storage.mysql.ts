import { setTimeout as sleep } from "node:timers/promises";
import { sql, type IsolationLevel } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  candidate,
  defineErasureStorageConformance,
} from "../../../adapter-interfaces/test-utils/erasure-storage-conformance";
import { up } from "../../migrate/migrations/2026-12-29T12:00:00_erasure_storage";
import { createErasureStorage, migrateToLatest } from "../../src";
import { retryLockConflicts } from "../../src/helpers/retry-lock-conflicts";
import { erasureTables } from "../helpers/erasure-tables";
import { linkSubjects } from "../helpers/link-subjects";
import { createMysqlDatabase } from "./database";

// What SQLite can't show: that the whole migration chain runs on MySQL, that the
// storage keeps its contract there, and that no key is left behind when a first
// key and an erasure compete.

const GUARD = { auth_generation: 1, traffic_generation: 1 };
const DECIDED_AT = "2026-01-01T00:00:00.000Z";
// Of 180 erasures, each against three first keys.
const MAX_CONFLICTS = 20;
const TABLES = [
  "erasure_steps",
  "tombstones",
  "user_keys",
  "user_subjects",
  "tenant_generations",
] as const;

const { db, version, lockConflicts, drop } = await createMysqlDatabase();
const storage = createErasureStorage(db);

beforeAll(() => migrateToLatest(db));
afterAll(drop);

async function clear() {
  for (const table of TABLES) await db.deleteFrom(table).execute();
}

/** An open tenant with one subject. */
async function openSubject() {
  await clear();
  await storage.tenantGenerations.install("t1", 1);
  return (await storage.subjects.register("t1", "auth2|u1")).subject_id;
}

defineErasureStorageConformance({
  describe,
  it,
  expect,
  name: "kysely on MySQL",
  setup: async () => {
    await clear();
    return { storage, tables: erasureTables(db) };
  },
});

describe("erasure storage migration on MySQL", () => {
  it("ran on MySQL 8.4", async () => {
    expect(await version()).toMatch(/^8\.4\./);
  });

  it("can be run again after it stopped halfway", async () => {
    await openSubject();
    await db.schema.dropTable("erasure_steps").execute();
    await up(db);
    expect(await db.selectFrom("erasure_steps").selectAll().execute()).toEqual(
      [],
    );
    expect(
      await db.selectFrom("user_subjects").selectAll().execute(),
    ).toHaveLength(1);
  });
});

interface Erasure {
  lockSubject: boolean;
  isolation?: IsolationLevel;
}

/**
 * Wait for every call, also after one failed. What is still running would
 * otherwise write into the next test.
 */
async function settleAll<T>(calls: Promise<T>[]): Promise<T[]> {
  await Promise.allSettled(calls);
  return Promise.all(calls);
}

/**
 * What the erasure batch will do for the keys. It isn't built yet. Erasures of
 * neighbouring subjects can deadlock on the gap they both insert a tombstone
 * into, so it repeats the whole transaction, as the storage does.
 */
async function erase(
  subject_id: string,
  n: number,
  { lockSubject, isolation = "repeatable read" }: Erasure,
) {
  const transaction = db.transaction().setIsolationLevel(isolation);
  await retryLockConflicts(() =>
    transaction.execute(async (trx) => {
      if (lockSubject) {
        await trx
          .selectFrom("user_subjects")
          .select("subject_id")
          .where("tenant_id", "=", "t1")
          .where("subject_id", "=", subject_id)
          .forUpdate()
          .execute();
      }
      await sleep(Math.random() * 3);
      await trx
        .insertInto("tombstones")
        .values({
          tenant_id: "t1",
          kind: "user",
          entity_id: subject_id,
          operation_id: `op_${n}`,
          journal_seq: n,
          decided_at: DECIDED_AT,
        })
        .execute();
      if (lockSubject) {
        await trx
          .updateTable("user_subjects")
          .set({ status: "erased", user_id: null })
          .where("tenant_id", "=", "t1")
          .where("subject_id", "=", subject_id)
          .execute();
      }
      await trx
        .deleteFrom("user_keys")
        .where("tenant_id", "=", "t1")
        .where("subject_id", "=", subject_id)
        .execute();
    }),
  );
}

describe("erasure storage under competition on MySQL", () => {
  it.each<[string, Erasure]>([
    ["an erasure", { lockSubject: true }],
    [
      "an erasure in READ COMMITTED",
      { lockSubject: true, isolation: "read committed" },
    ],
    // Not how it should be done, but the tombstone alone stops it too.
    ["a tombstone without the lock on the subject", { lockSubject: false }],
  ])("leaves no key behind when a first key meets %s", async (label, how) => {
    await clear();
    const conflictsBefore = lockConflicts();
    await storage.tenantGenerations.install("t1", 1);
    let stored = 0;
    let refused = 0;

    for (let round = 0; round < 30; round++) {
      const subjects = Array.from({ length: 6 }, (_, i) => round * 6 + i + 1);
      await settleAll(
        subjects.map(async (n) => {
          const subject = `sub_${n}`;
          await erasureTables(db).addSubject("t1", subject, `auth2|u${n}`);
          const insert = async (attempt: number) => {
            await sleep(Math.random() * 6);
            const key = await storage.keys.insertFirst(
              "t1",
              candidate(subject, `${n}_${attempt}`),
              GUARD,
            );
            if (key) stored++;
            else refused++;
          };
          const eraser = async () => {
            await sleep(Math.random() * 6);
            await erase(subject, n, how);
          };
          // An error that the retries don't absorb would fail the test here.
          await settleAll([insert(1), insert(2), insert(3), eraser()]);
        }),
      );
    }

    expect(await db.selectFrom("user_keys").selectAll().execute()).toEqual([]);
    // Both orders happened, or this has shown nothing.
    expect(stored).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);

    // The retries hide deadlocks, so report them. A few are normal, also in the
    // right locking order. A wrong order costs far more than this bound.
    const conflicts = lockConflicts() - conflictsBefore;
    console.info(`${conflicts} lock conflicts in 180 erasures: ${label}`);
    if (how.lockSubject) expect(conflicts).toBeLessThan(MAX_CONFLICTS);
  });

  it.each([
    [
      "an erasure",
      sql`update user_subjects set status = 'erased' where tenant_id = 't1'`,
    ],
    [
      "a new generation",
      sql`update tenant_generations set traffic_generation = 2 where tenant_id = 't1'`,
    ],
  ])("waits for %s that isn't committed, then refuses", async (_l, change) => {
    const subject = await openSubject();
    let settled = false;
    const pending = await db.transaction().execute(async (trx) => {
      await change.execute(trx);
      const insert = storage.keys
        .insertFirst("t1", candidate(subject, "a"), GUARD)
        .finally(() => {
          settled = true;
        });
      await sleep(200);
      expect(settled).toBe(false);
      // Wrapped, so that the transaction doesn't wait for it.
      return { insert };
    });
    expect(await pending.insert).toBeNull();
    expect(await db.selectFrom("user_keys").selectAll().execute()).toEqual([]);
  });

  // Rows that were just deleted keep their locks until MySQL purges them, which
  // makes competing inserts of the same row deadlock.
  it("has one result when many writes compete for rows just deleted", async () => {
    const many = <T>(call: (i: number) => Promise<T>) =>
      settleAll(Array.from({ length: 24 }, (_, i) => call(i)));
    const steps = Array.from({ length: 12 }, (_, i) => `step_${i}`);

    for (let round = 0; round < 15; round++) {
      await clear();
      await many((i) => storage.tenantGenerations.install("t1", i + 1));
      expect(await storage.tenantGenerations.get("t1")).toMatchObject({
        traffic_generation: 24,
      });

      const subjects = await many((i) =>
        storage.subjects.register("t1", `auth2|u${i % 6}`),
      );
      expect(new Set(subjects.map((s) => s.subject_id)).size).toBe(6);

      // Six subjects, three operations and two positions: most of them clash.
      const decisions = await many((i) =>
        storage.tombstones.record("t1", {
          kind: "user",
          entity_id: `sub_${i % 6}`,
          operation_id: `op_${i % 3}`,
          journal_seq: 1 + (i % 2),
          decided_at: DECIDED_AT,
        }),
      );
      expect(
        decisions.filter(({ outcome }) => outcome === "recorded"),
      ).toHaveLength(await erasureTables(db).tombstoneCount());

      await many(async (i) => {
        const step = `step_${i % 12}`;
        if (i % 3 === 0) {
          const order = i % 2 ? steps : [...steps].reverse();
          await storage.steps.schedule("t1", "op_1", order, DECIDED_AT);
        } else if (i % 3 === 1) {
          await storage.steps.complete("t1", "op_1", step, DECIDED_AT);
        } else {
          await storage.steps.recordFailure("t1", "op_1", step, {
            error_code: "late",
            next_attempt_at: DECIDED_AT,
          });
        }
      });
      const stored = await storage.steps.list("t1", "op_1");
      expect(stored).toHaveLength(12);
      expect(stored.filter((s) => s.done_at).map((s) => s.step)).toEqual([
        "step_1",
        "step_10",
        "step_4",
        "step_7",
      ]);
    }
  });

  it("keeps the first receipt and the time of the highest generation", async () => {
    await clear();
    const receipts = await settleAll(
      Array.from({ length: 24 }, (_, i) =>
        storage.steps.complete(
          "t1",
          "op_1",
          "purge",
          `2026-01-01T00:00:00.0${i + 10}Z`,
        ),
      ),
    );
    expect(new Set(receipts.map((receipt) => receipt.done_at)).size).toBe(1);

    const highest = await storage.tenantGenerations.install("t1", 5);
    await sleep(5);
    expect(await storage.tenantGenerations.install("t1", 4)).toEqual(highest);
    expect(await storage.tenantGenerations.install("t1", 5)).toEqual(highest);
    const raised = await storage.tenantGenerations.install("t1", 6);
    expect(raised.traffic_generation).toBe(6);
    expect(raised.updated_at > highest.updated_at).toBe(true);
  });

  it("links two subjects, or nothing once one of them was raised", async () => {
    await clear();
    await storage.tenantGenerations.install("t1", 1);
    const register = (user_id: string) =>
      storage.subjects.register("t1", user_id);
    let linked = 0;
    let refused = 0;

    for (let round = 0; round < 40; round++) {
      await settleAll(
        [0, 1, 2, 3, 4].map(async (i) => {
          const one = await register(`auth2|${round}_${i}_one`);
          const two = await register(`auth2|${round}_${i}_two`);
          const link = async () => {
            await sleep(Math.random() * 4);
            return linkSubjects(db, "t1", 1, [one, two]);
          };
          const target = i % 2 ? one : two;
          const raise = async () => {
            await sleep(Math.random() * 4);
            const { subject_id } = target;
            return storage.subjects.raiseGenerations("t1", subject_id, 2);
          };
          const calls = [link(), raise()] as const;
          await Promise.allSettled(calls);
          const [done, raised] = await Promise.all(calls);
          if (done) linked++;
          else refused++;
          // What was there after the raise is what is there now, so no link came
          // later. And it is on both subjects or on none.
          const links = done ? 1 : 0;
          expect(raised?.link_revision).toBe(links + 1);
          const other = target === one ? two : one;
          expect(
            (await storage.subjects.get("t1", target.subject_id))
              ?.link_revision,
          ).toBe(links + 1);
          expect(
            (await storage.subjects.get("t1", other.subject_id))?.link_revision,
          ).toBe(links);
        }),
      );
    }
    // Both orders happened, or this has shown nothing.
    expect(linked).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });

  it("creates first keys for many subjects at once", async () => {
    await openSubject();
    const subjects = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        storage.subjects.register("t1", `auth2|many${i}`),
      ),
    );
    const keys = await Promise.all(
      subjects.flatMap(({ subject_id }, i) =>
        ["audit", "profile"].flatMap((purpose) =>
          [1, 2].map((attempt) =>
            storage.keys.insertFirst(
              "t1",
              candidate(subject_id, `${i}_${purpose}_${attempt}`, purpose),
              GUARD,
            ),
          ),
        ),
      ),
    );
    expect(keys).not.toContain(null);
    expect(
      await db.selectFrom("user_keys").select("key_id").execute(),
    ).toHaveLength(200);
  });

  it("keeps the wrapped key out of a real driver error", async () => {
    const subject = await openSubject();
    const key = candidate(subject, "secretmarker");
    await sql`
      create trigger refuse_keys before insert on user_keys
      for each row signal sqlstate '45000' set message_text = 'refused'
    `.execute(db);
    try {
      const failure = await storage.keys
        .insertFirst("t1", key, GUARD)
        .catch((error: unknown) => error);
      if (!(failure instanceof Error)) throw new Error("expected an error");
      expect(failure.message).toBe(
        "Storing a user key failed: ER_SIGNAL_EXCEPTION",
      );
      expect(failure.cause).toBeUndefined();
      expect(
        JSON.stringify([failure.stack, Object.entries(failure)]),
      ).not.toContain("secretmarker");
    } finally {
      await sql`drop trigger refuse_keys`.execute(db);
    }
  });
});
