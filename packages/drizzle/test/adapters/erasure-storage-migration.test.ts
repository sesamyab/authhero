import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import createAdapters, { createErasureStorage } from "../../src";
import * as schema from "../../src/schema/sqlite";

const dir = path.join(__dirname, "../../drizzle");
const MIGRATION = "0035_erasure_storage.sql";
const KEY_IDS = "0038_user_key_ids.sql";
const TABLES = [
  "erasure_steps",
  "tenant_generations",
  "tombstones",
  "user_keys",
  "user_subjects",
];

function apply(sqlite: Database.Database, file: string) {
  const statements = fs
    .readFileSync(path.join(dir, file), "utf-8")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const statement of statements) sqlite.exec(statement);
}

/**
 * A database without the given migrations, with a tenant and a user. Later ones
 * are applied, since the adapters need the columns they add.
 */
async function existingDatabase(without = [MIGRATION, KEY_IDS]) {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  expect(files).toEqual(expect.arrayContaining(without));

  const sqlite = new Database(":memory:");
  for (const file of files) if (!without.includes(file)) apply(sqlite, file);
  const db = drizzle(sqlite, { schema });
  const data = createAdapters(db);
  await data.tenants.create({ id: "t1", friendly_name: "Tenant 1" });
  await data.users.create("t1", {
    user_id: "auth2|u1",
    email: "user1@example.invalid",
    email_verified: true,
    provider: "auth2",
    connection: "Username-Password-Authentication",
    is_social: false,
  });
  return { sqlite, db, data };
}

function objects(sqlite: Database.Database) {
  return sqlite
    .prepare(
      "select type, name, tbl_name, sql from sqlite_master where name not like 'sqlite_%' order by name",
    )
    .all() as { type: string; name: string; tbl_name: string; sql: string }[];
}

describe("0038_user_key_ids migration", () => {
  it("only adds the key id, and leaves older rows unusable", async () => {
    const { sqlite, db } = await existingDatabase([KEY_IDS]);
    // No release could seal anything, so there should be no rows. If a host
    // did store some, the migration must still work.
    const insert = sqlite.prepare(
      "insert into user_keys values ('t1', ?, 'audit', 1, ?, 'kek_1', '2026-01-01T00:00:00.000Z')",
    );
    for (const subject of ["sub_a", "sub_b"]) {
      insert.run(subject, `v1.${"x".repeat(80)}`);
    }
    const rows = () => sqlite.prepare("select * from user_keys").all();
    const before = rows();
    const others = () => objects(sqlite).filter((o) => o.name !== "user_keys");
    const othersBefore = others();

    apply(sqlite, KEY_IDS);

    expect(rows()).toEqual(
      before.map((row) => Object.assign({ key_id: null }, row)),
    );
    expect(others().filter((o) => o.name !== "user_keys_key_id_uq")).toEqual(
      othersBefore,
    );

    const storage = createErasureStorage(db);
    await storage.tenantGenerations.install("t1", 1);
    sqlite.exec(
      "insert into user_subjects (tenant_id, subject_id, user_id, created_at, updated_at) values ('t1', 'sub_a', 'auth2|u1', 'x', 'x')",
    );
    expect(await storage.keys.get("t1", "sub_a", "audit", "key_a")).toBeNull();
    // Refused loudly instead of sealing with a key that nothing can name.
    await expect(
      storage.keys.insertFirst(
        "t1",
        {
          key_id: "key_a",
          subject_id: "sub_a",
          purpose: "audit",
          wrapped_dek: `v1.${"y".repeat(80)}`,
          kek_id: "kek_1",
        },
        { auth_generation: 1, traffic_generation: 1 },
      ),
    ).rejects.toThrow("key_id");
  });
});

describe("0035_erasure_storage migration", () => {
  it("only adds empty tables to an existing database", async () => {
    const { sqlite, db, data } = await existingDatabase();
    const schemaBefore = objects(sqlite);
    const userBefore = await data.users.get("t1", "auth2|u1");

    apply(sqlite, MIGRATION);

    const added = objects(sqlite).filter((o) => TABLES.includes(o.tbl_name));
    expect(added.filter((o) => o.type === "table").map((o) => o.name)).toEqual(
      TABLES,
    );
    expect(objects(sqlite).filter((o) => !TABLES.includes(o.tbl_name))).toEqual(
      schemaBefore,
    );
    for (const table of TABLES) {
      expect(sqlite.prepare(`select * from ${table}`).all(), table).toEqual([]);
    }
    expect(await data.users.get("t1", "auth2|u1")).toEqual(userBefore);

    // The user from before the upgrade can be given a subject and a key.
    apply(sqlite, KEY_IDS);
    const storage = createErasureStorage(db);
    await storage.tenantGenerations.install("t1", 1);
    const { subject_id } = await storage.subjects.register("t1", "auth2|u1");
    expect(
      await storage.keys.insertFirst(
        "t1",
        {
          key_id: "key_a",
          subject_id,
          purpose: "audit",
          wrapped_dek: `v1.${"x".repeat(80)}`,
          kek_id: "kek_1",
        },
        { auth_generation: 1, traffic_generation: 1 },
      ),
    ).toMatchObject({ key_version: 1 });
  });

  it("is not needed by the existing adapters", async () => {
    // Against a database where this migration has not run.
    const { data } = await existingDatabase();
    expect(await data.users.get("t1", "auth2|u1")).not.toBeNull();
    expect(await data.users.remove("t1", "auth2|u1")).toBe(true);
    expect(await data.tenants.remove("t1")).toBe(true);
  });

  it("is in the journal that the migrators read", () => {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), { migrationsFolder: dir });
    const names = objects(sqlite).map((o) => o.name);
    for (const table of TABLES) expect(names).toContain(table);
  });
});
