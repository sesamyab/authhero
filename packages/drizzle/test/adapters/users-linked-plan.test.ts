import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import fs from "fs";
import path from "path";
import createAdapters from "../../src/adapters";

// Every statement that looks for linked users must use the index on
// `linked_to`. By itself SQLite picks an index that starts with the tenant, and
// then reads all of its users each time.
describe("lookups by linked_to", () => {
  it("don't read all of the tenant's users", async () => {
    const sqlite = new Database(":memory:");
    const dir = path.join(__dirname, "../../drizzle");
    for (const file of fs.readdirSync(dir).sort()) {
      if (file.endsWith(".sql")) {
        sqlite.exec(fs.readFileSync(path.join(dir, file), "utf-8"));
      }
    }
    const statements: string[] = [];
    const db = drizzle(sqlite, {
      logger: { logQuery: (query) => void statements.push(query) },
    });
    const data = createAdapters(db);
    await data.tenants.create({ id: "t1", friendly_name: "t1" });
    await data.users.create("t1", {
      user_id: "auth0|primary",
      email: "primary@example.com",
      email_verified: true,
      provider: "auth0",
      connection: "connection",
      is_social: false,
    });

    statements.length = 0;
    await data.users.get("t1", "auth0|primary");
    await data.users.list("t1", { q: 'linked_to:"auth0|primary"' });
    await data.users.remove("t1", "auth0|primary");

    const lookups = statements.filter((query) =>
      /"linked_to" (=|in)/.test(query),
    );
    expect(lookups.length).toBeGreaterThan(14);
    for (const query of lookups) {
      const plan = sqlite
        .prepare<unknown[], { detail: string }>(`explain query plan ${query}`)
        .all(...Array(query.split("?").length - 1).fill("x"))
        .map((step) => step.detail);
      const users = plan.filter((step) => /(SEARCH|SCAN) users\b/.test(step));
      expect(users.join(), query).toContain("users_linked_to_index");
      expect(users.join(), query).not.toMatch(/SCAN|\(tenant_id=\?\)/);
    }
  });
});
