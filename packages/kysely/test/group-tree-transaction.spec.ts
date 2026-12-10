import { describe, expect, it } from "vitest";
import { sql } from "kysely";
import { getTestServer } from "./helpers/test-server";

const TENANT = "tenantId";

// A tree move or delete that fails inside a caller's transaction must leave
// the tree as it was, even when the caller catches the error and commits
// (#1883 phase 2, the same guarantee as the groups adapter's other writes).

async function setup() {
  const server = await getTestServer();
  await server.data.tenants.create({
    id: TENANT,
    friendly_name: "Test Tenant",
    audience: "https://example.com",
    sender_email: "login@example.com",
    sender_name: "SenderName",
  });
  const groups = server.data.groups;
  if (!groups?.setParent) throw new Error("kysely implements nested groups");
  const parent = await groups.create(TENANT, { name: "Parent" });
  const other = await groups.create(TENANT, { name: "Other" });
  const child = await groups.create(TENANT, { name: "Child" });
  await groups.setParent(TENANT, child.id, parent.id);
  return { ...server, parent: parent.id, other: other.id, child: child.id };
}

async function closureOf(
  db: Awaited<ReturnType<typeof getTestServer>>["db"],
  descendant: string,
) {
  const rows = await db
    .selectFrom("group_closure")
    .select(["ancestor_id", "depth"])
    .where("tenant_id", "=", TENANT)
    .where("descendant_id", "=", descendant)
    .orderBy("depth")
    .execute();
  return rows.map((row) => `${row.ancestor_id}@${row.depth}`);
}

describe("kysely group tree inside a caller's transaction", () => {
  it("rolls back a failed move", async () => {
    const { data, db, parent, other, child } = await setup();
    const before = await closureOf(db, child);
    expect(before).toEqual([`${child}@0`, `${parent}@1`]);

    // The parent_id update runs after the closure rows were rewritten.
    await sql`create trigger block_group_update before update on groups
      begin select raise(abort, 'group update blocked'); end`.execute(db);
    await data.transaction(async (trx) => {
      await expect(
        trx.groups!.setParent!(TENANT, child, other),
      ).rejects.toThrow("group update blocked");
    });
    await sql`drop trigger block_group_update`.execute(db);

    expect(await closureOf(db, child)).toEqual(before);
    expect((await data.groups!.get(TENANT, child))?.parent_id).toBe(parent);
  });

  it("rolls back a failed recursive delete", async () => {
    const { data, db, parent, child } = await setup();
    await data.userGroups!.assign(TENANT, child, ["auth0|member"]);

    // The closure rows go last, after memberships, roles and groups.
    await sql`create trigger block_closure_delete before delete on group_closure
      begin select raise(abort, 'closure delete blocked'); end`.execute(db);
    await data.transaction(async (trx) => {
      await expect(
        trx.groups!.remove(TENANT, parent, { recursive: true }),
      ).rejects.toThrow("closure delete blocked");
    });
    await sql`drop trigger block_closure_delete`.execute(db);

    expect(await data.groups!.get(TENANT, parent)).not.toBeNull();
    expect(await data.groups!.get(TENANT, child)).not.toBeNull();
    const members = await data.userGroups!.listMembers(TENANT, child, {
      take: 10,
    });
    expect(members.members.map((m) => m.user_id)).toEqual(["auth0|member"]);
  });
});
