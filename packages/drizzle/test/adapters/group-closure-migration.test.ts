import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

const dir = path.join(__dirname, "../../drizzle");

function apply(sqlite: Database.Database, file: string) {
  const statements = fs
    .readFileSync(path.join(dir, file), "utf-8")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const statement of statements) sqlite.exec(statement);
}

describe("0032_group_closure migration", () => {
  it("gives groups created before nesting their self-row", () => {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    const target = files.indexOf("0032_group_closure.sql");
    expect(target).toBeGreaterThan(0);

    const sqlite = new Database(":memory:");
    for (const file of files.slice(0, target)) apply(sqlite, file);
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO groups (tenant_id, id, type, connection_id, name, created_at, updated_at) VALUES (?, ?, 'tenant', '', ?, ?, ?)",
      )
      .run("t1", "grp_existing12345678", "Existing", now, now);

    apply(sqlite, files[target]!);

    expect(sqlite.prepare("SELECT * FROM group_closure").all()).toEqual([
      {
        tenant_id: "t1",
        ancestor_id: "grp_existing12345678",
        descendant_id: "grp_existing12345678",
        depth: 0,
      },
    ]);
    const indexes = sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'groups'",
      )
      .all();
    expect(indexes).toContainEqual({ name: "groups_parent_idx" });
  });
});
