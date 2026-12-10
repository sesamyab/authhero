import { describe, expect, it } from "vitest";
import { sql } from "kysely";
import { getTestServer } from "./helpers/test-server";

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

    // The group delete fails after the membership and role deletes ran; like
    // a MySQL lock wait timeout, only the failing statement is undone.
    await sql`create trigger block_group_delete before delete on groups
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
});
