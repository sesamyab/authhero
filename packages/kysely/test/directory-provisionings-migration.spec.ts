import { describe, it, expect } from "vitest";
import {
  DummyDriver,
  Kysely,
  MysqlAdapter,
  MysqlIntrospector,
  MysqlQueryCompiler,
} from "kysely";
import { Database } from "../src/db";
import { up as createGroups } from "../migrate/migrations/2026-12-11T12:00:00_groups";
import { up } from "../migrate/migrations/2026-12-14T12:00:00_directory_provisionings";

/** The MySQL DDL of a migration, from a Kysely that only compiles. */
async function mysqlDdl(
  migration: (db: Kysely<Database>) => Promise<void>,
): Promise<string[]> {
  const statements: string[] = [];
  await migration(
    new Kysely<Database>({
      dialect: {
        createAdapter: () => new MysqlAdapter(),
        createDriver: () => new DummyDriver(),
        createIntrospector: (k) => new MysqlIntrospector(k),
        createQueryCompiler: () => new MysqlQueryCompiler(),
      },
      log: (event) => statements.push(event.query.sql),
    }),
  );
  return statements;
}

/** `name` column of `groups`: its length, and everything else about it. */
function nameColumn(statements: string[], pattern: RegExp) {
  for (const statement of statements) {
    const [, length, rest] = pattern.exec(statement) ?? [];
    if (length && rest) return { length, rest: rest.toLowerCase() };
  }
  throw new Error("groups.name not found");
}

describe("directory provisionings migration", () => {
  it("only changes the length of groups.name on MySQL", async () => {
    const before = nameColumn(
      await mysqlDdl(createGroups),
      /create table .*`groups` .*?`name` varchar\((\d+)\) ([^,]+)/,
    );
    const after = nameColumn(
      await mysqlDdl(up),
      /ALTER TABLE `groups` MODIFY COLUMN `name` varchar\((\d+)\) (.+)/,
    );
    expect(before.length).toBe("128");
    expect(after.length).toBe("150");
    expect(after.rest).toBe(before.rest);
  });
});
