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
 * DDL. The dummy driver answers every statement, like the SQL export; the
 * dialect must come from the compiler. `probeError` makes a `SELECT
 * VERSION()` fail on SQLite, as a real SQLite database would.
 */
async function capture(
  dialect: "mysql" | "sqlite",
  probeError: string | null = "no such function: VERSION",
): Promise<string[]> {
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
      if (
        dialect === "sqlite" &&
        probeError &&
        event.query.sql === "SELECT VERSION()"
      ) {
        throw new Error(probeError);
      }
      statements.push(event.query.sql);
    },
  });
  await up(db);
  return statements;
}

function table(statements: string[], name: string): string {
  const pattern = new RegExp(`create table .*[\`"]${name}[\`"]\\s*\\(`, "i");
  const ddl = statements.find((s) => pattern.test(s));
  if (!ddl) throw new Error(`${name} table DDL not found`);
  return ddl;
}

const groupsTable = (statements: string[]) => table(statements, "groups");

describe("groups migration", () => {
  it("compares external ids and names exactly on MySQL", async () => {
    const ddl = groupsTable(await capture("mysql"));
    expect(ddl).toContain(
      "`external_id` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin",
    );
    expect(ddl).toContain(
      "`name` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin not null",
    );
  });

  it("compares connection ids exactly on MySQL", async () => {
    const ddl = groupsTable(await capture("mysql"));
    expect(ddl).toContain(
      "`connection_id` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin default '' not null",
    );
  });

  it("orders and compares group ids by bytes on MySQL", async () => {
    const statements = await capture("mysql");
    const binary = "varchar(26) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin";
    expect(groupsTable(statements)).toContain(`\`id\` ${binary} not null`);
    expect(groupsTable(statements)).toContain(`\`parent_id\` ${binary}`);
    expect(table(statements, "user_groups")).toContain(
      `\`group_id\` ${binary} not null`,
    );
    expect(table(statements, "group_roles")).toContain(
      `\`group_id\` ${binary} not null`,
    );
  });

  it("sizes metadata and member ids for any stored value", async () => {
    const statements = await capture("mysql");
    expect(groupsTable(statements)).toContain("`metadata` text");
    expect(table(statements, "user_groups")).toContain(
      "`user_id` varchar(255) not null",
    );
  });

  it("emits plain SQLite DDL when every query succeeds, as in the SQL export", async () => {
    const statements = await capture("sqlite", null);
    for (const statement of statements) {
      expect(statement).not.toContain("COLLATE");
      expect(statement).not.toContain("CHARACTER SET");
    }
    expect(groupsTable(statements)).toContain('"name" varchar(128) not null');
  });

  it("keeps a plain column on SQLite, which already compares exactly", async () => {
    const ddl = groupsTable(await capture("sqlite"));
    expect(ddl).toContain('"external_id" varchar(256)');
    expect(ddl).toContain('"name" varchar(128) not null');
    expect(ddl).toContain('"id" varchar(26) not null');
    expect(ddl).toContain('"parent_id" varchar(26)');
    expect(ddl).toContain(`"connection_id" varchar(191) default '' not null`);
    expect(ddl).not.toContain("COLLATE");
  });
});
