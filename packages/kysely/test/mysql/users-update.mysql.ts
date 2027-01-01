import { afterAll, beforeAll, expect, it } from "vitest";
import createAdapters, { migrateToLatest } from "../../src";
import { createMysqlDatabase } from "./database";

const { db, drop } = await createMysqlDatabase();
const data = createAdapters(db);

beforeAll(() => migrateToLatest(db));
afterAll(drop);

it("never changes what identifies the user on update", async () => {
  await data.tenants.create({
    id: "tenantId",
    friendly_name: "Test Tenant",
    audience: "https://example.com",
    sender_email: "login@example.com",
    sender_name: "SenderName",
  });
  await data.users.create("tenantId", {
    user_id: "auth0|v",
    email: "v@example.com",
    email_verified: true,
    is_social: false,
    provider: "auth0",
    connection: "Username-Password-Authentication",
    password: { hash: "hash", algorithm: "bcrypt" },
  });
  const before = await data.users.get("tenantId", "auth0|v");

  const changes = {
    user_id: "auth0|other",
    tenant_id: "other",
    created_at: "2030-01-01T00:00:00.000Z",
    name: "New Name",
  };
  expect(await data.users.update("tenantId", "auth0|v", changes)).toBe(true);

  expect(await data.passwords.get("tenantId", "auth0|v")).toBeTruthy();
  expect(await data.users.get("tenantId", "auth0|other")).toBeNull();
  expect(await data.users.get("tenantId", "auth0|v")).toEqual({
    ...before,
    name: "New Name",
    updated_at: expect.any(String),
  });
});
