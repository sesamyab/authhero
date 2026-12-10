import { describe, it, expect } from "vitest";
import {
  DummyDriver,
  Kysely,
  MysqlAdapter,
  MysqlIntrospector,
  MysqlQueryCompiler,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
} from "kysely";
import { Database } from "../src/db";
import { up } from "../migrate/migrations/2026-12-11T12:00:00_groups";

/**
 * Run the groups migration against a compiler-only Kysely and capture the
 * DDL. With the dummy driver every statement succeeds, so `SELECT VERSION()`
 * reports MySQL; the SQLite case makes the probe fail instead.
 */
async function capture(dialect: "mysql" | "sqlite"): Promise<string[]> {
  const statements: string[] = [];
  const db = new Kysely<Database>({
    dialect: {
      createAdapter: () =>
        dialect === "mysql" ? new MysqlAdapter() : new SqliteAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (k) =>
        dialect === "mysql"
          ? new MysqlIntrospector(k)
          : new SqliteIntrospector(k),
      createQueryCompiler: () =>
        dialect === "mysql"
          ? new MysqlQueryCompiler()
          : new SqliteQueryCompiler(),
    },
    log: (event) => {
      if (dialect === "sqlite" && event.query.sql === "SELECT VERSION()") {
        throw new Error("no such function: VERSION");
      }
      statements.push(event.query.sql);
    },
  });
  await up(db);
  return statements;
}

function groupsTable(statements: string[]): string {
  const ddl = statements.find((s) =>
    /create table .*`?"?groups`?"?\s*\(/i.test(s),
  );
  if (!ddl) throw new Error("groups table DDL not found");
  return ddl;
}

describe("groups migration", () => {
  it("compares external ids and names exactly on MySQL", async () => {
    const ddl = groupsTable(await capture("mysql"));
    expect(ddl).toContain(
      "`external_id` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin",
    );
    expect(ddl).toContain(
      "`name` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin not null",
    );
  });

  it("keeps a plain column on SQLite, which already compares exactly", async () => {
    const ddl = groupsTable(await capture("sqlite"));
    expect(ddl).toContain('"external_id" varchar(256)');
    expect(ddl).toContain('"name" varchar(128) not null');
    expect(ddl).not.toContain("COLLATE");
  });
});
