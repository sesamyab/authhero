import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { defineUserDeletionConformance } from "../../../adapter-interfaces/test-utils/user-deletion-conformance";
import createAdapters, { migrateToLatest } from "../../src";
import { createMysqlDatabase } from "./database";

const { db, drop } = await createMysqlDatabase();
const run = async (statement: string) =>
  (await sql.raw<Record<string, unknown>>(statement).execute(db)).rows;

beforeAll(async () => {
  await migrateToLatest(db);
  // As on PlanetScale, so that no cascade does the adapter's work.
  const keys = await run(
    `select table_name as tbl, constraint_name as name
     from information_schema.table_constraints
     where table_schema = database() and constraint_type = 'FOREIGN KEY'`,
  );
  for (const { tbl, name } of keys) {
    await run(`alter table \`${tbl}\` drop foreign key \`${name}\``);
  }
});
afterAll(drop);

defineUserDeletionConformance({
  describe,
  it,
  expect,
  name: "kysely on MySQL",
  setup: async () => {
    await run("drop trigger if exists block_user_delete");
    await run("delete from users");
    await run("delete from tenants");
    return {
      data: createAdapters(db),
      run,
      tables: async () => {
        const tables = await db.introspection.getTables();
        return new Map(
          tables.map((table) => [
            table.name,
            table.columns.map((column) => ({
              name: column.name,
              numeric: /int|decimal|double|float/i.test(column.dataType),
              required: !column.isNullable && !column.hasDefaultValue,
            })),
          ]),
        );
      },
      blockUserDelete: async (user_id) => {
        await run(`create trigger block_user_delete before delete on users
          for each row
          if old.user_id = '${user_id}' then
            signal sqlstate '45000' set message_text = 'user delete blocked';
          end if`);
      },
    };
  },
});
