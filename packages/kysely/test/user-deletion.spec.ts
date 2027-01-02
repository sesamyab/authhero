import { describe, expect, it } from "vitest";
import { sql } from "kysely";
import { defineUserDeletionConformance } from "../../adapter-interfaces/test-utils/user-deletion-conformance";
import { getTestServer } from "./helpers/test-server";

defineUserDeletionConformance({
  describe,
  it,
  expect,
  name: "kysely on SQLite",
  setup: async () => {
    const { data, db } = await getTestServer();
    const run = async (statement: string) =>
      (await sql.raw<Record<string, unknown>>(statement).execute(db)).rows;
    // As on PlanetScale, so that no cascade does the adapter's work.
    await run("pragma foreign_keys = off");
    return {
      data,
      run,
      tables: async () => {
        const tables = await db.introspection.getTables();
        return new Map(
          tables.map((table) => [
            table.name,
            table.columns.map((column) => ({
              name: column.name,
              numeric: /int|real|num/i.test(column.dataType),
              required: !column.isNullable && !column.hasDefaultValue,
            })),
          ]),
        );
      },
      blockUserDelete: async (user_id) => {
        await run(`create trigger block_user_delete before delete on users
          when old.user_id = '${user_id}'
          begin select raise(abort, 'user delete blocked'); end`);
      },
    };
  },
});
