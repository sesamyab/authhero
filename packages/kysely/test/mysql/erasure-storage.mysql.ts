import { setTimeout as sleep } from "node:timers/promises";
import { sql, type IsolationLevel } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  candidate,
  defineErasureStorageConformance,
} from "../../../adapter-interfaces/test-utils/erasure-storage-conformance";
import { up } from "../../migrate/migrations/2026-12-29T12:00:00_erasure_storage";
import { createErasureStorage, migrateToLatest } from "../../src";
import { erasureTables } from "../helpers/erasure-tables";
import { createMysqlDatabase } from "./database";

// What SQLite can't show: that the whole migration chain runs on MySQL, that the
// storage keeps its contract there, and that no key is left behind when a first
// key and an erasure compete.

const GUARD = { auth_generation: 1, traffic_generation: 1 };
const DECIDED_AT = "2026-01-01T00:00:00.000Z";
const TABLES = [
  "erasure_steps",
  "tombstones",
  "user_keys",
  "user_subjects",
  "tenant_generations",
] as const;

const { db, version, drop } = await createMysqlDatabase();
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

/** What the erasure batch will do for the keys. It isn't built yet. */
async function erase(
  subject_id: string,
  n: number,
  { lockSubject, isolation = "repeatable read" }: Erasure,
) {
  await db
    .transaction()
    .setIsolationLevel(isolation)
    .execute(async (trx) => {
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
    });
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
  ])("leaves no key behind when a first key meets %s", async (_label, how) => {
    await clear();
    await storage.tenantGenerations.install("t1", 1);
    let stored = 0;
    let refused = 0;

    for (let round = 0; round < 30; round++) {
      const subjects = Array.from({ length: 6 }, (_, i) => round * 6 + i + 1);
      await Promise.all(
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
          // A deadlock would reject here and fail the test.
          await Promise.all([insert(1), insert(2), insert(3), eraser()]);
        }),
      );
    }

    expect(await db.selectFrom("user_keys").selectAll().execute()).toEqual([]);
    // Both orders happened, or this has shown nothing.
    expect(stored).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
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
