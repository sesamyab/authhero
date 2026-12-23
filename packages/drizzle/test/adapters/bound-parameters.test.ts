import { describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import type { TenantOperationRowInsert } from "@authhero/adapter-interfaces";
import { getTestServer } from "../helpers/test-server";

// The test server rejects statements with more than 100 bound parameters, as
// D1 does (see limitBoundParameters). Each case here would exceed that if the
// adapter put everything in one statement.

const TENANT = "t1";

async function setup() {
  const server = getTestServer();
  await server.data.tenants.create({ id: TENANT, friendly_name: "Tenant 1" });
  return server;
}

async function createOperation(data: ReturnType<typeof getTestServer>["data"]) {
  const operation = await data.tenantOperations!.create({
    tenant_id: TENANT,
    kind: "users_import",
    engine: "inline",
    initiated_by: "test",
  });
  return operation.id;
}

function stagedRows(
  operation_id: string,
  count: number,
): TenantOperationRowInsert[] {
  return Array.from({ length: count }, (_, seq) => ({
    operation_id,
    seq,
    payload: { seq },
    status: "pending",
  }));
}

async function createUsers(
  data: ReturnType<typeof getTestServer>["data"],
  count: number,
) {
  for (let i = 0; i < count; i++) {
    await data.users.create(TENANT, {
      user_id: `auth0|u${i}`,
      email: `u${i}@example.com`,
      email_verified: true,
      is_social: false,
      provider: "auth0",
      connection: "Username-Password-Authentication",
    });
  }
}

describe("D1's limit of 100 bound parameters per statement", () => {
  it("is enforced by the test server", async () => {
    const { db } = await setup();
    const select = (count: number) =>
      db.all(
        sql`select 1 where 1 in (${sql.join(
          Array.from({ length: count }, (_, i) => sql`${i}`),
          sql`, `,
        )})`,
      );
    expect(() => select(100)).not.toThrow();
    expect(() => select(101)).toThrow(/binds 101 parameters/);
  });

  it.each([10, 11, 1000])("stages %i operation rows", async (count) => {
    const { data } = await setup();
    const id = await createOperation(data);
    const rows = data.tenantOperationRows!;

    expect(await rows.createMany(stagedRows(id, count))).toBe(count);

    const pending = await rows.claimPending(id, count + 1);
    expect(pending.map((row) => row.seq)).toEqual(
      Array.from({ length: count }, (_, i) => i),
    );
    expect(pending[count - 1]?.payload).toEqual({ seq: count - 1 });
  });

  it("stages no rows when a later statement fails", async () => {
    const { data } = await setup();
    const id = await createOperation(data);
    const rows = stagedRows(id, 1000);
    // The last row repeats the first one's primary key.
    rows[999] = { ...rows[0]! };

    await expect(data.tenantOperationRows!.createMany(rows)).rejects.toThrow();
    expect((await data.tenantOperationRows!.countByStatus(id)).total).toBe(0);
  });

  it("stages rows in a single batch on D1", async () => {
    const { data, db } = await setup();
    const id = await createOperation(data);
    const batch = vi.fn(async (statements: Promise<unknown>[]) => {
      const results: unknown[] = [];
      for (const statement of statements) results.push(await statement);
      return results;
    });
    Object.assign(db, { batch });

    await data.tenantOperationRows!.createMany(stagedRows(id, 1000));
    expect(batch).toHaveBeenCalledTimes(1);
    expect((await data.tenantOperationRows!.countByStatus(id)).total).toBe(
      1000,
    );
  });

  it("lists a page of users, folds in and removes their linked accounts", async () => {
    const { data } = await setup();
    await createUsers(data, 120);
    const params = { page: 0, per_page: 120, include_totals: false };
    expect((await data.users.list(TENANT, params)).users).toHaveLength(120);

    for (let i = 1; i < 120; i++) {
      await data.users.update(TENANT, `auth0|u${i}`, {
        linked_to: "auth0|u0",
      });
    }
    const linked = await data.users.list(TENANT, params);
    expect(linked.users).toHaveLength(1);
    expect(linked.users[0]?.identities).toHaveLength(120);

    expect(await data.users.remove(TENANT, "auth0|u0")).toBe(true);
    expect(await data.users.get(TENANT, "auth0|u0")).toBeNull();
    expect(await data.users.get(TENANT, "auth0|u119")).toBeNull();
  });

  it("reads the connections of more than 100 users", async () => {
    const { data } = await setup();
    await createUsers(data, 120);
    const ids = Array.from({ length: 120 }, (_, i) => `auth0|u${i}`);

    const found = await data.users.getConnectionsByIds!(TENANT, [
      ...ids,
      "auth0|missing",
    ]);
    expect(found.map((user) => user.user_id).sort()).toEqual([...ids].sort());
  });

  it("reads the members of more than 100 groups", async () => {
    const { data } = await setup();
    await createUsers(data, 1);
    const userGroups = data.userGroups!;
    const first = await data.groups!.create(TENANT, { name: "First" });
    const last = await data.groups!.create(TENANT, { name: "Last" });
    await userGroups.assign(TENANT, first.id, ["auth0|u0"]);
    await userGroups.assign(TENANT, last.id, ["auth0|u0"]);
    // Far enough apart to need two statements.
    const unknown = Array.from({ length: 118 }, (_, i) => `grp_unknown${i}`);

    const memberships = await userGroups.listMembersOfGroups!(TENANT, [
      first.id,
      ...unknown,
      last.id,
    ]);
    expect(memberships.map((m) => m.group_id)).toEqual([first.id, last.id]);
  });

  it("lists more than 100 connections of a client in their order", async () => {
    const { data } = await setup();
    await data.clients.create(TENANT, { client_id: "app", name: "App" });
    const ids: string[] = [];
    for (let i = 0; i < 120; i++) {
      const connection = await data.connections.create(TENANT, {
        name: `c${i}`,
        strategy: "oidc",
        options: {},
      });
      ids.unshift(connection.id!);
    }
    await data.clientConnections.updateByClient(TENANT, "app", ids);
    const listed = await data.clientConnections.listByClient(TENANT, "app");
    expect(listed.map((c) => c.id)).toEqual(ids);
  });

  it("claims, reads and completes more than 100 outbox events", async () => {
    const { data } = await setup();
    const outbox = data.outbox!;
    const ids: string[] = [];
    for (let i = 0; i < 120; i++) {
      ids.push(
        await outbox.create(TENANT, {
          tenant_id: TENANT,
          event_type: "test",
          aggregate_type: "user",
          aggregate_id: `u${i}`,
          log_type: "s",
          actor: { type: "system" },
          request: { method: "GET", path: "/", ip: "127.0.0.1" },
          target: { type: "user", id: `u${i}` },
          hostname: "localhost",
          timestamp: new Date().toISOString(),
        }),
      );
    }
    const claimed = await outbox.claimEvents(ids, "worker", 60_000);
    expect(claimed.sort()).toEqual([...ids].sort());
    // Everything is leased, so a second worker gets nothing.
    expect(await outbox.claimEvents(ids, "other", 60_000)).toEqual([]);
    expect(await outbox.getByIds(ids)).toHaveLength(120);

    await outbox.markProcessed(ids);
    const events = await outbox.getByIds(ids);
    expect(events.every((event) => event.processed_at)).toBe(true);
  });
});
