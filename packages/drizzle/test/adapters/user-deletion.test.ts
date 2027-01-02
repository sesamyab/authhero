import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { defineUserDeletionConformance } from "../../../adapter-interfaces/test-utils/user-deletion-conformance";
import { getTestServer } from "../helpers/test-server";

// Without the control-plane tables, as a tenant's own database has it.
defineUserDeletionConformance({
  describe,
  it,
  expect,
  name: "drizzle",
  setup: async () => {
    const { data, db } = getTestServer({ controlPlane: false });
    const all = (statement: string) =>
      db.all<Record<string, unknown>>(sql.raw(statement));
    db.run(sql.raw("pragma foreign_keys = off"));
    return {
      data,
      run: async (statement) => {
        if (statement.startsWith("select")) return all(statement);
        db.run(sql.raw(statement));
        return [];
      },
      tables: async () =>
        new Map(
          all("select name from sqlite_master where type = 'table'").map(
            ({ name }) => [
              String(name),
              all(`pragma table_info(\`${name}\`)`).map((column) => ({
                name: String(column.name),
                numeric: /int|real|num/i.test(String(column.type)),
                required: !!column.notnull && column.dflt_value === null,
              })),
            ],
          ),
        ),
      blockUserDelete: async (user_id) => {
        db.run(
          sql.raw(`create trigger block_user_delete before delete on users
            when old.user_id = '${user_id}'
            begin select raise(abort, 'user delete blocked'); end`),
        );
      },
    };
  },
});
