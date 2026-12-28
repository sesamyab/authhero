import fs from "fs";
import os from "os";
import path from "path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ErasureStorage,
  Tombstone,
  UserKeyInsert,
} from "@authhero/adapter-interfaces";
import * as schema from "../../src/schema/sqlite";
import { createErasureStorage } from "../../src";
import { getTestServer } from "../helpers/test-server";
// The exporter itself, so that a change there is caught here: this package has
// the only database with these tables.
import { exportTenant } from "../../../authhero/src/helpers/tenant-export-import/export";

const GUARD = { auth_generation: 1, traffic_generation: 1 };
const DECIDED_AT = "2026-01-01T00:00:00.000Z";

// Not real keys, but as long as a wrapped 256-bit key.
const wrapped = (marker: string) => `v1.${marker.padEnd(80, "x")}`;

function candidate(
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

// A tenant's own database: the core migrations only.
function setup() {
  const server = getTestServer({ controlPlane: false });
  return { ...server, storage: createErasureStorage(server.db) };
}

async function openSubject(
  storage: ErasureStorage,
  tenant_id = "t1",
  user_id = "auth2|u1",
) {
  await storage.tenantGenerations.install(tenant_id, 1);
  return (await storage.subjects.register(tenant_id, user_id)).subject_id;
}

describe("erasure storage", () => {
  let db: ReturnType<typeof setup>["db"];
  let data: ReturnType<typeof setup>["data"];
  let storage: ErasureStorage;

  beforeEach(() => {
    ({ db, data, storage } = setup());
  });

  const keyRows = () => db.select().from(schema.userKeys).all();

  describe("tenant generations", () => {
    it("is closed until a generation is installed", async () => {
      expect(await storage.tenantGenerations.get("t1")).toBeNull();
      const { subject_id } = await storage.subjects.register("t1", "auth2|u1");
      expect(
        await storage.keys.insertFirst("t1", candidate(subject_id, "a"), GUARD),
      ).toBeNull();
      expect(keyRows()).toEqual([]);
    });

    it("never goes down", async () => {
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
      const first = await storage.subjects.register("t1", "auth2|u1");
      db.run(
        sql`update user_subjects set status = 'erased', user_id = null where subject_id = ${first.subject_id}`,
      );
      const second = await storage.subjects.register("t1", "auth2|u1");
      expect(second.subject_id).not.toBe(first.subject_id);
      const erased = await storage.subjects.get("t1", first.subject_id);
      expect(erased?.status).toBe("erased");
      expect(erased).not.toHaveProperty("user_id");
    });
  });

  describe("user keys", () => {
    it("keeps one key when two first inserts compete", async () => {
      const subject = await openSubject(storage);
      const [a, b] = await Promise.all([
        storage.keys.insertFirst("t1", candidate(subject, "a"), GUARD),
        storage.keys.insertFirst("t1", candidate(subject, "b"), GUARD),
      ]);
      expect(a).not.toBeNull();
      expect(b).toEqual(a);
      expect(a?.key_version).toBe(1);
      expect(keyRows()).toHaveLength(1);
      expect(
        await storage.keys.get("t1", subject, "audit", a?.key_id ?? ""),
      ).toEqual(a);
    });

    it("refuses a duplicate key version in the database itself", async () => {
      const subject = await openSubject(storage);
      await storage.keys.insertFirst("t1", candidate(subject, "a"), GUARD);
      expect(() =>
        db
          .insert(schema.userKeys)
          .values({
            ...candidate(subject, "b"),
            tenant_id: "t1",
            key_version: 1,
            created_at: DECIDED_AT,
          })
          .run(),
      ).toThrow(/UNIQUE constraint failed/);
    });

    it("does not give a key id to two subjects", async () => {
      const first = await openSubject(storage);
      const second = await openSubject(storage, "t1", "auth2|u2");
      await storage.keys.insertFirst("t1", candidate(first, "a"), GUARD);
      await expect(
        storage.keys.insertFirst("t1", candidate(second, "a"), GUARD),
      ).rejects.toThrow("Storing a user key failed: UNIQUE constraint failed");
      expect(keyRows()).toHaveLength(1);
    });

    it("resolves with the highest version when one was added since", async () => {
      const subject = await openSubject(storage);
      await storage.keys.insertFirst("t1", candidate(subject, "a"), GUARD);
      db.insert(schema.userKeys)
        .values({
          ...candidate(subject, "rotated"),
          tenant_id: "t1",
          key_version: 2,
          created_at: DECIDED_AT,
        })
        .run();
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
      const subject = await openSubject(storage);
      await storage.keys.insertFirst("t1", candidate(subject, "a"), GUARD);
      const other = await storage.keys.insertFirst(
        "t1",
        candidate(subject, "b", "profile"),
        GUARD,
      );
      expect(other?.wrapped_dek).toBe(wrapped("b"));
    });

    it.each([
      ["an older auth generation", { ...GUARD, auth_generation: 2 }, null],
      ["another traffic generation", { ...GUARD, traffic_generation: 2 }, null],
      ["a quarantined subject", GUARD, "quarantined"],
      ["an erased subject", GUARD, "erased"],
    ])("stores and returns nothing for %s", async (_label, guard, status) => {
      const subject = await openSubject(storage);
      await storage.keys.insertFirst("t1", candidate(subject, "a"), GUARD);
      if (status) db.run(sql`update user_subjects set status = ${status}`);
      for (const purpose of ["audit", "profile"]) {
        expect(
          await storage.keys.insertFirst(
            "t1",
            candidate(subject, "b", purpose),
            guard,
          ),
        ).toBeNull();
      }
      expect(keyRows()).toHaveLength(1);
    });

    it("stores nothing for an unknown subject", async () => {
      await openSubject(storage);
      expect(
        await storage.keys.insertFirst(
          "t1",
          candidate("sub_unknown", "a"),
          GUARD,
        ),
      ).toBeNull();
      expect(keyRows()).toEqual([]);
    });

    it("neither creates nor returns a key once there is a tombstone", async () => {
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
      expect(keyRows()).toHaveLength(1);
    });

    it("rejects a bare 256-bit key without repeating it", async () => {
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
        expect(JSON.stringify(failure)).not.toContain(bare);
      }
      expect(keyRows()).toEqual([]);
    });

    it("rejects an empty wrapped key", async () => {
      const subject = await openSubject(storage);
      await expect(
        storage.keys.insertFirst(
          "t1",
          { ...candidate(subject, "a"), wrapped_dek: "" },
          GUARD,
        ),
      ).rejects.toThrow();
      expect(keyRows()).toEqual([]);
    });

    it("does not pass a wrapped key on in a database error", async () => {
      const subject = await openSubject(storage);
      const key = candidate(subject, "secretmarker");
      const cause = new Error("D1_ERROR: no such table: user_keys");
      // What drizzle throws for a failed query on D1.
      const error = Object.assign(
        new Error(`Failed query: insert …\nparams: ${key.wrapped_dek}`, {
          cause,
        }),
        { params: [key.wrapped_dek] },
      );
      Object.assign(db, { batch: vi.fn().mockRejectedValue(error) });

      const failure = await storage.keys
        .insertFirst("t1", key, GUARD)
        .catch((e: unknown) => e);
      if (!(failure instanceof Error)) throw new Error("expected an error");
      expect(failure.message).toBe(
        "Storing a user key failed: D1_ERROR: no such table: user_keys",
      );
      expect(failure.cause).toBeUndefined();
      expect(failure).not.toHaveProperty("params");
      expect(failure.stack).not.toContain("secretmarker");
    });

    it("inserts and reads back in a single batch on D1", async () => {
      const subject = await openSubject(storage);
      const batch = vi.fn(async (statements: PromiseLike<unknown>[]) => {
        const results: unknown[] = [];
        for (const statement of statements) results.push(await statement);
        return results;
      });
      Object.assign(db, { batch });
      const key = await storage.keys.insertFirst(
        "t1",
        candidate(subject, "a"),
        GUARD,
      );
      expect(key?.wrapped_dek).toBe(wrapped("a"));
      expect(batch).toHaveBeenCalledTimes(1);
      expect(batch.mock.calls[0]?.[0]).toHaveLength(2);
    });
  });

  describe("tombstones", () => {
    it("records a decision once and accepts a replay", async () => {
      const decision = tombstone("sub_a");
      expect(await storage.tombstones.record("t1", decision)).toEqual({
        outcome: "recorded",
        tombstone: decision,
      });
      expect(await storage.tombstones.record("t1", decision)).toEqual({
        outcome: "already_recorded",
        tombstone: decision,
      });
      expect(db.select().from(schema.tombstones).all()).toHaveLength(1);
    });

    it("has one winner when two decisions for an entity compete", async () => {
      const results = await Promise.all([
        storage.tombstones.record("t1", tombstone("sub_a", 1)),
        storage.tombstones.record("t1", tombstone("sub_a", 2)),
      ]);
      expect(results.map((r) => r.outcome)).toEqual(["recorded", "conflict"]);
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
      const decision = tombstone("sub_a");
      await storage.tombstones.record("t1", decision);
      expect(await storage.tombstones.record("t1", other)).toEqual({
        outcome: "conflict",
      });
      expect(await storage.tombstones.get("t1", "user", "sub_a")).toEqual(
        decision,
      );
      expect(db.select().from(schema.tombstones).all()).toHaveLength(1);
    });

    it("outlives the user and the tenant", async () => {
      await data.tenants.create({ id: "t1", friendly_name: "Tenant 1" });
      await data.users.create("t1", {
        user_id: "auth2|u1",
        email: "user1@example.invalid",
        email_verified: true,
        provider: "auth2",
        connection: "Username-Password-Authentication",
        is_social: false,
      });
      const subject = await openSubject(storage);
      await storage.tombstones.record("t1", tombstone(subject));
      expect(await data.users.remove("t1", "auth2|u1")).toBe(true);
      expect(await data.tenants.remove("t1")).toBe(true);
      expect(await storage.tombstones.get("t1", "user", subject)).toEqual(
        tombstone(subject),
      );
    });

    it("offers no way to change or remove one", () => {
      expect(Object.keys(storage.tombstones).sort()).toEqual(["get", "record"]);
    });

    it("rejects a user_id, which can contain an email address", async () => {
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

      expect(await storage.steps.complete("t1", "op_1", "purge", T1)).toEqual({
        operation_id: "op_1",
        step: "purge",
        attempts: 1,
        done_at: T1,
      });
    });

    it("keeps a receipt through retries of any kind", async () => {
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
      expect(await storage.steps.listDue("t1", { now: T2, limit: 10 })).toEqual(
        [],
      );
    });

    it("schedules more steps than fit in one D1 statement", async () => {
      const steps = Array.from({ length: 45 }, (_, i) => `purge:${100 + i}`);
      await storage.steps.schedule("t1", "op_1", steps, T0);
      const stored = await storage.steps.list("t1", "op_1");
      expect(stored.map((s) => s.step)).toEqual(steps);
    });

    it("rejects timestamps that would not sort as text", async () => {
      await storage.steps.schedule("t1", "op_1", ["purge"], T0);
      for (const other of ["2026-01-01T00:00:00.1Z", "2026-01-01T00:00:00Z"]) {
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
    expect(await storage.keys.get("t2", subject, "audit", "key_a")).toBeNull();
    for (const guard of [GUARD, t2Guard]) {
      expect(
        await storage.keys.insertFirst("t2", candidate(subject, "b"), guard),
      ).toBeNull();
    }

    // The same ids are independent in the other tenant.
    db.run(
      sql`insert into user_subjects (tenant_id, subject_id, user_id, created_at, updated_at) values ('t2', ${subject}, 'auth2|u1', ${DECIDED_AT}, ${DECIDED_AT})`,
    );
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
    expect(await storage.keys.get("t2", subject, "audit", "key_b")).toBeNull();
    expect(await storage.tombstones.record("t1", decision)).toMatchObject({
      outcome: "recorded",
    });

    await storage.steps.schedule("t1", "op_1", ["purge"], DECIDED_AT);
    await storage.steps.complete("t2", "op_1", "purge", DECIDED_AT);
    expect(
      await storage.steps.listDue("t1", { now: DECIDED_AT, limit: 10 }),
    ).toHaveLength(1);
  });

  it("stays out of the adapters, their rows and the tenant export", async () => {
    await data.tenants.create({ id: "t1", friendly_name: "Tenant 1" });
    const user = await data.users.create("t1", {
      user_id: "auth2|u1",
      email: "user1@example.invalid",
      email_verified: true,
      provider: "auth2",
      connection: "Username-Password-Authentication",
      is_social: false,
    });
    const before = {
      tenant: await data.tenants.get("t1"),
      user: await data.users.get("t1", user.user_id),
    };
    const options = { includeCredentials: true, includePasswordHashes: true };
    const exportBefore = await exportTenant(data, "t1", options);

    const subject = await openSubject(storage);
    await storage.keys.insertFirst(
      "t1",
      candidate(subject, "exportmarker"),
      GUARD,
    );
    await storage.tombstones.record("t1", tombstone("sub_other"));
    await storage.steps.schedule("t1", "op_1", ["purge"], DECIDED_AT);

    expect(await data.tenants.get("t1")).toEqual(before.tenant);
    expect(await data.users.get("t1", user.user_id)).toEqual(before.user);
    const exported = await exportTenant(data, "t1", options);
    expect(exported.map((line) => line.entity)).toContain("users");
    expect(exported).toEqual(exportBefore);
    const text = JSON.stringify(exported);
    for (const marker of ["exportmarker", subject, "sub_other", "op_1"]) {
      expect(text).not.toContain(marker);
    }
    // No adapter carries the storage, so no route, cache or wrapper sees it.
    for (const name of [
      "erasureStorage",
      "erasureSteps",
      "tenantGenerations",
      "tombstones",
      "userKeys",
      "userSubjects",
    ]) {
      expect(Object.keys(data)).not.toContain(name);
    }
  });
});

describe("erasure storage on two connections to one database", () => {
  let dir: string;
  let connections: Database.Database[];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "authhero-erasure-"));
    connections = [];
  });
  afterEach(() => {
    for (const connection of connections) connection.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function connect() {
    const sqlite = new Database(path.join(dir, "test.db"));
    connections.push(sqlite);
    return {
      sqlite,
      storage: createErasureStorage(drizzle(sqlite, { schema })),
    };
  }

  it("gives both workers the key that was stored first", async () => {
    const a = connect();
    const migrations = path.join(__dirname, "../../drizzle");
    for (const file of ["0035_erasure_storage.sql", "0038_user_key_ids.sql"]) {
      a.sqlite.exec(fs.readFileSync(path.join(migrations, file), "utf-8"));
    }
    const b = connect();
    const subject = await openSubject(a.storage);

    // Both have made their own candidate before either reaches the database.
    const [first, second] = await Promise.all([
      b.storage.keys.insertFirst("t1", candidate(subject, "b"), GUARD),
      a.storage.keys.insertFirst("t1", candidate(subject, "a"), GUARD),
    ]);
    expect(first).not.toBeNull();
    expect(second).toEqual(first);
    expect(a.sqlite.prepare("select * from user_keys").all()).toHaveLength(1);
  });
});
