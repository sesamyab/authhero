import { describe, expect, it } from "vitest";
import {
  DeleteQueryNode,
  DummyDriver,
  InsertQueryNode,
  Kysely,
  MysqlAdapter,
  MysqlIntrospector,
  MysqlQueryCompiler,
  type QueryId,
  SelectQueryNode,
  TableNode,
  sql,
} from "kysely";
import { getTestServer } from "./helpers/test-server";
import createAdapters from "../src";
import { Database } from "../src/db";

const TENANT = "tenantId";

describe("kysely groups inside a caller's transaction", () => {
  it("rolls back a failed removal even when the caller catches the error", async () => {
    const { data, db } = await getTestServer();
    await data.tenants.create({
      id: TENANT,
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });
    const role = await data.roles.create(TENANT, { name: "Reader" });
    const group = await data.groups!.create(TENANT, { name: "Team" });
    await data.userGroups!.assign(TENANT, group.id, ["auth0|member"]);
    await data.groupRoles!.assign(TENANT, group.id, [role.id]);

    // The role delete fails after the group and membership deletes ran; like
    // a MySQL lock wait timeout, only the failing statement is undone.
    await sql`create trigger block_group_delete before delete on group_roles
      begin select raise(abort, 'group delete blocked'); end`.execute(db);

    await data.transaction(async (trx) => {
      await expect(trx.groups!.remove(TENANT, group.id)).rejects.toThrow(
        "group delete blocked",
      );
      // The caller carries on and its transaction commits.
    });
    await sql`drop trigger block_group_delete`.execute(db);

    expect(await data.groups!.get(TENANT, group.id)).not.toBeNull();
    const members = await data.userGroups!.listMembers(TENANT, group.id, {
      take: 10,
    });
    expect(members.members.map((m) => m.user_id)).toEqual(["auth0|member"]);
    const roles = await data.groupRoles!.listRoles(TENANT, group.id);
    expect(roles.roles.map((r) => r.id)).toEqual([role.id]);
  });

  it("runs concurrent group writes in one transaction one savepoint at a time", async () => {
    const { data, db } = await getTestServer();
    await data.tenants.create({
      id: TENANT,
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });
    const blocked = await data.groups!.create(TENANT, { name: "Blocked" });
    const other = await data.groups!.create(TENANT, { name: "Other" });
    await data.userGroups!.assign(TENANT, blocked.id, ["auth0|kept"]);

    const role = await data.roles.create(TENANT, { name: "Reader" });
    await data.groupRoles!.assign(TENANT, blocked.id, [role.id]);
    // The removal fails on its last statement, after the group delete.
    await sql`create trigger block_group_delete before delete on group_roles
      when old.group_id = ${sql.lit(blocked.id)}
      begin select raise(abort, 'group delete blocked'); end`.execute(db);

    let results: PromiseSettledResult<boolean>[] = [];
    await data.transaction(async (trx) => {
      // Not awaited one by one: both writes are in flight together.
      results = await Promise.allSettled([
        trx.groups!.remove(TENANT, blocked.id),
        trx.userGroups!.assign(TENANT, other.id, ["auth0|added"]),
      ]);
    });
    await sql`drop trigger block_group_delete`.execute(db);

    expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled"]);
    // The failed removal is undone and the concurrent write is kept.
    const kept = await data.userGroups!.listMembers(TENANT, blocked.id, {
      take: 10,
    });
    expect(kept.members.map((m) => m.user_id)).toEqual(["auth0|kept"]);
    expect(await data.groups!.get(TENANT, blocked.id)).not.toBeNull();
    const added = await data.userGroups!.listMembers(TENANT, other.id, {
      take: 10,
    });
    expect(added.members.map((m) => m.user_id)).toEqual(["auth0|added"]);
  });

  it("keeps direct group writes that ran alongside a failed removal", async () => {
    const { data, db } = await getTestServer();
    await data.tenants.create({
      id: TENANT,
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });
    const blocked = await data.groups!.create(TENANT, { name: "Blocked" });
    const other = await data.groups!.create(TENANT, { name: "Other" });
    await data.userGroups!.assign(TENANT, blocked.id, ["auth0|kept"]);

    const role = await data.roles.create(TENANT, { name: "Reader" });
    await data.groupRoles!.assign(TENANT, blocked.id, [role.id]);
    // The removal fails on its last statement, after the group delete.
    await sql`create trigger block_group_delete before delete on group_roles
      when old.group_id = ${sql.lit(blocked.id)}
      begin select raise(abort, 'group delete blocked'); end`.execute(db);

    // Opens once the removal issues its first delete, i.e. inside its
    // savepoint, so the direct writes start while it is still open.
    let insideRemoval: () => void = () => {};
    const removalStarted = new Promise<void>((resolve) => {
      insideRemoval = resolve;
    });
    const hooked = createAdapters(
      db.withPlugin({
        transformQuery(args) {
          if (args.node.kind === "DeleteQueryNode") insideRemoval();
          return args.node;
        },
        async transformResult(args) {
          return args.result;
        },
      }),
    );

    let statuses: string[] = [];
    let createdId = "";
    await hooked.transaction(async (trx) => {
      const removal = trx.groups!.remove(TENANT, blocked.id);
      await removalStarted;
      const results = await Promise.allSettled([
        removal,
        trx.groups!.update(TENANT, other.id, { name: "Renamed" }),
        trx.groups!.create(TENANT, { name: "Created" }).then((g) => {
          createdId = g.id;
        }),
      ]);
      statuses = results.map((r) => r.status);
    });
    await sql`drop trigger block_group_delete`.execute(db);

    expect(statuses).toEqual(["rejected", "fulfilled", "fulfilled"]);
    // The update and create the caller saw succeed are committed.
    expect((await data.groups!.get(TENANT, other.id))?.name).toBe("Renamed");
    expect(await data.groups!.get(TENANT, createdId)).not.toBeNull();
    const kept = await data.userGroups!.listMembers(TENANT, blocked.id, {
      take: 10,
    });
    expect(kept.members.map((m) => m.user_id)).toEqual(["auth0|kept"]);
    expect(await data.groups!.get(TENANT, blocked.id)).not.toBeNull();
  });

  it("locks the group row before its memberships when removing it", async () => {
    const { db } = await getTestServer();
    const deleted: string[] = [];
    const data = createAdapters(
      db.withPlugin({
        transformQuery(args) {
          if (DeleteQueryNode.is(args.node)) {
            const from = args.node.from.froms[0];
            if (from && TableNode.is(from)) {
              deleted.push(from.table.identifier.name);
            }
          }
          return args.node;
        },
        async transformResult(args) {
          return args.result;
        },
      }),
    );
    await data.tenants.create({
      id: TENANT,
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });
    const group = await data.groups!.create(TENANT, { name: "Team" });
    deleted.length = 0;
    await data.groups!.remove(TENANT, group.id);
    // Same order as updateWithMembers (group first), so the two cannot
    // deadlock on MySQL.
    expect(deleted[0]).toBe("groups");
  });
});

describe("kysely group assignments under a stale snapshot", () => {
  it("adds a member and a role that a stale read still shows", async () => {
    const { db } = await getTestServer();
    // Under MySQL REPEATABLE READ a plain read sees the transaction's
    // snapshot, which can still hold a row another transaction has since
    // deleted. Here every read of the link tables reports such a row.
    let stale = false;
    const staleReads = new Set<string>();
    const data = createAdapters(
      db.withPlugin({
        transformQuery(args) {
          if (stale && SelectQueryNode.is(args.node)) {
            const from = args.node.from?.froms[0];
            if (
              from &&
              TableNode.is(from) &&
              ["user_groups", "group_roles"].includes(
                from.table.identifier.name,
              )
            ) {
              staleReads.add(args.queryId.queryId);
            }
          }
          return args.node;
        },
        async transformResult(args: {
          queryId: QueryId;
          result: { rows: Record<string, unknown>[] };
        }) {
          if (!staleReads.has(args.queryId.queryId)) return args.result;
          return {
            ...args.result,
            rows: [{ user_id: "auth0|readded", role_id: role.id }],
          };
        },
      }),
    );
    await data.tenants.create({
      id: TENANT,
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });
    const role = await data.roles.create(TENANT, { name: "Reader" });
    const group = await data.groups!.create(TENANT, { name: "Team" });

    stale = true;
    await data.userGroups!.assign(TENANT, group.id, ["auth0|readded"]);
    await data.groupRoles!.assign(TENANT, group.id, [role.id]);
    stale = false;

    const members = await data.userGroups!.listMembers(TENANT, group.id, {
      take: 10,
    });
    expect(members.members.map((m) => m.user_id)).toEqual(["auth0|readded"]);
    const roles = await data.groupRoles!.listRoles(TENANT, group.id);
    expect(roles.roles.map((r) => r.id)).toEqual([role.id]);
  });
});

describe("kysely group assignment retries", () => {
  it("re-assigns existing members and roles in one insert per chunk", async () => {
    const { db } = await getTestServer();
    const inserts: string[] = [];
    const data = createAdapters(
      db.withPlugin({
        transformQuery(args) {
          if (InsertQueryNode.is(args.node)) {
            inserts.push(args.node.into?.table.identifier.name ?? "");
          }
          return args.node;
        },
        async transformResult(args) {
          return args.result;
        },
      }),
    );
    await data.tenants.create({
      id: TENANT,
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });
    const group = await data.groups!.create(TENANT, { name: "Team" });
    const roleIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      roleIds.push((await data.roles.create(TENANT, { name: `R${i}` })).id);
    }
    const userIds = Array.from({ length: 250 }, (_, i) => `auth0|u${i}`);
    await data.userGroups!.assign(TENANT, group.id, userIds.slice(0, 200));
    await data.groupRoles!.assign(TENANT, group.id, roleIds.slice(0, 2));
    const before = await db
      .selectFrom("user_groups")
      .select(["user_id", "created_at"])
      .where("group_id", "=", group.id)
      .orderBy("user_id")
      .execute();

    await new Promise((resolve) => setTimeout(resolve, 5));
    inserts.length = 0;
    // A retry that repeats existing rows alongside new ones.
    await data.userGroups!.assign(TENANT, group.id, userIds);
    await data.groupRoles!.assign(TENANT, group.id, roleIds);

    // 250 members in chunks of 100, and one chunk of roles: no row-by-row
    // fallback for the rows that already exist.
    expect(inserts.filter((t) => t === "user_groups")).toHaveLength(3);
    expect(inserts.filter((t) => t === "group_roles")).toHaveLength(1);
    const after = await db
      .selectFrom("user_groups")
      .select(["user_id", "created_at"])
      .where("group_id", "=", group.id)
      .execute();
    expect(after).toHaveLength(250);
    const created = new Map(after.map((row) => [row.user_id, row.created_at]));
    for (const row of before) {
      expect(created.get(row.user_id)).toBe(row.created_at);
    }
    const roles = await data.groupRoles!.listRoles(TENANT, group.id);
    expect(roles.roles.map((r) => r.id).sort()).toEqual([...roleIds].sort());
  });

  it("skips only duplicate keys on MySQL and keeps their created_at", async () => {
    const statements: string[] = [];
    const db = new Kysely<Database>({
      dialect: {
        createAdapter: () => new MysqlAdapter(),
        createDriver: () => new DummyDriver(),
        createIntrospector: (k) => new MysqlIntrospector(k),
        createQueryCompiler: () => new MysqlQueryCompiler(),
      },
      log: (event) => {
        statements.push(event.query.sql);
      },
    });
    const data = createAdapters(db);
    await data.userGroups!.assign(TENANT, "grp_1", ["auth0|a", "auth0|b"]);
    await data.groupRoles!.assign(TENANT, "grp_1", ["rol_1"]);

    const inserts = statements.filter((s) => s.startsWith("insert"));
    expect(inserts).toHaveLength(2);
    expect(inserts[0]).toContain("insert into `user_groups`");
    expect(inserts[0]).toContain(
      "on duplicate key update `created_at` = `user_groups`.`created_at`",
    );
    expect(inserts[1]).toContain("insert into `group_roles`");
    expect(inserts[1]).toContain(
      "on duplicate key update `created_at` = `group_roles`.`created_at`",
    );
    expect(inserts.join("\n")).not.toContain("insert ignore");
  });
});
