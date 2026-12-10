import { describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { getTestServer } from "../helpers/test-server";

// D1 has no interactive transactions: data.transaction runs its callback
// without one, and only a single db.batch() is atomic. Patching `batch` onto
// the drizzle db makes the adapters take that path; this fake runs the batch
// atomically on SQLite, as D1 does, so a failing statement undoes the rest.
async function setupD1() {
  const { data, db } = getTestServer();
  await data.tenants.create({ id: "t1", name: "Tenant 1" });
  const batch = vi.fn(async (statements: Promise<unknown>[]) => {
    await db.run(sql`BEGIN`);
    try {
      const results: unknown[] = [];
      for (const statement of statements) results.push(await statement);
      await db.run(sql`COMMIT`);
      return results;
    } catch (error) {
      await db.run(sql`ROLLBACK`);
      throw error;
    }
  });
  return { data, db, batch };
}

function enableBatch(db: object, batch: unknown) {
  Object.assign(db, { batch });
}

describe("group writes on a batch-capable driver (D1)", () => {
  it("updates a group and its members in one batch, all or nothing", async () => {
    const { data, db, batch } = await setupD1();
    const groups = data.groups!;
    const userGroups = data.userGroups!;
    const group = await groups.create("t1", { name: "Before" });
    await groups.create("t1", { name: "Taken" });
    await userGroups.assign("t1", group.id, ["auth0|kept", "auth0|old"]);
    enableBatch(db, batch);

    // The rename conflicts; the member writes in the same batch are undone.
    await expect(
      groups.updateWithMembers(
        "t1",
        group.id,
        { name: "Taken" },
        { remove: ["auth0|old"], add: ["auth0|new"] },
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(batch).toHaveBeenCalledTimes(1);
    // Remove, add, update.
    expect(batch.mock.calls[0]?.[0]).toHaveLength(3);

    const members = await userGroups.listMembers("t1", group.id, { take: 10 });
    expect(members.members.map((m) => m.user_id).sort()).toEqual([
      "auth0|kept",
      "auth0|old",
    ]);
    expect((await groups.get("t1", group.id))?.name).toBe("Before");
  });

  it("creates a group with its members in one batch, all or nothing", async () => {
    const { data, db, batch } = await setupD1();
    const groups = data.groups!;
    await groups.create("t1", { name: "Taken" });
    enableBatch(db, batch);

    const id = "grp_d1conflictxxxxxxxxx";
    await expect(
      groups.createWithMembers("t1", { id, name: "Taken" }, ["auth0|a"]),
    ).rejects.toMatchObject({ status: 409 });
    expect(batch).toHaveBeenCalledTimes(1);
    expect(await groups.get("t1", id)).toBeNull();
    const stray = await data.userGroups!.listMembers("t1", id, { take: 10 });
    expect(stray.members).toEqual([]);
  });

  it("adds no members to a group deleted just before the batch", async () => {
    const { data, db, batch } = await setupD1();
    const groups = data.groups!;
    const userGroups = data.userGroups!;
    const group = await groups.create("t1", { name: "Team" });
    enableBatch(db, batch);

    // With the group in place the batch writes everything.
    expect(
      await groups.updateWithMembers(
        "t1",
        group.id,
        { name: "Renamed" },
        { add: ["auth0|first"] },
      ),
    ).toBe(true);
    expect((await groups.get("t1", group.id))?.name).toBe("Renamed");

    // A concurrent DELETE lands between the caller's request and the batch.
    enableBatch(
      db,
      vi.fn(async (statements: Promise<unknown>[]) => {
        await db.run(
          sql`delete from user_groups where tenant_id = 't1' and group_id = ${group.id}`,
        );
        await db.run(
          sql`delete from groups where tenant_id = 't1' and id = ${group.id}`,
        );
        return batch(statements);
      }),
    );
    expect(
      await groups.updateWithMembers(
        "t1",
        group.id,
        { name: "Late" },
        { add: ["auth0|late"] },
      ),
    ).toBe(false);
    const stray = await userGroups.listMembers("t1", group.id, { take: 10 });
    expect(stray.members).toEqual([]);
  });

  it("writes nothing in the batch when the group was renamed meanwhile", async () => {
    const { data, db, batch } = await setupD1();
    const groups = data.groups!;
    const userGroups = data.userGroups!;
    const group = await groups.create("t1", { name: "Seen" });
    await userGroups.assign("t1", group.id, ["auth0|kept"]);
    enableBatch(db, batch);

    // A concurrent rename lands between the caller's read and the batch.
    enableBatch(
      db,
      vi.fn(async (statements: Promise<unknown>[]) => {
        await db.run(
          sql`update groups set name = 'Other' where tenant_id = 't1' and id = ${group.id}`,
        );
        return batch(statements);
      }),
    );
    expect(
      await groups.updateWithMembers(
        "t1",
        group.id,
        { name: "Mine" },
        { remove: ["auth0|kept"], add: ["auth0|new"] },
        { name: "Seen" },
      ),
    ).toBe(false);
    const members = await userGroups.listMembers("t1", group.id, { take: 10 });
    expect(members.members.map((m) => m.user_id)).toEqual(["auth0|kept"]);
    expect((await groups.get("t1", group.id))?.name).toBe("Other");
  });
});

describe("group writes on a driver without batch()", () => {
  it("keeps a direct write that ran alongside a failed atomic write", async () => {
    const { data, db } = getTestServer();
    await data.tenants.create({ id: "t1", name: "Tenant 1" });
    const groups = data.groups!;
    const target = await groups.create("t1", { name: "Target" });
    const other = await groups.create("t1", { name: "Other" });
    await groups.create("t1", { name: "Taken" });

    // Opens once the atomic write has issued BEGIN on the shared connection.
    let opened: () => void = () => {};
    const transactionOpen = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const run = db.run.bind(db);
    Object.assign(db, {
      run: (query: Parameters<typeof run>[0]) => {
        opened();
        return run(query);
      },
    });

    // Fails with a 409 on its last statement and rolls back.
    const failing = groups.updateWithMembers(
      "t1",
      target.id,
      { name: "Taken" },
      { add: ["auth0|a"] },
    );
    await transactionOpen;
    const results = await Promise.allSettled([
      failing,
      groups.update("t1", other.id, { name: "Renamed" }),
      groups.create("t1", { name: "Created" }),
    ]);

    expect(results.map((r) => r.status)).toEqual([
      "rejected",
      "fulfilled",
      "fulfilled",
    ]);
    expect((await groups.get("t1", other.id))?.name).toBe("Renamed");
    const created = await groups.list("t1", { name: "Created" });
    expect(created.groups).toHaveLength(1);
  });

  it("keeps a direct write that ran while a group creation failed", async () => {
    const { data, db } = getTestServer();
    await data.tenants.create({ id: "t1", name: "Tenant 1" });
    const groups = data.groups!;
    await groups.create("t1", { name: "Taken" });

    // Another request writes a role directly (not queued) as soon as the
    // creation touches the connection. Its code runs whenever the creation
    // yields to the event loop.
    let direct: Promise<string> | undefined;
    const run = db.run.bind(db);
    Object.assign(db, {
      run: (query: Parameters<typeof run>[0]) => {
        direct ??= Promise.resolve().then(
          async () => (await data.roles.create("t1", { name: "R" })).id,
        );
        return run(query);
      },
    });

    // The group and its closure self-row are two statements; the name is
    // taken, so the creation fails with a 409 and rolls back.
    await expect(groups.create("t1", { name: "Taken" })).rejects.toMatchObject({
      status: 409,
    });
    const roleId = await direct;
    expect(roleId).toBeDefined();
    // The creation's transaction ran without yielding, so the role was not
    // written inside it and survived its rollback.
    expect(await data.roles.get("t1", roleId!)).not.toBeNull();
    expect((await groups.list("t1", { name: "Taken" })).groups).toHaveLength(1);
  });

  it.each([
    ["without members", []],
    ["with members", ["auth0|u1", "auth0|u2"]],
  ])(
    "keeps a direct write that ran while a group creation %s failed",
    async (_label, members) => {
      const { data, db } = getTestServer();
      await data.tenants.create({ id: "t1", name: "Tenant 1" });
      const groups = data.groups!;
      await groups.create("t1", { name: "Taken" });

      // As above, for createWithMembers: the group, its self-row and any
      // memberships are at least two statements.
      let direct: Promise<string> | undefined;
      const run = db.run.bind(db);
      Object.assign(db, {
        run: (query: Parameters<typeof run>[0]) => {
          direct ??= Promise.resolve().then(
            async () => (await data.roles.create("t1", { name: "R" })).id,
          );
          return run(query);
        },
      });

      await expect(
        groups.createWithMembers!("t1", { name: "Taken" }, members),
      ).rejects.toMatchObject({ status: 409 });
      const roleId = await direct;
      expect(roleId).toBeDefined();
      expect(await data.roles.get("t1", roleId!)).not.toBeNull();
      expect((await groups.list("t1", { name: "Taken" })).groups).toHaveLength(
        1,
      );
    },
  );

  it("keeps a direct write that ran while a group move failed", async () => {
    const { data, db } = getTestServer();
    await data.tenants.create({ id: "t1", name: "Tenant 1" });
    const groups = data.groups!;
    const a = await groups.create("t1", { name: "A" });
    const b = await groups.create("t1", { name: "B" });
    await groups.setParent!("t1", b.id, a.id);

    // As above, for a move: its guards and closure writes are one
    // transaction, which a cycle fails and rolls back.
    let direct: Promise<string> | undefined;
    const run = db.run.bind(db);
    Object.assign(db, {
      run: (query: Parameters<typeof run>[0]) => {
        direct ??= Promise.resolve().then(
          async () => (await data.roles.create("t1", { name: "R" })).id,
        );
        return run(query);
      },
    });

    await expect(groups.setParent!("t1", a.id, b.id)).rejects.toMatchObject({
      status: 400,
    });
    const roleId = await direct;
    expect(roleId).toBeDefined();
    expect(await data.roles.get("t1", roleId!)).not.toBeNull();
    expect((await groups.get("t1", a.id))?.parent_id).toBeUndefined();
  });

  it("keeps a direct write that ran while a blocked group deletion failed", async () => {
    const { data, db } = getTestServer();
    await data.tenants.create({ id: "t1", name: "Tenant 1" });
    const groups = data.groups!;
    const parent = await groups.create("t1", { name: "Parent" });
    const child = await groups.create("t1", { name: "Child" });
    await groups.setParent!("t1", child.id, parent.id);

    // As above, for a non-recursive delete the child guard refuses.
    let direct: Promise<string> | undefined;
    const run = db.run.bind(db);
    Object.assign(db, {
      run: (query: Parameters<typeof run>[0]) => {
        direct ??= Promise.resolve().then(
          async () => (await data.roles.create("t1", { name: "R" })).id,
        );
        return run(query);
      },
    });

    await expect(groups.remove("t1", parent.id)).rejects.toMatchObject({
      status: 409,
    });
    const roleId = await direct;
    expect(roleId).toBeDefined();
    expect(await data.roles.get("t1", roleId!)).not.toBeNull();
    expect(await groups.get("t1", parent.id)).not.toBeNull();

    // The returned rows still tell a deleted group from a missing one.
    expect(await groups.remove("t1", child.id)).toBe(true);
    expect(await groups.remove("t1", child.id)).toBe(false);
  });

  it("keeps a direct write that ran while a single-statement group write failed", async () => {
    const { data, db } = getTestServer();
    await data.tenants.create({ id: "t1", name: "Tenant 1" });
    const groups = data.groups!;
    await groups.create("t1", { name: "Taken" });
    const target = await groups.create("t1", { name: "Target" });

    // A role written directly (not queued) by another request as soon as the
    // group write touches the connection: inside its transaction, if it
    // opened one.
    let roleId: string | undefined;
    let transactionStatements = 0;
    const run = db.run.bind(db);
    Object.assign(db, {
      run: async (query: Parameters<typeof run>[0]) => {
        const result = run(query);
        transactionStatements++;
        if (!roleId) roleId = (await data.roles.create("t1", { name: "R" })).id;
        return result;
      },
    });

    // A rename to a taken name fails with a 409.
    await expect(
      groups.update("t1", target.id, { name: "Taken" }),
    ).rejects.toMatchObject({ status: 409 });
    roleId ??= (await data.roles.create("t1", { name: "R" })).id;

    expect(await data.roles.get("t1", roleId)).not.toBeNull();
    // No BEGIN/COMMIT/ROLLBACK for a single statement.
    expect(transactionStatements).toBe(0);
  });
});

describe("group search on D1", () => {
  it("does not use a LIKE pattern, which D1 caps at 50 bytes", async () => {
    const { data, db } = getTestServer();
    await data.tenants.create({ id: "t1", name: "Tenant 1" });
    const groups = data.groups!;
    const name = `Department of ${"Very ".repeat(10)}Long Names`;
    await groups.create("t1", { name });
    // D1 fails a query whose LIKE pattern exceeds 50 bytes; SQLite's default
    // limit is far higher. Overriding like() reproduces the D1 failure.
    const like = (pattern: unknown) => {
      if (typeof pattern === "string" && Buffer.byteLength(pattern) > 50) {
        throw new Error("LIKE or GLOB pattern too complex");
      }
      return 0;
    };
    db.$client.function("like", { varargs: true }, like);

    const result = await groups.list("t1", { search: name.slice(1) });
    expect(result.groups.map((g) => g.name)).toEqual([name]);
  });
});
