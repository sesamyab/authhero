import { afterEach, describe, expect, it, vi } from "vitest";
import SQLite from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import createKyselyAdapters, {
  type Database,
  migrateToLatest,
} from "@authhero/kysely-adapter";
import type { DataAdapters, UserInsert } from "@authhero/adapter-interfaces";
import { getTestServer as getDrizzleServer } from "../../../drizzle/test/helpers/test-server";
import { advanceUsersImport } from "../../src/helpers/users-import/process";
import { deriveImportUserId } from "../../src/helpers/users-import/map";

/**
 * Pins what an upsert may write on the user it matched, against the real
 * adapters: a fake `users.update` can't show that an adapter writes the key.
 *
 * Kysely runs with and without foreign keys, since both exist: with them the
 * database refuses a new id for a user who has a password, without them the
 * password, roles and sessions are left behind under the old id.
 */

const TENANT = "tenantId";
const CONNECTION = "Username-Password-Authentication";
const HASH = "$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy";
const CREATED_AT = "2024-01-01T00:00:00.000Z";

async function kyselyAdapters(foreignKeys: boolean): Promise<DataAdapters> {
  const sqlite = new SQLite(":memory:");
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({ database: sqlite }),
  });
  await migrateToLatest(db, false);
  sqlite.pragma(`foreign_keys = ${foreignKeys ? "ON" : "OFF"}`);
  return createKyselyAdapters(db);
}

const ADAPTERS: [string, () => Promise<DataAdapters>][] = [
  ["kysely", () => kyselyAdapters(true)],
  ["kysely without foreign keys", () => kyselyAdapters(false)],
  ["drizzle", async () => getDrizzleServer().data],
];

afterEach(() => vi.restoreAllMocks());

describe.each(ADAPTERS)("users import upsert on %s", (_name, connect) => {
  /** A tenant with one user who has a password, a role and a session. */
  async function setup(overrides: Partial<UserInsert> = {}) {
    const data = await connect();
    await data.tenants.create({
      id: TENANT,
      friendly_name: "Test",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "Test",
    });
    await data.users.create(TENANT, {
      user_id: "auth0|v",
      email: "v@example.com",
      email_verified: true,
      phone_number: "+12125550001",
      phone_verified: true,
      username: "vera",
      name: "Vera Example",
      given_name: "Vera",
      nickname: "v",
      picture: "https://example.com/v.png",
      provider: "auth0",
      connection: CONNECTION,
      is_social: false,
      created_at: CREATED_AT,
      app_metadata: { plan: "pro" },
      user_metadata: { theme: "dark" },
      password: { hash: HASH, algorithm: "bcrypt" },
      ...overrides,
    } as UserInsert);
    const role = await data.roles.create(TENANT, { name: "editor" });
    await data.userRoles.create(TENANT, "auth0|v", role.id);
    await data.sessions.create(TENANT, {
      id: "session",
      user_id: "auth0|v",
      login_session_id: "login",
      clients: [],
      device: {
        last_ip: "",
        initial_ip: "",
        last_user_agent: "",
        initial_user_agent: "",
        initial_asn: "",
        last_asn: "",
      },
    });
    return data;
  }

  async function stage(data: DataAdapters, entry: Record<string, unknown>) {
    const operation = await data.tenantOperations!.create({
      tenant_id: TENANT,
      kind: "users_import",
      engine: "inline",
      input: {
        connection_id: "con_1",
        connection: CONNECTION,
        provider: "auth0",
        upsert: true,
      },
    });
    await data.tenantOperationRows!.createMany([
      { operation_id: operation.id, seq: 0, payload: entry, status: "pending" },
    ]);
    return operation.id;
  }

  async function outcome(data: DataAdapters, operationId: string) {
    const { rows } = await data.tenantOperationRows!.list(operationId, {
      page: 0,
      per_page: 10,
    });
    return rows[0]!;
  }

  async function upsert(data: DataAdapters, entry: Record<string, unknown>) {
    const operationId = await stage(data, entry);
    await advanceUsersImport(data, operationId);
    return outcome(data, operationId);
  }

  /** Runs a job whose driver dies before its outcomes are committed. */
  async function interrupted(data: DataAdapters, operationId: string) {
    vi.spyOn(data.tenantOperationRows!, "recordOutcomes").mockRejectedValueOnce(
      new Error("driver died"),
    );
    await expect(advanceUsersImport(data, operationId)).rejects.toThrow(
      "driver died",
    );
    expect((await outcome(data, operationId)).status).toBe("pending");
  }

  async function expectUserIntact(data: DataAdapters) {
    expect((await data.users.list(TENANT)).users).toHaveLength(1);
    expect(await data.users.get(TENANT, "auth0|v")).toMatchObject({
      provider: "auth0",
      connection: CONNECTION,
      is_social: false,
      created_at: CREATED_AT,
    });
    expect((await data.passwords.get(TENANT, "auth0|v"))?.password).toBe(HASH);
    expect(await data.userRoles.list(TENANT, "auth0|v")).toHaveLength(1);
    expect((await data.sessions.get(TENANT, "session"))?.user_id).toBe(
      "auth0|v",
    );
  }

  it.each([
    ["email", { email: "v@example.com" }],
    ["email and another user_id", { email: "v@example.com", user_id: "other" }],
    ["username", { email: "new@example.com", username: "vera" }],
    ["phone", { email: "new@example.com", phone_number: "+12125550001" }],
    ["user_id", { email: "new@example.com", user_id: "v" }],
  ])("keeps the user's identity when it matches by %s", async (_by, entry) => {
    const data = await setup();

    expect(await upsert(data, { ...entry, name: "New Name" })).toMatchObject({
      status: "updated",
      entity_id: "auth0|v",
    });

    await expectUserIntact(data);
    const user = await data.users.get(TENANT, "auth0|v");
    expect(user).toMatchObject({ name: "New Name", email: entry.email });
  });

  it("ignores identity fields in the file", async () => {
    const data = await setup();

    await upsert(data, {
      email: "v@example.com",
      tenant_id: "other",
      provider: "google-oauth2",
      connection: "google-oauth2",
      is_social: true,
      created_at: "2030-01-01T00:00:00.000Z",
      linked_to: "auth0|someone",
    });

    await expectUserIntact(data);
    const user = await data.users.get(TENANT, "auth0|v");
    expect(user?.linked_to).toBeFalsy();
  });

  it("changes nothing the file leaves out", async () => {
    const data = await setup();
    const before = await data.users.get(TENANT, "auth0|v");

    expect(await upsert(data, { email: "v@example.com" })).toMatchObject({
      status: "updated",
    });

    expect(await data.users.get(TENANT, "auth0|v")).toEqual({
      ...before,
      updated_at: expect.any(String),
    });
  });

  it("writes what the file contains, and replaces metadata", async () => {
    const data = await setup();

    await upsert(data, {
      email: "v@example.com",
      email_verified: false,
      phone_verified: false,
      given_name: "New",
      app_metadata: { tier: 1 },
      user_metadata: { lang: "sv" },
    });

    expect(await data.users.get(TENANT, "auth0|v")).toMatchObject({
      email_verified: false,
      phone_verified: false,
      given_name: "New",
      nickname: "v",
      app_metadata: { tier: 1 },
      user_metadata: { lang: "sv" },
    });
  });

  it("compares the address without its case", async () => {
    const data = await setup();

    await upsert(data, { email: "V@Example.com", user_id: "v" });

    expect(await data.users.get(TENANT, "auth0|v")).toMatchObject({
      email: "v@example.com",
      email_verified: true,
    });
  });

  it("starts a new address or phone number as unverified", async () => {
    const data = await setup();

    await upsert(data, {
      email: "new@example.com",
      phone_number: "+12125550002",
      username: "vera",
    });

    expect(await data.users.get(TENANT, "auth0|v")).toMatchObject({
      email: "new@example.com",
      email_verified: false,
      phone_number: "+12125550002",
      phone_verified: false,
    });
  });

  it("keeps a new address verified when the file says so", async () => {
    const data = await setup();

    await upsert(data, {
      email: "new@example.com",
      email_verified: true,
      phone_number: "+12125550002",
      phone_verified: true,
      username: "vera",
    });

    expect(await data.users.get(TENANT, "auth0|v")).toMatchObject({
      email: "new@example.com",
      email_verified: true,
      phone_number: "+12125550002",
      phone_verified: true,
    });
  });

  it("doesn't put its address next to the flag of a concurrent change", async () => {
    const data = await setup({ email_verified: false, phone_verified: false });
    const theirs = {
      email: "other@example.com",
      email_verified: true,
      phone_number: "+12125550009",
      phone_verified: true,
    };
    const get = data.users.get;
    vi.spyOn(data.users, "get").mockImplementation(async (tenant, id) => {
      const user = await get(tenant, id);
      await data.users.update(tenant, "auth0|v", theirs);
      return user;
    });

    await upsert(data, {
      email: "v@example.com",
      phone_number: "+12125550001",
      name: "New Name",
    });

    vi.restoreAllMocks();
    expect(await data.users.get(TENANT, "auth0|v")).toMatchObject({
      ...theirs,
      name: "New Name",
    });
  });

  it("repeats an interrupted update without changing more", async () => {
    const data = await setup();
    const operationId = await stage(data, {
      email: "new@example.com",
      username: "vera",
      name: "New Name",
    });
    await interrupted(data, operationId);
    // The user confirms the new address before the next driver comes.
    await data.users.update(TENANT, "auth0|v", { email_verified: true });

    await advanceUsersImport(data, operationId);

    expect(await outcome(data, operationId)).toMatchObject({
      status: "updated",
      entity_id: "auth0|v",
    });
    await expectUserIntact(data);
    expect(await data.users.get(TENANT, "auth0|v")).toMatchObject({
      email: "new@example.com",
      email_verified: true,
      name: "New Name",
    });
  });

  it("repeats an interrupted insert as the same user", async () => {
    const data = await setup();
    const operationId = await stage(data, {
      email: "fresh@example.com",
      password_hash: HASH,
    });
    await interrupted(data, operationId);

    await advanceUsersImport(data, operationId);

    const userId = `auth0|${await deriveImportUserId(operationId, 0)}`;
    expect(await outcome(data, operationId)).toMatchObject({
      status: "inserted",
      entity_id: userId,
    });
    expect((await data.users.list(TENANT)).users).toHaveLength(2);
    expect(await data.passwords.get(TENANT, userId)).toBeTruthy();
    expect(await data.users.get(TENANT, userId)).toMatchObject({
      name: "fresh@example.com",
      email_verified: false,
    });
  });
});
