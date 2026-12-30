import fs from "fs";
import os from "os";
import path from "path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ErasureStorage, Tombstone } from "@authhero/adapter-interfaces";
import * as schema from "../../src/schema/sqlite";
import { createErasureStorage } from "../../src";
import {
  candidate,
  defineErasureStorageConformance,
} from "../../../adapter-interfaces/test-utils/erasure-storage-conformance";
import { getTestServer } from "../helpers/test-server";
// The exporter itself, so that a change there is caught here, against a database
// that has these tables.
import { exportTenant } from "../../../authhero/src/helpers/tenant-export-import/export";

const GUARD = { auth_generation: 1, traffic_generation: 1 };
const DECIDED_AT = "2026-01-01T00:00:00.000Z";

// Not real keys, but as long as a wrapped 256-bit key.
const wrapped = (marker: string) => `v1.${marker.padEnd(80, "x")}`;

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

defineErasureStorageConformance({
  describe,
  it,
  expect,
  name: "drizzle",
  setup: async () => {
    const { db, storage } = setup();
    return {
      storage,
      tables: {
        keys: async () => db.select().from(schema.userKeys).all(),
        tombstoneCount: async () => db.$count(schema.tombstones),
        addKey: async (tenant_id, key) => {
          await db.insert(schema.userKeys).values({ tenant_id, ...key });
        },
        addSubject: async (tenant_id, subject_id, user_id) => {
          await db.insert(schema.userSubjects).values({
            tenant_id,
            subject_id,
            user_id,
            created_at: DECIDED_AT,
            updated_at: DECIDED_AT,
          });
        },
        setSubject: async (tenant_id, subject_id, values) => {
          await db
            .update(schema.userSubjects)
            .set(values)
            .where(
              and(
                eq(schema.userSubjects.tenant_id, tenant_id),
                eq(schema.userSubjects.subject_id, subject_id),
              ),
            );
        },
      },
    };
  },
});

describe("drizzle erasure storage", () => {
  let db: ReturnType<typeof setup>["db"];
  let data: ReturnType<typeof setup>["data"];
  let storage: ErasureStorage;

  beforeEach(() => {
    ({ db, data, storage } = setup());
  });

  const keyRows = () => db.select().from(schema.userKeys).all();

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
