import { describe, expect, it, vi } from "vitest";
import {
  CompiledQuery,
  DatabaseConnection,
  DummyDriver,
  Kysely,
  MysqlAdapter,
  MysqlIntrospector,
  MysqlQueryCompiler,
} from "kysely";
import { createErasureStorage, type Database } from "../src";
import {
  down,
  up,
} from "../migrate/migrations/2026-12-29T12:00:00_erasure_storage";
import { getTestServer } from "./helpers/test-server";

// The contract suite runs on SQLite, which hides what is special about MySQL:
// collations, 32-bit integers, locks, and errors that contain the values. This
// checks the statements that MySQL gets. It does not run them.

/** Answers each statement with `answer`, as MySQL on PlanetScale would. */
function mysql(answer: (query: CompiledQuery) => unknown[] = () => []) {
  const statements: string[] = [];
  class Driver extends DummyDriver {
    async acquireConnection(): Promise<DatabaseConnection> {
      return {
        async executeQuery<R>(query: CompiledQuery) {
          statements.push(query.sql);
          const rows: R[] = [];
          for (const row of answer(query)) Array.prototype.push.call(rows, row);
          return { rows };
        },
        async *streamQuery() {
          throw new Error("not used");
        },
      };
    }
  }
  const db = new Kysely<Database>({
    dialect: {
      createAdapter: () => new MysqlAdapter(),
      createDriver: () => new Driver(),
      createIntrospector: (k) => new MysqlIntrospector(k),
      createQueryCompiler: () => new MysqlQueryCompiler(),
    },
  });
  return { db, statements };
}

const GUARD = { auth_generation: 1, traffic_generation: 1 };
const KEY = {
  key_id: "key_a",
  subject_id: "sub_a",
  purpose: "audit",
  wrapped_dek: `v1.${"secretmarker".padEnd(80, "x")}`,
  kek_id: "kek_1",
};

/** An active subject without a key, with bigints as strings. */
function emptySubject(query: CompiledQuery): unknown[] {
  if (query.sql.includes("from `user_keys`")) return [];
  if (query.sql.includes("from `user_subjects`")) {
    return [{ status: "active", auth_generation: "1" }];
  }
  if (query.sql.includes("from `tenant_generations`")) {
    return [{ traffic_generation: "1" }];
  }
  return [];
}

describe("erasure storage migration on MySQL", () => {
  it("only creates the five tables, with nothing that locks another", async () => {
    const { db, statements } = mysql();
    await up(db);
    expect(statements).toHaveLength(5);
    for (const statement of statements) {
      expect(statement).toMatch(/^create table if not exists /);
      expect(statement).not.toMatch(/references|foreign key/i);
      expect(statement).toMatch(/primary key \(`tenant_id`/);
    }
  });

  it("compares every id by bytes and has 64-bit counters", async () => {
    const { db, statements } = mysql();
    await up(db);
    const ddl = statements.join("\n");
    const columns = [...ddl.matchAll(/`(\w+)` (varchar\(\d+\)[^,]*)/g)];
    const ids = columns.filter(([, name]) =>
      /^(\w+_id|purpose|kind|step)$/.test(name ?? ""),
    );
    expect(ids).toHaveLength(16);
    for (const [, name, type] of ids) {
      expect(type, name).toContain(
        "CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin",
      );
    }
    for (const counter of [
      "traffic_generation",
      "auth_generation",
      "journal_seq",
    ]) {
      expect(ddl).toContain(`\`${counter}\` bigint`);
    }
  });

  it("can be undone and run again", async () => {
    const { db } = await getTestServer();
    const tables = async () =>
      (await db.introspection.getTables()).map((table) => table.name).sort();
    const before = await tables();
    await up(db);
    expect(await tables()).toEqual(before);
    await down(db);
    expect(await tables()).toHaveLength(before.length - 5);
    await up(db);
    expect(await tables()).toEqual(before);
  });
});

describe("erasure storage on MySQL", () => {
  it("locks the subject, then the generation and the tombstone, then inserts", async () => {
    const { db, statements } = mysql(emptySubject);
    const stored = await createErasureStorage(db).keys.insertFirst(
      "t1",
      KEY,
      GUARD,
    );
    expect(stored).toMatchObject({ ...KEY, key_version: 1 });
    // After the one read that nearly every call ends with.
    expect(
      statements
        .slice(1)
        .map((s) =>
          [
            /(from|into) `(\w+)`/.exec(s)?.[2],
            / (for update|for share)$/.exec(s)?.[1],
          ].join(" "),
        ),
    ).toEqual([
      "user_subjects for update",
      "tenant_generations for share",
      "tombstones for share",
      "user_keys ",
      "user_keys ",
    ]);
  });

  it("needs a single read when there is a key", async () => {
    const { db, statements } = mysql(() => [
      { ...KEY, key_version: "2", created_at: "2026-01-01T00:00:00.000Z" },
    ]);
    const stored = await createErasureStorage(db).keys.insertFirst(
      "t1",
      KEY,
      GUARD,
    );
    expect(stored?.key_version).toBe(2);
    expect(statements).toHaveLength(1);
  });

  it.each([
    [
      "PlanetScale",
      new Error(
        `target: db.-.primary: vttablet: rpc error: code = Unavailable desc = Lock wait timeout exceeded (errno 1205) (sqlstate HY000): Sql: "insert into user_keys", BindVars: {v1: "${KEY.wrapped_dek}"}`,
      ),
      "Storing a user key failed: (errno 1205)",
    ],
    [
      "mysql2",
      Object.assign(new Error("Lock wait timeout exceeded"), {
        code: "ER_LOCK_WAIT_TIMEOUT",
        sql: `insert into user_keys values ('${KEY.wrapped_dek}')`,
      }),
      "Storing a user key failed: ER_LOCK_WAIT_TIMEOUT",
    ],
    ["another driver", KEY.wrapped_dek, "Storing a user key failed"],
  ])("keeps the key out of an error from %s", async (_label, thrown, text) => {
    const { db } = mysql((query) => {
      if (query.sql.startsWith("insert")) throw thrown;
      return emptySubject(query);
    });
    const failure = await createErasureStorage(db)
      .keys.insertFirst("t1", KEY, GUARD)
      .catch((error: unknown) => error);
    if (!(failure instanceof Error)) throw new Error("expected an error");
    expect(failure.message).toBe(text);
    expect(failure.cause).toBeUndefined();
    expect(failure.stack).not.toContain("secretmarker");
    expect(JSON.stringify(Object.entries(failure))).toBe("[]");
  });

  const deadlock = () =>
    Object.assign(new Error("Deadlock found when trying to get lock"), {
      code: "ER_LOCK_DEADLOCK",
      errno: 1213,
    });
  const DECISION = {
    kind: "user" as const,
    entity_id: "sub_a",
    operation_id: "op_1",
    journal_seq: 1,
    decided_at: "2026-01-01T00:00:00.000Z",
  };

  it.each([
    ["mysql2", deadlock()],
    [
      "PlanetScale",
      new Error(
        "target: db.-.primary: vttablet: rpc error: code = Aborted desc = Deadlock found when trying to get lock; try restarting transaction (errno 1213) (sqlstate 40001)",
      ),
    ],
  ])("repeats the whole transaction after a deadlock on %s", async (_l, e) => {
    let inserts = 0;
    const { db, statements } = mysql((query) => {
      if (query.sql.startsWith("insert") && ++inserts === 1) throw e;
      return emptySubject(query);
    });
    const stored = await createErasureStorage(db).keys.insertFirst(
      "t1",
      KEY,
      GUARD,
    );
    expect(stored).toMatchObject(KEY);
    const [, ...writes] = statements;
    expect(writes).toHaveLength(10);
    expect(writes.slice(5)).toEqual(writes.slice(0, 5));
    expect(writes[0]).toMatch(/for update$/);
  });

  it("repeats a raise of the generations after a deadlock", async () => {
    let updates = 0;
    const { db, statements } = mysql((query) => {
      if (query.sql.startsWith("update") && ++updates === 1) throw deadlock();
      return query.sql.startsWith("select")
        ? [
            {
              subject_id: `sub_${"a".repeat(21)}`,
              user_id: "auth2|u1",
              status: "active",
              auth_generation: "2",
              link_revision: "1",
              created_at: DECISION.decided_at,
              updated_at: DECISION.decided_at,
            },
          ]
        : [];
    });
    const raised = await createErasureStorage(db).subjects.raiseGenerations(
      "t1",
      "sub_a",
      2,
    );
    expect(raised).toMatchObject({ auth_generation: 2, link_revision: 1 });
    expect(statements).toHaveLength(3);
    expect(statements[1]).toBe(statements[0]);
  });

  it("refuses the key when the subject was erased before the repeat", async () => {
    let inserts = 0;
    const { db } = mysql((query) => {
      if (query.sql.startsWith("insert")) {
        inserts++;
        throw deadlock();
      }
      if (inserts > 0 && query.sql.includes("from `user_subjects`")) {
        return [{ status: "erased", auth_generation: "1" }];
      }
      return emptySubject(query);
    });
    const stored = await createErasureStorage(db).keys.insertFirst(
      "t1",
      KEY,
      GUARD,
    );
    expect(stored).toBeNull();
    expect(inserts).toBe(1);
  });

  it("returns the key of whoever won the deadlock", async () => {
    const winner = { ...KEY, key_id: "key_b", key_version: "1" };
    let inserts = 0;
    const { db } = mysql((query) => {
      if (query.sql.startsWith("insert")) {
        inserts++;
        throw deadlock();
      }
      if (inserts > 0 && query.sql.includes("from `user_keys`")) {
        return [{ ...winner, created_at: "2026-01-01T00:00:00.000Z" }];
      }
      return emptySubject(query);
    });
    const stored = await createErasureStorage(db).keys.insertFirst(
      "t1",
      KEY,
      GUARD,
    );
    expect(stored?.key_id).toBe("key_b");
    expect(inserts).toBe(1);
  });

  it("doesn't take a decision that lost a deadlock for a recorded one", async () => {
    const errors = [
      deadlock(),
      Object.assign(new Error("Duplicate entry"), { errno: 1062 }),
    ];
    const { db } = mysql((query) => {
      const error = query.sql.startsWith("insert") ? errors.shift() : undefined;
      if (error) throw error;
      return [{ ...DECISION, operation_id: "op_2", journal_seq: "2" }];
    });
    expect(
      await createErasureStorage(db).tombstones.record("t1", DECISION),
    ).toEqual({ outcome: "conflict" });
    expect(errors).toEqual([]);
  });

  it("gives up after a bounded number of deadlocks", async () => {
    const { db, statements } = mysql(() => {
      throw deadlock();
    });
    await expect(
      createErasureStorage(db).tombstones.record("t1", DECISION),
    ).rejects.toMatchObject({ errno: 1213 });
    expect(statements).toHaveLength(8);
  });

  it("doesn't repeat after another error, which may have been stored", async () => {
    const { db, statements } = mysql(() => {
      throw Object.assign(new Error("Connection lost"), {
        code: "PROTOCOL_CONNECTION_LOST",
      });
    });
    await expect(
      createErasureStorage(db).tombstones.record("t1", DECISION),
    ).rejects.toThrow("Connection lost");
    expect(statements).toHaveLength(1);
  });

  it.each([
    [
      "mysql2",
      Object.assign(new Error("Lock wait timeout exceeded"), {
        code: "ER_LOCK_WAIT_TIMEOUT",
        errno: 1205,
      }),
    ],
    [
      "PlanetScale",
      new Error(
        "target: db.-.primary: vttablet: rpc error: code = Unavailable desc = Lock wait timeout exceeded; try restarting transaction (errno 1205) (sqlstate HY000)",
      ),
    ],
  ])("repeats after a short lock wait timeout on %s", async (_l, e) => {
    let inserts = 0;
    const { db, statements } = mysql((query) => {
      if (query.sql.startsWith("insert") && ++inserts === 1) throw e;
      return emptySubject(query);
    });
    const storage = createErasureStorage(db);
    expect(await storage.keys.insertFirst("t1", KEY, GUARD)).toMatchObject(KEY);
    // One read, and then the whole transaction twice.
    expect(statements).toHaveLength(11);

    inserts = 0;
    expect(await storage.tombstones.record("t1", DECISION)).toEqual({
      outcome: "recorded",
      tombstone: DECISION,
    });
    expect(inserts).toBe(2);
  });

  // The second one is within the limit, but not with the delay added.
  it.each([50_000, 4_995])("doesn't repeat after %i ms", async (waited) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const random = vi.spyOn(Math, "random").mockReturnValue(0.9);
    try {
      const { db, statements } = mysql(() => {
        vi.setSystemTime(Date.now() + waited);
        throw Object.assign(new Error("Lock wait timeout exceeded"), {
          errno: 1205,
        });
      });
      await expect(
        createErasureStorage(db).tombstones.record("t1", DECISION),
      ).rejects.toMatchObject({ errno: 1205 });
      expect(statements).toHaveLength(1);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it("has the tenant in every statement", async () => {
    const { db, statements } = mysql((query) =>
      query.sql.includes("erasure_steps")
        ? [{ operation_id: "op_1", step: "purge", attempts: "0" }]
        : emptySubject(query),
    );
    const storage = createErasureStorage(db);
    const now = "2026-01-01T00:00:00.000Z";
    await storage.keys.insertFirst("t1", KEY, GUARD);
    await storage.keys.get("t1", "sub_a", "audit", "key_a");
    await storage.tombstones.get("t1", "user", "sub_a");
    await storage.tombstones.record("t1", {
      kind: "user",
      entity_id: "sub_a",
      operation_id: "op_1",
      journal_seq: 1,
      decided_at: now,
    });
    await storage.steps.schedule("t1", "op_1", ["purge"], now);
    await storage.steps.list("t1", "op_1");
    await storage.steps.listDue("t1", { now, limit: 1 });
    await storage.steps.recordFailure("t1", "op_1", "purge", {
      error_code: "late",
      next_attempt_at: now,
    });
    await storage.steps.complete("t1", "op_1", "purge", now);
    expect(statements.length).toBeGreaterThan(12);
    for (const statement of statements) {
      expect(statement).toMatch(
        /^insert into `\w+` \(`tenant_id`|where (`\w+`\.)?`tenant_id` = \?/,
      );
    }
  });

  it("can't be created on a transaction, which has an older snapshot", async () => {
    const { db } = await getTestServer();
    await db.transaction().execute(async (trx) => {
      expect(() => createErasureStorage(trx)).toThrow("on a transaction");
    });
  });
});
