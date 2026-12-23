import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { getTestServer } from "../helpers/test-server";
import createAdapters, {
  createErasureStorage,
  createProxyDataAdapter,
  createProxyRoutesAdapter,
} from "../../src";
import {
  queueDirectWrites,
  runAtomic,
  transactionLockSettings,
} from "../../src/adapters/atomic";
import { roles } from "../../src/schema/sqlite";

// Issue #1900: on better-sqlite3 every request shares one connection. A write
// made outside a transaction must not land inside another request's open
// transaction, or that transaction's ROLLBACK undoes it after its caller was
// already told it succeeded.

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const role = (id: string) => ({
  id,
  tenant_id: "t1",
  name: id,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
});

describe("direct writes on a shared better-sqlite3 connection", () => {
  let data: ReturnType<typeof getTestServer>["data"];
  let db: ReturnType<typeof getTestServer>["db"];

  beforeEach(async () => {
    ({ data, db } = getTestServer());
    await data.tenants.create({ id: "t1", name: "Tenant 1" });
  });

  afterEach(() => {
    transactionLockSettings.timeoutMs = 10_000;
  });

  /** Another request's transaction(), open until `fail` or `commit`. */
  async function openTransaction() {
    const started = gate();
    const finish = gate();
    let failing = false;
    const done = data.transaction(async (trx) => {
      await trx.roles.create("t1", { name: "inside" });
      started.open();
      await finish.opened;
      if (failing) throw new Error("request A failed");
    });
    const settled = done.then(
      () => "committed",
      (error: Error) => error.message,
    );
    await started.opened;
    return {
      fail: () => {
        failing = true;
        finish.open();
        return settled;
      },
      commit: () => {
        finish.open();
        return settled;
      },
    };
  }

  it("keeps a direct write made while a failing runAtomic was open", async () => {
    // Any await point inside runAtomic's BEGIN … ROLLBACK is a chance for the
    // other request to run, so try the write at each of them.
    for (let ticks = 0; ticks < 12; ticks++) {
      const taken = `taken-${ticks}`;
      await db.insert(roles).values(role(taken));
      const view = queueDirectWrites(db as any);
      const failing = runAtomic(view, [
        view.insert(roles).values(role(`first-${ticks}`)),
        view.insert(roles).values(role(taken)),
      ]);
      const outcome = failing.then(
        () => "committed",
        () => "rolled back",
      );
      for (let i = 0; i < ticks; i++) await Promise.resolve();
      const created = await data.roles.create("t1", { name: `B${ticks}` });

      expect(await outcome).toBe("rolled back");
      expect(await data.roles.get("t1", created.id)).not.toBeNull();
      expect(await data.roles.get("t1", `first-${ticks}`)).toBeNull();
    }
  });

  it("keeps a direct write made while a failing transaction() was open", async () => {
    const a = await openTransaction();
    const b = data.roles.create("t1", { name: "B" });
    await settle();

    expect(await a.fail()).toBe("request A failed");
    const created = await b;
    expect(await data.roles.get("t1", created.id)).not.toBeNull();
    const { roles: all } = await data.roles.list("t1");
    expect(all.map((r) => r.name)).toEqual(["B"]);
  });

  it("queues every kind of write, however an adapter issues it", async () => {
    const view = queueDirectWrites(db as any) as unknown as typeof db;
    for (const id of ["upd", "del", "raw"]) {
      await db.insert(roles).values(role(id));
    }
    const a = await openTransaction();

    const order: string[] = [];
    const track = (name: string, write: PromiseLike<unknown>) =>
      Promise.resolve(write).then(() => order.push(name));
    const writes = [
      track("insert", view.insert(roles).values(role("ins"))),
      track(
        "returning",
        view.insert(roles).values(role("ret")).returning().get() as any,
      ),
      track(
        "update",
        view.update(roles).set({ description: "x" }).where(eq(roles.id, "upd")),
      ),
      track(
        "delete",
        view.delete(roles).where(eq(roles.id, "del")).run() as any,
      ),
      track(
        "raw",
        view.run(
          sql`UPDATE roles SET description = 'x' WHERE id = 'raw'`,
        ) as any,
      ),
      track(
        "raw returning",
        view.all(
          sql`UPDATE roles SET description = 'y' WHERE id = 'raw' RETURNING id`,
        ) as any,
      ),
      track(
        "with",
        view
          .with(view.$with("ids").as(view.select({ id: roles.id }).from(roles)))
          .update(roles)
          .set({ name: "upd2" })
          .where(eq(roles.id, "upd")),
      ),
    ];
    await settle();
    expect(order).toEqual([]);

    expect(await a.fail()).toBe("request A failed");
    await Promise.all(writes);
    expect(order).toHaveLength(writes.length);
    const rows = await db.select().from(roles);
    expect(
      rows
        .map((r) => [r.id, r.name, r.description])
        .sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    ).toEqual([
      ["ins", "ins", null],
      ["raw", "raw", "y"],
      ["ret", "ret", null],
      ["upd", "upd2", "x"],
    ]);
  });

  it("covers the adapters that are exported on their own", async () => {
    const proxyRoutes = createProxyRoutesAdapter(db as any);
    const proxyData = createProxyDataAdapter(db as any);
    const erasure = createErasureStorage(db as any);
    const a = await openTransaction();

    const writes = Promise.all([
      proxyRoutes.create("t1", {
        id: "crud",
        custom_domain_id: "cd1",
        priority: 1,
        match: { path: "/*" },
        handlers: [],
      }),
      proxyData.proxyRoutes.create("t1", {
        id: "data",
        custom_domain_id: "cd1",
        priority: 2,
        match: { path: "/*" },
        handlers: [],
      }),
      erasure.tenantGenerations.install("t1", 1),
    ]);
    let finished = false;
    void writes.then(() => (finished = true));
    await settle();
    expect(finished).toBe(false);

    await a.fail();
    await writes;
    expect(await proxyRoutes.get("t1", "crud")).not.toBeNull();
    expect(await proxyRoutes.get("t1", "data")).not.toBeNull();
    expect(await erasure.tenantGenerations.get("t1")).not.toBeNull();
  });

  it("lets a transaction's own writes through, nested too, and shows it its rows", async () => {
    // A self-deadlock would surface as this short timeout.
    transactionLockSettings.timeoutMs = 200;
    await data.transaction(async (trx) => {
      const outer = await trx.roles.create("t1", { name: "outer" });
      expect(await trx.roles.get("t1", outer.id)).not.toBeNull();

      await trx.transaction(async (inner) => {
        const nested = await inner.roles.create("t1", { name: "nested" });
        expect(await inner.roles.get("t1", outer.id)).not.toBeNull();
        expect(await inner.roles.get("t1", nested.id)).not.toBeNull();
      });
      await expect(
        trx.transaction(async (inner) => {
          await inner.roles.create("t1", { name: "undone" });
          throw new Error("inner failed");
        }),
      ).rejects.toThrow("inner failed");
      await trx.roles.create("t1", { name: "last" });
    });

    const { roles: all } = await data.roles.list("t1");
    expect(all.map((r) => r.name).sort()).toEqual(["last", "nested", "outer"]);
  });

  it("does not queue reads", async () => {
    transactionLockSettings.timeoutMs = 50;
    const a = await openTransaction();
    // Not isolated: the read runs at once and sees A's uncommitted role.
    const { roles: seen } = await data.roles.list("t1");
    expect(seen.map((r) => r.name)).toEqual(["inside"]);
    await a.fail();
    expect((await data.roles.list("t1")).roles).toEqual([]);
  });

  it("gives a queued write's caller the same error as a direct one", async () => {
    const view = queueDirectWrites(db as any) as unknown as typeof db;
    await db.insert(roles).values(role("dup"));
    const attempts = [
      async () => await view.insert(roles).values(role("dup")),
      async () =>
        await view.run(
          sql`INSERT INTO roles (id, tenant_id, name, created_at, updated_at) VALUES ('dup', 't1', 'n', 'x', 'x')`,
        ),
    ];
    const capture = (attempt: () => Promise<unknown>) =>
      attempt().then(
        () => undefined,
        (error: any) => ({
          name: error.constructor.name,
          message: error.message,
          code: error.code,
          cause: error.cause?.code,
        }),
      );
    for (const attempt of attempts) {
      const direct = await capture(attempt);
      expect(direct).toBeDefined();
      const a = await openTransaction();
      const queued = capture(attempt);
      await settle();
      await a.commit();
      expect(await queued).toEqual(direct);
    }
    // A failed write doesn't keep the connection.
    transactionLockSettings.timeoutMs = 50;
    await data.roles.create("t1", { name: "after" });
  });

  it("fails a direct write through the outer adapters instead of hanging", async () => {
    transactionLockSettings.timeoutMs = 50;
    await expect(
      data.transaction(async () => {
        await data.roles.create("t1", { name: "outer adapters" });
      }),
    ).rejects.toThrow(/write through the adapters passed to that callback/);
    await data.roles.create("t1", { name: "after" });
    const { roles: all } = await data.roles.list("t1");
    expect(all.map((r) => r.name)).toEqual(["after"]);
  });

  it("refuses a direct write through the adapters of a finished transaction", async () => {
    let captured: typeof data | undefined;
    await data.transaction(async (trx) => {
      captured = trx;
    });
    const a = await openTransaction();
    await expect(
      captured!.roles.create("t1", { name: "late" }),
    ).rejects.toThrow(/already finished/);
    await a.commit();
    // Reads through them keep working.
    expect((await captured!.roles.list("t1")).roles).toHaveLength(1);
  });

  it("runs a write at once when no one holds the connection", async () => {
    const view = queueDirectWrites(db as any) as unknown as typeof db;
    const result = view.insert(roles).values(role("sync")).run();
    expect(result).toMatchObject({ changes: 1 });
  });
});

describe("batch-capable drivers (D1)", () => {
  it("get the very same db, so every write takes the path it did before", async () => {
    const { db } = getTestServer();
    const batch = vi.fn(async () => []);
    const d1 = Object.assign(db, { batch }) as any;

    expect(queueDirectWrites(d1)).toBe(d1);

    const data = createAdapters(d1);
    await data.tenants.create({ id: "t1", name: "Tenant 1" });
    const statement = d1.insert(roles).values(role("batched"));
    await runAtomic(d1, [statement]);
    expect(batch).toHaveBeenCalledExactlyOnceWith([statement]);
  });

  it("run direct writes inside a transaction() callback unqueued", async () => {
    transactionLockSettings.timeoutMs = 50;
    const { db } = getTestServer();
    const d1 = Object.assign(db, { batch: vi.fn(async () => []) }) as any;
    const run = vi.spyOn(d1, "run");
    const data = createAdapters(d1);
    await data.tenants.create({ id: "t1", name: "Tenant 1" });
    await data.transaction(async () => {
      // Outer adapters are fine here: there is no transaction to wait for.
      await data.roles.create("t1", { name: "outer adapters" });
    });
    expect((await data.roles.list("t1")).roles).toHaveLength(1);
    expect(run).not.toHaveBeenCalled();
    transactionLockSettings.timeoutMs = 10_000;
  });
});
