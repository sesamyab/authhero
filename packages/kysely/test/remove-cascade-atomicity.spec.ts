import { describe, expect, it } from "vitest";
import { sql } from "kysely";
import { getTestServer } from "./helpers/test-server";

const TENANT = "tenantId";

async function setup() {
  const server = await getTestServer();
  const { data } = server;
  await data.tenants.create({
    id: TENANT,
    friendly_name: "Test Tenant",
    audience: "https://example.com",
    sender_email: "login@example.com",
    sender_name: "SenderName",
  });
  return server;
}

describe("kysely removal cascades", () => {
  it("keeps a tenant's group rows when the tenant delete fails", async () => {
    const { data, db } = await setup();
    const role = await data.roles.create(TENANT, { name: "Reader" });
    const group = await data.groups!.create(TENANT, { name: "Team" });
    await data.userGroups!.assign(TENANT, group.id, ["auth0|member"]);
    await data.groupRoles!.assign(TENANT, group.id, [role.id]);

    await sql`create trigger block_tenant_delete before delete on tenants
      begin select raise(abort, 'tenant delete blocked'); end`.execute(db);
    await expect(data.tenants.remove(TENANT)).rejects.toThrow(
      "tenant delete blocked",
    );
    await sql`drop trigger block_tenant_delete`.execute(db);

    expect(await data.tenants.get(TENANT)).not.toBeNull();
    expect(await data.groups!.get(TENANT, group.id)).not.toBeNull();
    const members = await data.userGroups!.listMembers(TENANT, group.id, {
      take: 10,
    });
    expect(members.members.map((m) => m.user_id)).toEqual(["auth0|member"]);
    const roles = await data.groupRoles!.listRoles(TENANT, group.id);
    expect(roles.roles.map((r) => r.id)).toEqual([role.id]);
  });

  it("keeps a user's memberships and linked identities when the user delete fails", async () => {
    const { data, db } = await setup();
    const newUser = (user_id: string, linked_to?: string) =>
      data.users.create(TENANT, {
        user_id,
        email: `${user_id.split("|")[1]}@example.com`,
        email_verified: true,
        provider: "auth0",
        connection: "Username-Password-Authentication",
        is_social: false,
        ...(linked_to ? { linked_to } : {}),
      });
    await newUser("auth0|primary");
    await newUser("auth0|linked", "auth0|primary");
    const group = await data.groups!.create(TENANT, { name: "Team" });
    await data.userGroups!.assign(TENANT, group.id, [
      "auth0|primary",
      "auth0|linked",
    ]);

    // Only the primary row's delete fails, after the cascade ran.
    await sql`create trigger block_user_delete before delete on users
      when old.user_id = 'auth0|primary'
      begin select raise(abort, 'user delete blocked'); end`.execute(db);
    await expect(data.users.remove(TENANT, "auth0|primary")).rejects.toThrow(
      "user delete blocked",
    );
    await sql`drop trigger block_user_delete`.execute(db);

    expect(await data.users.get(TENANT, "auth0|primary")).not.toBeNull();
    expect(await data.users.get(TENANT, "auth0|linked")).not.toBeNull();
    const members = await data.userGroups!.listMembers(TENANT, group.id, {
      take: 10,
    });
    expect(members.members.map((m) => m.user_id).sort()).toEqual([
      "auth0|linked",
      "auth0|primary",
    ]);
  });
});
