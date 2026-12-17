import { describe, it, expect, beforeEach } from "vitest";
import { getTestServer } from "./helpers/test-server";

describe("directoryProvisionings adapter", () => {
  let data: Awaited<ReturnType<typeof getTestServer>>["data"];
  const tenantId = "tenantId";
  const otherTenant = "otherTenant";

  beforeEach(async () => {
    data = (await getTestServer()).data;
    for (const id of [tenantId, otherTenant]) {
      await data.tenants.create({
        id,
        friendly_name: id,
        audience: "https://example.com",
        sender_email: "login@example.com",
        sender_name: "SenderName",
      });
    }
  });

  const connectionId = "con_google";
  const config = {
    connection_id: connectionId,
    strategy: "google-apps",
    mapping: [{ auth0: "email", idp: "primaryEmail" }],
    synchronize_automatically: false,
    synchronize_groups: "off" as const,
  };
  const at = (minutes: number) =>
    new Date(Date.UTC(2026, 0, 1, 12, minutes)).toISOString();

  describe("configuration", () => {
    it("creates, reads, updates and removes", async () => {
      const adapter = data.directoryProvisionings!;
      const created = await adapter.create(tenantId, config);
      expect(created).toMatchObject(config);
      expect(created).not.toHaveProperty("last_synchronization_at");

      // One configuration per connection, in each tenant.
      expect(await adapter.create(tenantId, config)).toBeNull();
      expect(await adapter.create(otherTenant, config)).not.toBeNull();

      expect(
        await adapter.update(tenantId, connectionId, {
          synchronize_groups: "all",
          synchronize_automatically: true,
          next_synchronization_at: at(0),
        }),
      ).toBe(true);
      expect(await adapter.get(tenantId, connectionId)).toMatchObject({
        mapping: config.mapping,
        synchronize_groups: "all",
        synchronize_automatically: true,
      });
      expect(await adapter.get(otherTenant, connectionId)).toMatchObject({
        synchronize_groups: "off",
      });
      expect(await adapter.update(tenantId, "con_none", {})).toBe(false);

      await adapter.addGroups(tenantId, connectionId, [{ id: "g1" }]);
      await adapter.addGroups(otherTenant, connectionId, [{ id: "g1" }]);
      expect(await adapter.remove(tenantId, connectionId)).toBe(true);
      expect(await adapter.remove(tenantId, connectionId)).toBe(false);
      expect(await adapter.get(tenantId, connectionId)).toBeNull();
      expect((await adapter.listGroups(tenantId, connectionId)).groups).toEqual(
        [],
      );
      expect(
        (await adapter.listGroups(otherTenant, connectionId)).groups,
      ).toEqual([{ id: "g1" }]);
    });

    it("lists with a checkpoint cursor", async () => {
      const adapter = data.directoryProvisionings!;
      for (const id of ["con_c", "con_a", "con_b"]) {
        await adapter.create(tenantId, { ...config, connection_id: id });
      }
      const first = await adapter.list(tenantId, { take: 2 });
      expect(
        first.directory_provisionings.map((it) => it.connection_id),
      ).toEqual(["con_a", "con_b"]);
      const second = await adapter.list(tenantId, {
        take: 2,
        from: first.next,
      });
      expect(
        second.directory_provisionings.map((it) => it.connection_id),
      ).toEqual(["con_c"]);
      expect(second.next).toBeUndefined();
    });

    it("is removed with the tenant", async () => {
      const adapter = data.directoryProvisionings!;
      await adapter.create(tenantId, config);
      await adapter.addGroups(tenantId, connectionId, [{ id: "g1" }]);
      await data.tenants.remove(tenantId);
      expect(await adapter.get(tenantId, connectionId)).toBeNull();
      expect((await adapter.listGroups(tenantId, connectionId)).groups).toEqual(
        [],
      );
    });
  });

  describe("selected groups", () => {
    it("adds, updates, replaces, removes and searches", async () => {
      const adapter = data.directoryProvisionings!;
      await adapter.addGroups(tenantId, connectionId, [
        {
          id: "g2",
          name: "Engineering",
          email: "eng@example.com",
          direct_members_count: 0,
        },
        { id: "g1", name: "100%_Sales" },
        { id: "g1", name: "100% Sales" },
      ]);
      expect((await adapter.listGroups(tenantId, connectionId)).groups).toEqual(
        [
          { id: "g1", name: "100% Sales" },
          {
            id: "g2",
            name: "Engineering",
            email: "eng@example.com",
            direct_members_count: 0,
          },
        ],
      );

      const search = async (params: {
        name_prefix?: string;
        email_prefix?: string;
      }) =>
        (await adapter.listGroups(tenantId, connectionId, params)).groups.map(
          (group) => group.id,
        );
      expect(await search({ name_prefix: "eng" })).toEqual(["g2"]);
      expect(await search({ name_prefix: "100% s" })).toEqual(["g1"]);
      expect(await search({ name_prefix: "%" })).toEqual([]);
      expect(await search({ name_prefix: "gineer" })).toEqual([]);
      expect(await search({ email_prefix: "ENG@" })).toEqual(["g2"]);
      expect(await search({ name_prefix: "e".repeat(400) })).toEqual([]);

      await adapter.addGroups(tenantId, connectionId, [
        { id: "g2", name: "Platform" },
      ]);
      expect(
        (await adapter.listGroups(tenantId, connectionId)).groups[1],
      ).toEqual({ id: "g2", name: "Platform" });

      await adapter.removeGroups(tenantId, connectionId, ["g1", "unknown"]);
      expect(await search({})).toEqual(["g2"]);

      const many = Array.from({ length: 250 }, (_, i) => ({
        id: `n${String(i).padStart(3, "0")}`,
      }));
      await adapter.replaceGroups(tenantId, connectionId, many);
      const page = await adapter.listGroups(tenantId, connectionId, {
        take: 200,
      });
      expect(page.groups).toEqual(many.slice(0, 200));
      const rest = await adapter.listGroups(tenantId, connectionId, {
        take: 200,
        from: page.next,
      });
      expect(rest.groups).toEqual(many.slice(200));

      await adapter.replaceGroups(tenantId, connectionId, []);
      expect(await search({})).toEqual([]);
    });
  });

  describe("sync lease", () => {
    const due = (minutes: number) =>
      data.directoryProvisionings!.listDue({ now: at(minutes), limit: 10 });
    const claim = (token: string, minutes: number) =>
      data.directoryProvisionings!.claim(tenantId, connectionId, {
        token,
        now: at(minutes),
        expires_at: at(minutes + 5),
      });
    const request = (synchronization_id: string, minutes: number) =>
      data.directoryProvisionings!.requestSync(tenantId, connectionId, {
        synchronization_id,
        state: { phase: "users" },
        now: at(minutes),
        stale_before: at(minutes - 60),
      });

    it("finds automatic syncs when they are due", async () => {
      const adapter = data.directoryProvisionings!;
      await adapter.create(tenantId, {
        ...config,
        synchronize_automatically: true,
        next_synchronization_at: at(10),
      });
      await adapter.create(otherTenant, {
        ...config,
        next_synchronization_at: at(10),
      });
      expect(await due(9)).toEqual([]);
      expect(await claim("a", 9)).toBeNull();
      expect(await due(10)).toEqual([
        { tenant_id: tenantId, connection_id: connectionId },
      ]);
      expect(
        await adapter.listDue({
          now: at(10),
          limit: 10,
          tenant_id: otherTenant,
        }),
      ).toEqual([]);
    });

    it("applies member writes only while the lease is held", async () => {
      const adapter = data.directoryProvisionings!;
      const groups = data.groups!;
      await adapter.create(tenantId, config);
      expect(await request("sync1", 0)).toBe(true);
      expect(await claim("a", 0)).not.toBeNull();
      const group = await groups.create(tenantId, { name: "Team" });
      const lease = (token: string) => ({ connection_id: connectionId, token });
      const members = async () =>
        (
          await data.userGroups!.listMembers(tenantId, group.id, { take: 10 })
        ).members.map((m) => m.user_id);

      expect(
        await groups.updateWithMembers(
          tenantId,
          group.id,
          {},
          { add: ["auth0|a"] },
          undefined,
          lease("a"),
        ),
      ).toBe(true);
      expect(await members()).toEqual(["auth0|a"]);

      // The lease expires, and another run takes over.
      expect(await claim("b", 10)).not.toBeNull();
      expect(
        await groups.updateWithMembers(
          tenantId,
          group.id,
          { name: "Stale" },
          { add: ["auth0|b"], remove: ["auth0|a"] },
          undefined,
          lease("a"),
        ),
      ).toBe(false);
      expect(await members()).toEqual(["auth0|a"]);
      expect((await groups.get(tenantId, group.id))?.name).toBe("Team");

      expect(
        await groups.updateWithMembers(
          tenantId,
          group.id,
          {},
          { add: ["auth0|b"] },
          undefined,
          lease("b"),
        ),
      ).toBe(true);
      expect((await members()).sort()).toEqual(["auth0|a", "auth0|b"]);
    });

    it("gives the lease to one claimant at a time", async () => {
      const adapter = data.directoryProvisionings!;
      await adapter.create(tenantId, config);
      expect(await claim("a", 0)).toBeNull();
      expect(await request("sync1", 0)).toBe(true);
      expect(await request("sync2", 0)).toBe(false);

      const claims = await Promise.all([claim("a", 1), claim("b", 1)]);
      expect(claims.filter((it) => it !== null)).toHaveLength(1);
      expect(claims.find((it) => it !== null)).toMatchObject({
        provisioning: { synchronization_id: "sync1" },
        state: { phase: "users" },
      });
      const [winner, loser] = claims[0] ? ["a", "b"] : ["b", "a"];
      expect(await due(2)).toEqual([]);

      const progress = {
        synchronization_id: "sync1",
        state: { phase: "groups" },
        expires_at: at(8),
      };
      expect(
        await adapter.checkpoint(tenantId, connectionId, loser, progress),
      ).toBe(false);
      expect(
        await adapter.checkpoint(tenantId, connectionId, winner, progress),
      ).toBe(true);

      // The winner went away: after its lease somebody else continues.
      expect(await claim("c", 7)).toBeNull();
      expect(await claim("c", 8)).toMatchObject({ state: { phase: "groups" } });
      expect(
        await adapter.finish(tenantId, connectionId, winner, {
          status: "completed",
          finished_at: at(9),
          next_synchronization_at: at(39),
        }),
      ).toBe(false);
      expect(
        await adapter.finish(tenantId, connectionId, "c", {
          status: "failed",
          error: "Duplicate group names",
          finished_at: at(9),
          next_synchronization_at: at(39),
        }),
      ).toBe(true);
      const done = await adapter.get(tenantId, connectionId);
      expect(done).toMatchObject({
        last_synchronization_at: at(9),
        last_synchronization_status: "failed",
        last_synchronization_error: "Duplicate group names",
        next_synchronization_at: at(39),
      });
      expect(done).not.toHaveProperty("synchronization_id");
      expect(await due(50)).toEqual([]);

      // A later success clears the error.
      await request("sync3", 50);
      await claim("d", 50);
      await adapter.finish(tenantId, connectionId, "d", {
        status: "completed",
        finished_at: at(51),
        next_synchronization_at: at(81),
      });
      expect(await adapter.get(tenantId, connectionId)).not.toHaveProperty(
        "last_synchronization_error",
      );
    });

    it("replaces a requested sync that nobody works on", async () => {
      const adapter = data.directoryProvisionings!;
      await adapter.create(tenantId, config);
      await request("sync1", 0);
      expect(await request("sync2", 59)).toBe(false);
      expect(await request("sync2", 61)).toBe(true);
      expect(await claim("a", 61)).toMatchObject({
        provisioning: { synchronization_id: "sync2" },
      });
    });

    it("does not accept a request while an automatic sync begins", async () => {
      await data.directoryProvisionings!.create(tenantId, {
        ...config,
        synchronize_automatically: true,
        next_synchronization_at: at(0),
      });
      const claimed = await claim("a", 0);
      expect(claimed).not.toBeNull();
      expect(claimed).not.toHaveProperty("state");
      expect(await request("sync1", 1)).toBe(false);
    });
  });

  describe("external ids", () => {
    it("looks up in bulk, tracks the status and clears a connection", async () => {
      const ids = data.scimExternalIds!;
      const all = Array.from({ length: 120 }, (_, i) =>
        String(i).padStart(3, "0"),
      );
      for (const id of all) {
        await ids.create(tenantId, {
          connection_id: connectionId,
          external_id: `ext-${id}`,
          user_id: `google-apps|${id}`,
          ...(id === "000" ? { status: "active" as const } : {}),
        });
      }
      await ids.create(tenantId, {
        connection_id: "con_other",
        external_id: "ext-000",
        user_id: "google-apps|other",
      });

      const found = await ids.listByExternalIds!(tenantId, connectionId, [
        ...all.map((id) => `ext-${id}`),
        "missing",
      ]);
      expect(found).toHaveLength(120);
      expect(
        await ids.listByExternalIds!(otherTenant, connectionId, ["ext-000"]),
      ).toEqual([]);

      const byUser = await ids.listByUserIds!(tenantId, connectionId, [
        ...all.map((id) => `google-apps|${id}`),
        "google-apps|other",
      ]);
      expect(byUser).toHaveLength(120);
      expect(
        byUser.find((it) => it.user_id === "google-apps|000"),
      ).toMatchObject({ external_id: "ext-000", status: "active" });
      expect(
        await ids.listByUserIds!(otherTenant, connectionId, [
          "google-apps|000",
        ]),
      ).toEqual([]);

      const first = await ids.listByConnection!(tenantId, connectionId, {
        take: 100,
      });
      const second = await ids.listByConnection!(tenantId, connectionId, {
        take: 100,
        after_user_id: first[99]!.user_id,
      });
      expect([...first, ...second].map((it) => it.user_id)).toEqual(
        all.map((id) => `google-apps|${id}`),
      );

      expect(first[0]!.status).toBe("active");
      expect(first[1]).not.toHaveProperty("status");
      expect(
        await ids.setStatus!(
          tenantId,
          connectionId,
          "google-apps|001",
          "suspended",
        ),
      ).toBe(true);
      expect(
        await ids.getByExternalId(tenantId, connectionId, "ext-001"),
      ).toMatchObject({ status: "suspended" });

      await ids.removeByConnection!(tenantId, connectionId);
      expect(
        await ids.listByConnection!(tenantId, connectionId, { take: 10 }),
      ).toEqual([]);
      expect(
        await ids.listByConnection!(tenantId, "con_other", { take: 10 }),
      ).toHaveLength(1);
    });
  });
});
