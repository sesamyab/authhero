import SQLite from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import { describe, expect, it } from "vitest";
import createAdapters, { type Database, migrateToLatest } from "../../src";
import { useMysqlLikeCollation } from "../helpers/mysql-like-collation";
import { defineUserIdentifierConformance } from "../helpers/user-identifier-conformance";

async function database(mysqlLike: boolean) {
  const sqlite = new SQLite(":memory:");
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({ database: sqlite }),
  });
  await migrateToLatest(db, false);
  if (mysqlLike) useMysqlLikeCollation(sqlite);
  return db;
}

describe("SQLite", () =>
  defineUserIdentifierConformance(() => database(false)));

describe("a collation like MySQL's", () => {
  defineUserIdentifierConformance(() => database(true));

  it("still finds an address stored in another case", async () => {
    const { tenants, users } = createAdapters(await database(true));
    await tenants.create({
      id: "tenantId",
      friendly_name: "Test",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "Test",
    });
    await users.create("tenantId", {
      user_id: "auth0|one",
      email: "Anna@Example.com",
      provider: "auth0",
      connection: "connection",
      email_verified: true,
      is_social: false,
    });
    const found = await users.list("tenantId", { q: "email:anna@example.com" });
    expect(found.users).toHaveLength(1);
    for (const [q, count] of [
      ["name:Nobody OR email:anna@example.com", 1],
      ["NOT email:anna@example.com", 0],
      ["name:Nobody OR NOT email:anna@example.com", 0],
      ["NOT email:ánna@example.com", 1],
    ] as const) {
      expect((await users.list("tenantId", { q })).users).toHaveLength(count);
    }
  });
});
