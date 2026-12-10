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
import { up } from "../migrate/migrations/2026-12-12T12:00:00_group_closure";

/**
 * Run the group_closure migration against a compiler-only Kysely and capture the
 * DDL. With the dummy driver every statement succeeds, so `SELECT VERSION()`
 * reports MySQL; the SQLite case makes the probe fail instead.
 */
async function capture(
  dialect: "mysql" | "sqlite",
  probeError = "no such function: VERSION",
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
      if (dialect === "sqlite" && event.query.sql === "SELECT VERSION()") {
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

const BINARY_ID = "varchar(26) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin";

describe("group_closure migration", () => {
  it("compares closure ids and parent ids by bytes on MySQL", async () => {
    const statements = await capture("mysql");
    const closure = table(statements, "group_closure");
    expect(closure).toContain(`\`ancestor_id\` ${BINARY_ID} not null`);
    expect(closure).toContain(`\`descendant_id\` ${BINARY_ID} not null`);
    expect(statements).toContain(
      `ALTER TABLE \`groups\` MODIFY \`parent_id\` ${BINARY_ID} NULL`,
    );
  });

  it("leaves SQLite columns plain", async () => {
    const statements = await capture("sqlite");
    const closure = table(statements, "group_closure");
    expect(closure).toContain('"ancestor_id" varchar(26) not null');
    expect(closure).not.toContain("COLLATE");
    expect(statements.some((s) => /alter table/i.test(s))).toBe(false);
  });

  it("rethrows an unexpected probe failure instead of picking SQLite", async () => {
    await expect(capture("sqlite", "connection reset")).rejects.toThrow(
      "connection reset",
    );
  });
});
