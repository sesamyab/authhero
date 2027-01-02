import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import createAdapters, { migrateToLatest } from "../../src";
import { defineUserIdentifierConformance } from "../helpers/user-identifier-conformance";
import { createMysqlDatabase } from "./database";

const { db, drop } = await createMysqlDatabase();
const data = createAdapters(db);

const clear = async () => {
  await db.deleteFrom("scim_external_ids").execute();
  await db.deleteFrom("users").execute();
  await db.deleteFrom("tenants").execute();
};

beforeAll(() => migrateToLatest(db));
beforeEach(clear);
afterAll(drop);

defineUserIdentifierConformance(async () => db);

describe("with MySQL's default collation", () => {
  const TENANT = "tenantId";
  const create = (user_id: string, email: string) =>
    data.users.create(TENANT, {
      user_id,
      email,
      provider: user_id.split("|")[0]!,
      connection: "connection",
      email_verified: true,
      is_social: false,
    });

  beforeEach(async () => {
    await data.tenants.create({
      id: TENANT,
      friendly_name: "Test",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "Test",
    });
  });

  it.each([
    ["Anna", "anna"],
    ["MIKE", "mike"],
    ["MÜLLER", "müller"],
    ["müller", "MÜLLER"],
  ])("still finds %s given as %s", async (stored, given) => {
    await create(`samlp|acme|${stored}`, `${stored}@Example.com`);
    const { users } = await data.users.list(TENANT, {
      q: `email:${given}@example.com`,
    });
    expect(users).toHaveLength(1);
    const negated = await data.users.list(TENANT, {
      q: `name:Nobody OR NOT email:${given}@example.com`,
    });
    expect(negated.users).toEqual([]);
    expect(await data.users.get(TENANT, `samlp|acme|${given}`)).not.toBeNull();
  });

  // The connection may have another case table than the column for these.
  it.each(["STRA\u1e9eE", "x\u023a\u0250", "\ua7a2"])(
    "finds %s by the same text",
    async (text) => {
      await create(`samlp|acme|${text}`, `${text}@example.com`);
      const { users } = await data.users.list(TENANT, {
        q: `email:${text}@example.com`,
      });
      expect(users).toHaveLength(1);
      expect(await data.users.get(TENANT, `samlp|acme|${text}`)).not.toBeNull();
    },
  );

  // The unique index has the column's collation.
  it("answers 409 for an address the unique index takes as another's", async () => {
    await create("auth0|one", "jose@example.com");
    await create("auth0|two", "other@example.com");
    await expect(
      create("auth0|three", "josé@example.com"),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      data.users.update(TENANT, "auth0|two", { email: "josé@example.com" }),
    ).rejects.toMatchObject({ status: 409 });
  });
});
