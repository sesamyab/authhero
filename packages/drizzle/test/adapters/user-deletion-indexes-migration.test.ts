import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

const dir = path.join(__dirname, "../../drizzle");
const MIGRATION = "0039_user_deletion_indexes.sql";
const TABLES = ["codes", "passwords", "scim_external_ids"];

function plan(sqlite: Database.Database, table: string) {
  return sqlite
    .prepare<[], { detail: string }>(
      `explain query plan delete from ${table}
       where tenant_id = 't1' and user_id in ('auth0|1', 'auth0|2')`,
    )
    .all()
    .map((step) => step.detail)
    .join();
}

describe("0039_user_deletion_indexes", () => {
  it("lets a deletion find the user's rows without reading the others", () => {
    const sqlite = new Database(":memory:");
    for (const file of fs.readdirSync(dir).sort()) {
      if (file.endsWith(".sql") && file < MIGRATION) {
        sqlite.exec(fs.readFileSync(path.join(dir, file), "utf-8"));
      }
    }
    for (const table of TABLES) {
      expect(plan(sqlite, table)).not.toContain("user_id=?");
    }

    sqlite.exec(fs.readFileSync(path.join(dir, MIGRATION), "utf-8"));
    for (const table of TABLES) {
      expect(plan(sqlite, table)).toContain(
        `INDEX ${table}_tenant_user_idx (tenant_id=? AND user_id=?)`,
      );
    }
    sqlite.close();
  });
});
