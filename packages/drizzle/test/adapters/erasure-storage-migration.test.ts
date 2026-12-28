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
 * A database without the migration, with a tenant and a user. Later migrations
 * are applied, since the adapters need the columns they add.
 */
async function existingDatabase() {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  expect(files).toContain(MIGRATION);

  const sqlite = new Database(":memory:");
  for (const file of files) if (file !== MIGRATION) apply(sqlite, file);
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
    const storage = createErasureStorage(db);
    await storage.tenantGenerations.install("t1", 1);
    const { subject_id } = await storage.subjects.register("t1", "auth2|u1");
    expect(
      await storage.keys.insertFirst(
        "t1",
        {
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
