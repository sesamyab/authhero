/**
 * Shared conformance suite for the user-group adapters (#1883): `groups`,
 * `userGroups` and `groupRoles`. Each adapter package that implements them
 * runs this from its own test directory:
 *
 *   defineGroupsConformance({ describe, it, expect, name, setup });
 *
 * The test functions are injected so this file needs no test-runner
 * dependency. It lives outside `src/` and is not part of the published bundle.
 */
import type {
  DataAdapters,
  GroupRolesAdapter,
  GroupsAdapter,
  UserGroupsAdapter,
} from "../src";
import { GROUP_ID_PATTERN } from "../src";

export interface GroupsConformanceOptions {
  describe: (name: string, fn: () => void) => void;
  it: (name: string, fn: () => Promise<void>) => void;
  expect: (actual: unknown) => any;
  /** Adapter name, used in the suite title. */
  name: string;
  /** Returns a fresh, empty data layer with `tenantId` already created. */
  setup: () => Promise<{ data: DataAdapters; tenantId: string }>;
}

interface GroupAdapters {
  groups: GroupsAdapter;
  userGroups: UserGroupsAdapter;
  groupRoles: GroupRolesAdapter;
}

function groupAdapters(data: DataAdapters): GroupAdapters {
  const { groups, userGroups, groupRoles } = data;
  if (!groups || !userGroups || !groupRoles) {
    throw new Error("groups, userGroups and groupRoles must all be set");
  }
  return { groups, userGroups, groupRoles };
}

async function expectStatus(promise: Promise<unknown>, status: number) {
  try {
    await promise;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      error.status === status
    ) {
      return;
    }
    throw error;
  }
  throw new Error(`expected a ${status} error`);
}

const sorted = (values: string[]) => [...values].sort();

function effective(userGroups: UserGroupsAdapter) {
  const roles = userGroups.listEffectiveRoles?.bind(userGroups);
  const permissions = userGroups.listEffectivePermissions?.bind(userGroups);
  if (!roles || !permissions) {
    throw new Error(
      "userGroups.listEffectiveRoles and listEffectivePermissions must be set",
    );
  }
  return { roles, permissions };
}

export function defineGroupsConformance(options: GroupsConformanceOptions) {
  const { describe, it, expect, name, setup } = options;

  async function init() {
    const { data, tenantId } = await setup();
    return { data, tenantId, ...groupAdapters(data) };
  }

  describe(`groups conformance (${name})`, () => {
    it("creates a tenant group with a grp_ id and reads it back", async () => {
      const { groups, tenantId } = await init();
      const created = await groups.create(tenantId, {
        name: "Engineering",
        description: "All engineers",
        metadata: { cost_center: "42" },
      });

      expect(created.id).toMatch(GROUP_ID_PATTERN);
      expect(created.type).toBe("tenant");
      expect(created.connection_id).toBeUndefined();
      expect(created.created_at).toBeTruthy();

      const fetched = await groups.get(tenantId, created.id);
      expect(fetched).toEqual(created);
      expect(await groups.get(tenantId, "grp_doesnotexist12345")).toBeNull();
    });

    it("keeps names unique per connection", async () => {
      const { groups, tenantId } = await init();
      await groups.create(tenantId, { name: "Sales" });
      await expectStatus(groups.create(tenantId, { name: "Sales" }), 409);

      // The same name under a connection is a different group.
      const scim = await groups.create(tenantId, {
        name: "Sales",
        type: "connection",
        connection_id: "con_okta",
        external_id: "okta-sales",
      });
      expect(scim.connection_id).toBe("con_okta");
      expect(scim.external_id).toBe("okta-sales");

      await expectStatus(
        groups.create(tenantId, {
          name: "Sales EMEA",
          type: "connection",
          connection_id: "con_okta",
          external_id: "okta-sales",
        }),
        409,
      );
    });

    it("compares names and external ids exactly", async () => {
      const { groups, tenantId } = await init();
      const upper = await groups.create(tenantId, {
        name: "Engineering",
        type: "connection",
        connection_id: "con_okta",
        external_id: "GRP-ABC",
      });
      // Differing only by case is a different group, not a conflict.
      const lower = await groups.create(tenantId, {
        name: "engineering",
        type: "connection",
        connection_id: "con_okta",
        external_id: "grp-abc",
      });
      expect(lower.id).not.toBe(upper.id);

      const byUpperId = await groups.list(tenantId, {
        connection_id: "con_okta",
        external_id: "GRP-ABC",
      });
      expect(byUpperId.groups.map((g) => g.id)).toEqual([upper.id]);
      const byLowerName = await groups.list(tenantId, {
        connection_id: "con_okta",
        name: "engineering",
      });
      expect(byLowerName.groups.map((g) => g.id)).toEqual([lower.id]);

      await expectStatus(
        groups.create(tenantId, {
          name: "Engineering 2",
          type: "connection",
          connection_id: "con_okta",
          external_id: "GRP-ABC",
        }),
        409,
      );
    });

    it("requires a connection_id exactly for connection groups", async () => {
      const { groups, tenantId } = await init();
      // A tenant group (the default type) cannot name a connection.
      await expectStatus(
        groups.create(tenantId, { name: "Ops", connection_id: "con_okta" }),
        400,
      );
      await expectStatus(
        groups.create(tenantId, { name: "Ops", type: "connection" }),
        400,
      );
      const ops = await groups.create(tenantId, { name: "Ops" });
      expect(ops.type).toBe("tenant");
    });

    it("stores and finds a synced group's name of 150 characters", async () => {
      const { groups, tenantId } = await init();
      // Directory sync allows longer names than the Management API does.
      const start = "Försäljning 営業 ";
      const name = start + "Å".repeat(150 - start.length);
      const group = await groups.create(tenantId, {
        name,
        type: "connection",
        connection_id: "con_google",
      });
      expect((await groups.get(tenantId, group.id))?.name).toBe(name);
      const { groups: found } = await groups.list(tenantId, { name });
      expect(found.map((g) => g.id)).toEqual([group.id]);
    });

    it("treats trailing spaces as part of names and external ids", async () => {
      const { groups, tenantId } = await init();
      const plain = await groups.create(tenantId, {
        name: "Eng",
        type: "connection",
        connection_id: "con_okta",
        external_id: "ext",
      });
      const spaced = await groups.create(tenantId, {
        name: "Eng ",
        type: "connection",
        connection_id: "con_okta",
        external_id: "ext ",
      });
      expect(spaced.id).not.toBe(plain.id);
      const byName = await groups.list(tenantId, {
        connection_id: "con_okta",
        name: "Eng ",
      });
      expect(byName.groups.map((g) => g.id)).toEqual([spaced.id]);
      const byExternalId = await groups.list(tenantId, {
        connection_id: "con_okta",
        external_id: "ext",
      });
      expect(byExternalId.groups.map((g) => g.id)).toEqual([plain.id]);
    });

    it("stores long member ids and large metadata intact", async () => {
      const { groups, userGroups, tenantId } = await init();
      const metadata = { note: "x".repeat(5000) };
      const group = await groups.create(tenantId, { name: "Big", metadata });
      expect((await groups.get(tenantId, group.id))?.metadata).toEqual(
        metadata,
      );

      const longId = `auth0|${"a".repeat(240)}`;
      await userGroups.assign(tenantId, group.id, [longId]);
      const { members } = await userGroups.listMembers(tenantId, group.id, {
        take: 10,
      });
      expect(members.map((m) => m.user_id)).toEqual([longId]);
    });

    it("writes groups, members and roles inside a transaction", async () => {
      const { data, tenantId } = await init();
      const role = await data.roles.create(tenantId, { name: "trx-role" });
      const groupId = await data.transaction(async (trx) => {
        const adapters = groupAdapters(trx);
        const group = await adapters.groups.create(tenantId, {
          name: "In trx",
        });
        await adapters.userGroups.assign(tenantId, group.id, ["auth0|a"]);
        await adapters.userGroups.remove(tenantId, group.id, ["auth0|b"]);
        await adapters.groupRoles.assign(tenantId, group.id, [role.id]);
        await adapters.groupRoles.remove(tenantId, group.id, ["rol_none"]);
        return group.id;
      });
      const { groups, userGroups, groupRoles } = groupAdapters(data);
      const { members } = await userGroups.listMembers(tenantId, groupId, {
        take: 10,
      });
      expect(members.map((m) => m.user_id)).toEqual(["auth0|a"]);
      const { roles } = await groupRoles.listRoles(tenantId, groupId, {
        take: 10,
      });
      expect(roles.map((r) => r.id)).toEqual([role.id]);

      await data.transaction(async (trx) => {
        await groupAdapters(trx).groups.remove(tenantId, groupId);
      });
      expect(await groups.get(tenantId, groupId)).toBeNull();
    });

    it("ignores role assignments written after the group was removed", async () => {
      const { data, groups, groupRoles, tenantId } = await init();
      const role = await data.roles.create(tenantId, { name: "late" });
      const group = await groups.create(tenantId, { name: "Gone" });
      await groups.remove(tenantId, group.id);
      await groupRoles.assign(tenantId, group.id, [role.id]);

      const { roles } = await groupRoles.listRoles(tenantId, group.id, {
        take: 10,
      });
      expect(roles).toEqual([]);
    });

    it("keeps mixed-case group ids distinct and in byte order", async () => {
      const { groups, tenantId } = await init();
      const ids = [
        "grp_azzzzzzzzzzzzzz",
        "grp_Zzzzzzzzzzzzzzz",
        "grp_Azzzzzzzzzzzzzz",
      ];
      for (const [i, id] of ids.entries()) {
        await groups.create(tenantId, { id, name: `mixed-${i}` });
      }
      const seen: string[] = [];
      let from: string | undefined;
      for (let page = 0; page < 10; page++) {
        const result = await groups.list(tenantId, { take: 1, from });
        seen.push(...result.groups.map((g) => g.id));
        if (!result.next) break;
        from = result.next;
      }
      // Byte order: uppercase before lowercase, as a JavaScript sort.
      expect(seen).toEqual([...ids].sort());
    });

    it("searches for wildcard characters literally", async () => {
      const { groups, tenantId } = await init();
      for (const name of ["Engineering", "100% Ops", "a_b", "axb", "Hi!"]) {
        await groups.create(tenantId, { name });
      }
      const names = async (search: string) =>
        (await groups.list(tenantId, { search })).groups
          .map((g) => g.name)
          .sort();
      expect(await names("%")).toEqual(["100% Ops"]);
      expect(await names("_")).toEqual(["a_b"]);
      expect(await names("a_b")).toEqual(["a_b"]);
      expect(await names("!")).toEqual(["Hi!"]);
      expect(await names("OPS")).toEqual(["100% Ops"]);
    });

    it("searches with a term longer than 50 bytes", async () => {
      const { groups, tenantId } = await init();
      const name = `Department of ${"Very ".repeat(10)}Long Names`;
      await groups.create(tenantId, { name });
      await groups.create(tenantId, { name: "Other" });
      const result = await groups.list(tenantId, {
        search: name.slice(2).toUpperCase(),
      });
      expect(result.groups.map((g) => g.name)).toEqual([name]);
    });

    it("lists with filters, offset and checkpoint pagination", async () => {
      const { groups, tenantId } = await init();
      for (let i = 0; i < 5; i++) {
        await groups.create(tenantId, { name: `Team ${i}` });
      }
      await groups.create(tenantId, {
        name: "Okta Admins",
        type: "connection",
        connection_id: "con_okta",
        external_id: "ext-admins",
      });

      const all = await groups.list(tenantId, { include_totals: true });
      expect(all.total).toBe(6);
      expect(all.groups).toHaveLength(6);

      const byConnection = await groups.list(tenantId, {
        connection_id: "con_okta",
      });
      expect(byConnection.groups.map((g) => g.name)).toEqual(["Okta Admins"]);

      const byName = await groups.list(tenantId, { name: "Team 3" });
      expect(byName.groups.map((g) => g.name)).toEqual(["Team 3"]);

      const byExternal = await groups.list(tenantId, {
        external_id: "ext-admins",
      });
      expect(byExternal.groups).toHaveLength(1);

      const searched = await groups.list(tenantId, { search: "admin" });
      expect(searched.groups.map((g) => g.name)).toEqual(["Okta Admins"]);

      const page = await groups.list(tenantId, { page: 1, per_page: 4 });
      expect(page.groups).toHaveLength(2);

      const seen: string[] = [];
      let from: string | undefined;
      for (let pages = 0; pages < 10; pages++) {
        const res = await groups.list(tenantId, { take: 2, from });
        seen.push(...res.groups.map((g) => g.id));
        if (!res.next) break;
        from = res.next;
      }
      expect(seen).toHaveLength(6);
      expect(seen).toEqual(sorted(seen));
    });

    it("updates a group and reports missing ones", async () => {
      const { groups, tenantId } = await init();
      const group = await groups.create(tenantId, { name: "Ops" });
      await groups.create(tenantId, { name: "Taken" });

      expect(
        await groups.update(tenantId, group.id, {
          name: "Operations",
          description: "Runs things",
          metadata: { tier: "1" },
        }),
      ).toBe(true);
      const updated = await groups.get(tenantId, group.id);
      expect(updated?.name).toBe("Operations");
      expect(updated?.description).toBe("Runs things");
      expect(updated?.metadata).toEqual({ tier: "1" });

      await expectStatus(
        groups.update(tenantId, group.id, { name: "Taken" }),
        409,
      );
      expect(
        await groups.update(tenantId, "grp_doesnotexist12345", { name: "x" }),
      ).toBe(false);
    });

    it("manages members idempotently and lists them both ways", async () => {
      const { groups, userGroups, tenantId } = await init();
      const a = await groups.create(tenantId, { name: "A" });
      const b = await groups.create(tenantId, { name: "B" });

      await userGroups.assign(tenantId, a.id, ["u3", "u1", "u2"]);
      await userGroups.assign(tenantId, a.id, ["u1", "u4"]);
      await userGroups.assign(tenantId, b.id, ["u1"]);

      const members = await userGroups.listMembers(tenantId, a.id);
      expect(members.members.map((m) => m.user_id)).toEqual([
        "u1",
        "u2",
        "u3",
        "u4",
      ]);
      expect(members.total).toBe(4);
      expect(members.members[0]?.created_at).toBeTruthy();

      const firstPage = await userGroups.listMembers(tenantId, a.id, {
        take: 3,
      });
      expect(firstPage.members).toHaveLength(3);
      const secondPage = await userGroups.listMembers(tenantId, a.id, {
        take: 3,
        from: firstPage.next,
      });
      expect(secondPage.members.map((m) => m.user_id)).toEqual(["u4"]);
      expect(secondPage.next).toBeUndefined();

      const u1Groups = await userGroups.listGroups(tenantId, "u1");
      expect(sorted(u1Groups.groups.map((g) => g.id))).toEqual(
        sorted([a.id, b.id]),
      );
      expect(u1Groups.groups[0]?.membership_created_at).toBeTruthy();

      await userGroups.remove(tenantId, a.id, ["u2", "not-a-member"]);
      const after = await userGroups.listMembers(tenantId, a.id);
      expect(after.members.map((m) => m.user_id)).toEqual(["u1", "u3", "u4"]);
    });

    it("writes large membership lists in one call", async () => {
      const { groups, userGroups, tenantId } = await init();
      const group = await groups.create(tenantId, { name: "Everyone" });
      const ids = Array.from(
        { length: 250 },
        (_, i) => `user-${i.toString().padStart(3, "0")}`,
      );
      await userGroups.assign(tenantId, group.id, ids);
      expect(
        (await userGroups.listMembers(tenantId, group.id, { per_page: 1 }))
          .total,
      ).toBe(250);
      await userGroups.remove(tenantId, group.id, ids.slice(0, 200));
      expect(
        (await userGroups.listMembers(tenantId, group.id, { per_page: 1 }))
          .total,
      ).toBe(50);
    });

    it("assigns roles per scope and lists them with the scope rule", async () => {
      const { data, groups, groupRoles, tenantId } = await init();
      await data.organizations.create(tenantId, { id: "org_a", name: "a" });
      const group = await groups.create(tenantId, { name: "Support" });
      const tenantRole = await data.roles.create(tenantId, { name: "viewer" });
      const orgRole = await data.roles.create(tenantId, { name: "editor" });

      await groupRoles.assign(tenantId, group.id, [tenantRole.id]);
      await groupRoles.assign(tenantId, group.id, [tenantRole.id]);
      await groupRoles.assign(tenantId, group.id, [orgRole.id], "org_a");

      const ids = async (org?: string) =>
        sorted(
          (await groupRoles.listRoles(tenantId, group.id, {}, org)).roles.map(
            (r) => r.id,
          ),
        );
      expect(await ids(undefined)).toEqual(sorted([tenantRole.id, orgRole.id]));
      expect(await ids("")).toEqual([tenantRole.id]);
      expect(await ids("org_a")).toEqual([orgRole.id]);
      expect(await ids("org_other")).toEqual([]);

      const roleGroups = await groupRoles.listGroups(
        tenantId,
        orgRole.id,
        {},
        "org_a",
      );
      expect(roleGroups.groups.map((g) => g.id)).toEqual([group.id]);
      expect(
        (await groupRoles.listGroups(tenantId, orgRole.id, {}, "")).groups,
      ).toEqual([]);

      const orgGroups = await groupRoles.listOrganizationGroups(
        tenantId,
        "org_a",
      );
      expect(orgGroups.groups.map((g) => g.id)).toEqual([group.id]);

      await groupRoles.remove(tenantId, group.id, [orgRole.id], "org_a");
      expect(await ids(undefined)).toEqual([tenantRole.id]);
    });

    it("skips role assignments of deleted roles", async () => {
      const { data, groups, groupRoles, tenantId } = await init();
      const group = await groups.create(tenantId, { name: "G" });
      const role = await data.roles.create(tenantId, { name: "gone" });
      await groupRoles.assign(tenantId, group.id, [role.id]);
      await data.roles.remove(tenantId, role.id);

      const listed = await groupRoles.listRoles(tenantId, group.id);
      expect(listed.roles).toEqual([]);
    });

    it("pages a group's roles", async () => {
      const { data, groups, groupRoles, tenantId } = await init();
      const group = await groups.create(tenantId, { name: "G" });
      const roleIds: string[] = [];
      for (let i = 0; i < 5; i++) {
        roleIds.push((await data.roles.create(tenantId, { name: `r${i}` })).id);
      }
      await groupRoles.assign(tenantId, group.id, roleIds);

      const seen: string[] = [];
      let from: string | undefined;
      for (let pages = 0; pages < 10; pages++) {
        const res = await groupRoles.listRoles(tenantId, group.id, {
          take: 2,
          from,
        });
        seen.push(...res.roles.map((r) => r.id));
        if (!res.next) break;
        from = res.next;
      }
      expect(seen).toEqual(sorted(roleIds));
    });

    it("creates a group with its members in one atomic write", async () => {
      const { groups, userGroups, tenantId } = await init();
      const created = await groups.createWithMembers(
        tenantId,
        { name: "Seeded" },
        ["auth0|a", "auth0|b", "auth0|a"],
      );
      const members = await userGroups.listMembers(tenantId, created.id, {
        take: 10,
      });
      expect(sorted(members.members.map((m) => m.user_id))).toEqual([
        "auth0|a",
        "auth0|b",
      ]);

      // A name conflict stores neither the group nor its members.
      const id = "grp_cnfctngseedgrpx";
      await expectStatus(
        groups.createWithMembers(tenantId, { id, name: "Seeded" }, ["auth0|c"]),
        409,
      );
      expect(await groups.get(tenantId, id)).toBeNull();
      const stray = await userGroups.listMembers(tenantId, id, { take: 10 });
      expect(stray.members).toEqual([]);
    });

    it("updates a group and its members in one atomic write", async () => {
      const { groups, userGroups, tenantId } = await init();
      const group = await groups.create(tenantId, { name: "Before" });
      await groups.create(tenantId, { name: "Taken" });
      await userGroups.assign(tenantId, group.id, ["auth0|old", "auth0|kept"]);
      const memberIds = async (id: string) =>
        sorted(
          (
            await userGroups.listMembers(tenantId, id, { take: 10 })
          ).members.map((m) => m.user_id),
        );

      expect(
        await groups.updateWithMembers(
          tenantId,
          group.id,
          { name: "After" },
          { remove: ["auth0|old"], add: ["auth0|new", "auth0|kept"] },
        ),
      ).toBe(true);
      expect((await groups.get(tenantId, group.id))?.name).toBe("After");
      expect(await memberIds(group.id)).toEqual(["auth0|kept", "auth0|new"]);

      // A rename conflict undoes the member changes written with it.
      await expectStatus(
        groups.updateWithMembers(
          tenantId,
          group.id,
          { name: "Taken" },
          { remove: ["auth0|kept"], add: ["auth0|other"] },
        ),
        409,
      );
      expect((await groups.get(tenantId, group.id))?.name).toBe("After");
      expect(await memberIds(group.id)).toEqual(["auth0|kept", "auth0|new"]);

      // A missing group writes nothing.
      const missing = "grp_missinggroupxxxxxx";
      expect(
        await groups.updateWithMembers(
          tenantId,
          missing,
          {},
          { add: ["auth0|x"] },
        ),
      ).toBe(false);
      expect(await memberIds(missing)).toEqual([]);
    });

    it("writes only while the group matches the write condition", async () => {
      const { groups, userGroups, tenantId } = await init();
      const group = await groups.create(tenantId, { name: "Seen" });
      await userGroups.assign(tenantId, group.id, ["auth0|kept"]);
      const memberIds = async () =>
        sorted(
          (
            await userGroups.listMembers(tenantId, group.id, { take: 10 })
          ).members.map((m) => m.user_id),
        );

      // The group was renamed since the caller read it: nothing is written.
      const stale = { name: "Old name" };
      expect(
        await groups.update(tenantId, group.id, { name: "Mine" }, stale),
      ).toBe(false);
      expect(
        await groups.updateWithMembers(
          tenantId,
          group.id,
          { name: "Mine" },
          { remove: ["auth0|kept"], add: ["auth0|new"] },
          stale,
        ),
      ).toBe(false);
      expect((await groups.get(tenantId, group.id))?.name).toBe("Seen");
      expect(await memberIds()).toEqual(["auth0|kept"]);
      // An external id the group does not have does not match either.
      expect(
        await groups.update(
          tenantId,
          group.id,
          { name: "Mine" },
          { name: "Seen", external_id: "ext-1" },
        ),
      ).toBe(false);

      // A matching condition (no external id = none) writes as usual.
      expect(
        await groups.updateWithMembers(
          tenantId,
          group.id,
          { name: "Mine", external_id: "ext-2" },
          { remove: ["auth0|kept"], add: ["auth0|new"] },
          { name: "Seen" },
        ),
      ).toBe(true);
      expect(await memberIds()).toEqual(["auth0|new"]);
      expect(
        await groups.update(
          tenantId,
          group.id,
          { name: "Final" },
          { name: "Mine", external_id: "ext-2" },
        ),
      ).toBe(true);
      expect((await groups.get(tenantId, group.id))?.name).toBe("Final");
    });

    it("removes a group with its members and role assignments", async () => {
      const { data, groups, userGroups, groupRoles, tenantId } = await init();
      const group = await groups.create(tenantId, { name: "Temp" });
      const role = await data.roles.create(tenantId, { name: "temp-role" });
      await userGroups.assign(tenantId, group.id, ["u1"]);
      await groupRoles.assign(tenantId, group.id, [role.id]);

      expect(await groups.remove(tenantId, group.id)).toBe(true);
      expect(await groups.get(tenantId, group.id)).toBeNull();
      expect(
        (await userGroups.listMembers(tenantId, group.id)).members,
      ).toEqual([]);
      expect((await userGroups.listGroups(tenantId, "u1")).groups).toEqual([]);
      expect((await groupRoles.listGroups(tenantId, role.id)).groups).toEqual(
        [],
      );
      expect(await groups.remove(tenantId, group.id)).toBe(false);

      // A group with the same name can be created again.
      await groups.create(tenantId, { name: "Temp" });
    });

    it("finds non-ASCII names and external ids by their own spelling", async () => {
      const { groups, tenantId } = await init();
      const group = await groups.create(tenantId, {
        name: "Équipe",
        type: "connection",
        connection_id: "con_okta",
        external_id: "Ä-team",
      });
      await groups.create(tenantId, { name: "Other" });
      const found = async (search: string) =>
        (await groups.list(tenantId, { search })).groups.map((g) => g.id);
      expect(await found("Équipe")).toEqual([group.id]);
      expect(await found("Ä-team")).toEqual([group.id]);
      expect(await found("quipe")).toEqual([group.id]);
    });

    it("stores Unicode names exactly and finds them by their spelling", async () => {
      const { groups, tenantId } = await init();
      const connection = { type: "connection" as const, connection_id: "c1" };
      const names = [
        "Säljare åäö ÅÄÖ",
        "営業チーム",
        "🚀 Launch 👩\u200D💻",
        // 128 emoji: 128 code points, 256 UTF-16 units, 512 UTF-8 bytes.
        "🚀".repeat(128),
      ];
      for (const name of names) {
        const created = await groups.create(tenantId, { name, ...connection });
        expect(created.name).toBe(name);
        expect((await groups.get(tenantId, created.id))?.name).toBe(name);
        const byName = await groups.list(tenantId, { ...connection, name });
        expect(byName.groups.map((g) => g.id)).toEqual([created.id]);
      }
      await expectStatus(
        groups.create(tenantId, { name: "営業チーム", ...connection }),
        409,
      );

      // Composed and decomposed "ä" are two names, each kept as sent.
      const composed = await groups.create(tenantId, {
        name: "Säljare",
      });
      const decomposed = await groups.create(tenantId, {
        name: "Sa\u0308ljare",
      });
      expect(decomposed.id).not.toBe(composed.id);
      expect((await groups.get(tenantId, decomposed.id))?.name).toBe(
        "Sa\u0308ljare",
      );
      const byComposed = await groups.list(tenantId, {
        type: "tenant",
        name: "Säljare",
      });
      expect(byComposed.groups.map((g) => g.id)).toEqual([composed.id]);

      await groups.update(tenantId, composed.id, { name: "Försäljning 🇸🇪" });
      expect((await groups.get(tenantId, composed.id))?.name).toBe(
        "Försäljning 🇸🇪",
      );
      const found = await groups.list(tenantId, { search: "säljning" });
      expect(found.groups.map((g) => g.id)).toEqual([composed.id]);
    });

    it("reads the members of several groups at once, in listMembers order", async () => {
      const { data, groups, userGroups, tenantId } = await init();
      await data.tenants.create({ id: "other-tenant", friendly_name: "Other" });
      const a = await groups.create(tenantId, { name: "A" });
      const b = await groups.create(tenantId, { name: "B" });
      const empty = await groups.create(tenantId, { name: "Empty" });
      const notAsked = await groups.create(tenantId, { name: "Not asked" });
      await userGroups.assign(tenantId, a.id, ["u3", "u1", "u2"]);
      await userGroups.assign(tenantId, b.id, ["u1"]);
      await userGroups.assign(tenantId, notAsked.id, ["u1"]);
      // The same group id in another tenant is another group.
      await userGroups.assign("other-tenant", a.id, ["intruder"]);

      const read = userGroups.listMembersOfGroups!.bind(userGroups);
      // More ids than one statement can bind, with a repeat.
      const unknown = Array.from({ length: 200 }, (_, i) => `grp_unknown${i}`);
      const memberships = await read(tenantId, [
        b.id,
        ...unknown,
        a.id,
        empty.id,
        a.id,
      ]);
      const membersOf = (groupId: string) =>
        memberships.filter((m) => m.group_id === groupId).map((m) => m.user_id);
      expect(membersOf(a.id)).toEqual(["u1", "u2", "u3"]);
      expect(membersOf(b.id)).toEqual(["u1"]);
      expect(memberships.length).toBe(4);
      expect(await read(tenantId, [])).toEqual([]);
    });

    it("reads every member when they exceed one result page", async () => {
      const { groups, userGroups, tenantId } = await init();
      const a = await groups.create(tenantId, { name: "A" });
      const b = await groups.create(tenantId, { name: "B" });
      const ids = Array.from(
        { length: 2600 },
        (_, i) => `u${String(i).padStart(4, "0")}`,
      );
      await userGroups.assign(tenantId, a.id, ids);
      await userGroups.assign(tenantId, b.id, ids);

      const memberships = await userGroups.listMembersOfGroups!(tenantId, [
        a.id,
        b.id,
      ]);
      expect(memberships.length).toBe(5200);
      for (const group of [a, b]) {
        expect(
          memberships
            .filter((m) => m.group_id === group.id)
            .map((m) => m.user_id),
        ).toEqual(ids);
      }
    });

    it("looks up the connections of many users of one tenant", async () => {
      const { data, tenantId } = await init();
      await data.tenants.create({ id: "other-tenant", friendly_name: "Other" });
      const newUser = (
        tenant: string,
        id: string,
        connection: string,
        linked_to?: string,
      ) =>
        data.users.create(tenant, {
          user_id: `auth0|${id}`,
          email: `${id}@example.com`,
          email_verified: true,
          is_social: false,
          provider: "auth0",
          connection,
          linked_to,
        });
      await newUser(tenantId, "primary", "one");
      await newUser(tenantId, "linked", "two", "auth0|primary");
      await newUser("other-tenant", "elsewhere", "one");

      const lookup = data.users.getConnectionsByIds!.bind(data.users);
      const unknown = Array.from({ length: 200 }, (_, i) => `auth0|no${i}`);
      const found = await lookup(tenantId, [
        "auth0|primary",
        ...unknown,
        "auth0|linked",
        "auth0|elsewhere",
      ]);
      expect(
        found
          .map((u) => `${u.user_id}:${u.connection}`)
          .sort((x, y) => x.localeCompare(y)),
      ).toEqual(["auth0|linked:two", "auth0|primary:one"]);
      expect(await lookup(tenantId, [])).toEqual([]);
    });

    it("removes a tenant's groups, members and role assignments with it", async () => {
      const { data, groups, userGroups, groupRoles, tenantId } = await init();
      await data.tenants.create({ id: "other-tenant", friendly_name: "Other" });
      const kept = await groups.create("other-tenant", { name: "Kept" });
      await userGroups.assign("other-tenant", kept.id, ["u1"]);

      const role = await data.roles.create(tenantId, { name: "gone-role" });
      const group = await groups.create(tenantId, {
        id: "grp_tenantremovtest1",
        name: "Gone",
      });
      await userGroups.assign(tenantId, group.id, ["u1"]);
      await groupRoles.assign(tenantId, group.id, [role.id]);

      expect(await data.tenants.remove(tenantId)).toBe(true);

      // A tenant created again under the same id starts without them, even
      // for a group created again under the same id.
      await data.tenants.create({ id: tenantId, friendly_name: "Again" });
      expect((await groups.list(tenantId)).groups).toEqual([]);
      expect(
        (await userGroups.listMembers(tenantId, group.id)).members,
      ).toEqual([]);
      await groups.create(tenantId, { id: group.id, name: "Gone" });
      expect((await groupRoles.listRoles(tenantId, group.id)).roles).toEqual(
        [],
      );

      // Other tenants keep theirs.
      expect(
        (await userGroups.listMembers("other-tenant", kept.id)).members.map(
          (m) => m.user_id,
        ),
      ).toEqual(["u1"]);
    });

    it("removes a deleted user's memberships, linked identities included", async () => {
      const { data, groups, userGroups, tenantId } = await init();
      const newUser = (user_id: string, linked_to?: string) =>
        data.users.create(tenantId, {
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
      await newUser("auth0|other");
      const group = await groups.create(tenantId, { name: "Members" });
      await userGroups.assign(tenantId, group.id, [
        "auth0|primary",
        "auth0|linked",
        "auth0|other",
      ]);

      expect(await data.users.remove(tenantId, "auth0|primary")).toBe(true);

      const { members } = await userGroups.listMembers(tenantId, group.id);
      expect(members.map((m) => m.user_id)).toEqual(["auth0|other"]);
    });

    it("resolves effective roles under the token's scopes", async () => {
      const { data, groups, userGroups, groupRoles, tenantId } = await init();
      const resolveRoles = effective(userGroups).roles;
      await data.organizations.create(tenantId, { id: "org_a", name: "a" });
      await data.organizations.create(tenantId, { id: "org_b", name: "b" });
      const role = async (name: string) =>
        (await data.roles.create(tenantId, { name })).id;
      const directTenant = await role("direct-tenant");
      const directOrgA = await role("direct-org-a");
      const groupTenant = await role("group-tenant");
      const groupOrgA = await role("group-org-a");
      const groupOrgB = await role("group-org-b");
      const deleted = await role("deleted");

      await data.userRoles.create(tenantId, "u1", directTenant, "");
      await data.userRoles.create(tenantId, "u1", directOrgA, "org_a");
      const group = await groups.create(tenantId, { name: "Ops" });
      await userGroups.assign(tenantId, group.id, ["u1"]);
      await groupRoles.assign(tenantId, group.id, [groupTenant, deleted]);
      await groupRoles.assign(tenantId, group.id, [groupOrgA], "org_a");
      await groupRoles.assign(tenantId, group.id, [groupOrgB], "org_b");
      await data.roles.remove(tenantId, deleted);

      const resolve = async (org?: string) =>
        (await resolveRoles(tenantId, "u1", org))
          .map((r) => `${r.name}|${r.organization_id}|${r.group_id ?? ""}`)
          .sort();

      expect(await resolve(undefined)).toEqual([
        "direct-tenant||",
        `group-tenant||${group.id}`,
      ]);
      expect(await resolve("")).toEqual(await resolve(undefined));
      expect(await resolve("org_a")).toEqual([
        "direct-org-a|org_a|",
        "direct-tenant||",
        `group-org-a|org_a|${group.id}`,
        `group-tenant||${group.id}`,
      ]);
      expect(await resolve("org_b")).toEqual([
        "direct-tenant||",
        `group-org-b|org_b|${group.id}`,
        `group-tenant||${group.id}`,
      ]);
      // Another user sees none of it.
      expect(await resolveRoles(tenantId, "u2")).toEqual([]);
    });

    it("resolves effective permissions with their sources", async () => {
      const { data, groups, userGroups, groupRoles, tenantId } = await init();
      const resolvePermissions = effective(userGroups).permissions;
      await data.organizations.create(tenantId, { id: "org_a", name: "a" });
      const api = "https://api.example.com/";
      const other = "https://other.example.com/";
      const roleWith = async (name: string, perms: [string, string][]) => {
        const created = await data.roles.create(tenantId, { name });
        await data.rolePermissions.assign(
          tenantId,
          created.id,
          perms.map(([resource_server_identifier, permission_name]) => ({
            role_id: created.id,
            resource_server_identifier,
            permission_name,
          })),
        );
        return created.id;
      };
      const viaGroup = await roleWith("via-group", [
        [api, "read:items"],
        [other, "read:other"],
      ]);
      const viaGroupOrg = await roleWith("via-group-org", [
        [api, "write:items"],
      ]);
      const direct = await roleWith("direct", [[api, "read:items"]]);
      await data.userRoles.create(tenantId, "u1", direct, "");
      const group = await groups.create(tenantId, { name: "Readers" });
      await userGroups.assign(tenantId, group.id, ["u1"]);
      await groupRoles.assign(tenantId, group.id, [viaGroup]);
      await groupRoles.assign(tenantId, group.id, [viaGroupOrg], "org_a");
      await data.userPermissions.create(tenantId, "u1", {
        user_id: "u1",
        resource_server_identifier: api,
        permission_name: "read:self",
      });
      await data.userPermissions.create(
        tenantId,
        "u1",
        {
          user_id: "u1",
          resource_server_identifier: api,
          permission_name: "admin:org",
        },
        "org_a",
      );

      const resolve = async (organizationId?: string) =>
        (
          await resolvePermissions(tenantId, "u1", {
            audience: api,
            organizationId,
          })
        )
          .map(
            (p) =>
              `${p.permission_name}|${p.role_id ?? ""}|${p.group_id ?? ""}`,
          )
          .sort();

      expect(await resolve(undefined)).toEqual(
        sorted([
          `read:items|${direct}|`,
          `read:items|${viaGroup}|${group.id}`,
          "read:self||",
        ]),
      );
      expect(await resolve("org_a")).toEqual(
        sorted([
          "admin:org||",
          `read:items|${direct}|`,
          `read:items|${viaGroup}|${group.id}`,
          "read:self||",
          `write:items|${viaGroupOrg}|${group.id}`,
        ]),
      );
      const otherAudience = await resolvePermissions(tenantId, "u1", {
        audience: other,
      });
      expect(otherAudience.map((p) => p.permission_name)).toEqual([
        "read:other",
      ]);
    });

    it("matches the per-role path for a user without groups", async () => {
      const { data, userGroups, tenantId } = await init();
      const resolvePermissions = effective(userGroups).permissions;
      await data.organizations.create(tenantId, { id: "org_a", name: "a" });
      const api = "https://api.example.com/";
      const tenantRole = await data.roles.create(tenantId, { name: "t" });
      const orgRole = await data.roles.create(tenantId, { name: "o" });
      await data.rolePermissions.assign(tenantId, tenantRole.id, [
        {
          role_id: tenantRole.id,
          resource_server_identifier: api,
          permission_name: "read:a",
        },
        {
          role_id: tenantRole.id,
          resource_server_identifier: "https://x/",
          permission_name: "read:x",
        },
      ]);
      await data.rolePermissions.assign(tenantId, orgRole.id, [
        {
          role_id: orgRole.id,
          resource_server_identifier: api,
          permission_name: "write:a",
        },
      ]);
      await data.userRoles.create(tenantId, "u1", tenantRole.id, "");
      await data.userRoles.create(tenantId, "u1", orgRole.id, "org_a");
      await data.userPermissions.create(tenantId, "u1", {
        user_id: "u1",
        resource_server_identifier: api,
        permission_name: "read:direct",
      });

      // The per-role path token issuance used before #1883: one
      // rolePermissions.list per role, for the tenant-level scope plus the
      // token's organization. Direct permissions are read for the same
      // scopes, as the #1883 resolution does.
      const perRole = async (organizationId?: string) => {
        const scopes = organizationId ? ["", organizationId] : [""];
        const names = new Set<string>();
        for (const scope of scopes) {
          const roles = await data.userRoles.list(
            tenantId,
            "u1",
            undefined,
            scope,
          );
          for (const role of roles) {
            const perms = await data.rolePermissions.list(tenantId, role.id, {
              per_page: 1000,
            });
            perms
              .filter((p) => p.resource_server_identifier === api)
              .forEach((p) => names.add(p.permission_name));
          }
          const direct = await data.userPermissions.list(
            tenantId,
            "u1",
            undefined,
            scope,
          );
          direct
            .filter((p) => p.resource_server_identifier === api)
            .forEach((p) => names.add(p.permission_name));
        }
        return sorted([...names]);
      };
      const single = async (organizationId?: string) =>
        sorted([
          ...new Set(
            (
              await resolvePermissions(tenantId, "u1", {
                audience: api,
                organizationId,
              })
            ).map((p) => p.permission_name),
          ),
        ]);

      expect(await single(undefined)).toEqual(await perRole(undefined));
      expect(await single("org_a")).toEqual(await perRole("org_a"));
      expect(await single("org_a")).toEqual([
        "read:a",
        "read:direct",
        "write:a",
      ]);
    });

    it("isolates tenants", async () => {
      const { data, groups, userGroups, tenantId } = await init();
      await data.tenants.create({ id: "other-tenant", friendly_name: "Other" });
      const group = await groups.create(tenantId, { name: "Mine" });
      await userGroups.assign(tenantId, group.id, ["u1"]);

      expect(await groups.get("other-tenant", group.id)).toBeNull();
      expect((await groups.list("other-tenant")).groups).toEqual([]);
      expect(
        (await userGroups.listGroups("other-tenant", "u1")).groups,
      ).toEqual([]);
      // Same name in another tenant is fine.
      await groups.create("other-tenant", { name: "Mine" });
    });
  });
}
