import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import createAdapters, { migrateToLatest } from "../../src";
import { createMysqlDatabase } from "./database";

// A link that changes while the primary is being deleted. Either change comes
// first, but an account is always kept or deleted with everything it has.

const TENANT = "t1";
const PRIMARY = "google-oauth2|primary";
const LINKED = "auth0|linked";
const SINGLE = "auth0|single";

const { db, drop, lockConflicts } = await createMysqlDatabase();
const data = createAdapters(db);

beforeAll(async () => {
  await migrateToLatest(db);
  // As on PlanetScale, so that no cascade does the adapter's work.
  const { rows } = await sql<{ tbl: string; name: string }>`
    select table_name as tbl, constraint_name as name
    from information_schema.table_constraints
    where table_schema = database() and constraint_type = 'FOREIGN KEY'
  `.execute(db);
  for (const { tbl, name } of rows) {
    await sql`alter table ${sql.table(tbl)} drop foreign key ${sql.ref(name)}`.execute(
      db,
    );
  }
  await data.tenants.create({ id: TENANT, friendly_name: TENANT });
});
afterAll(drop);

const account = (user_id: string, linked_to?: string) => ({
  user_id,
  email: `${user_id.split("|")[1]}@example.com`,
  email_verified: true,
  provider: user_id.split("|")[0] ?? "",
  connection: "connection",
  is_social: false,
  password: { hash: "hash", algorithm: "bcrypt" as const },
  linked_to,
});

async function addRole(user_id: string) {
  await data.userRoles.create(TENANT, user_id, "role");
}

beforeEach(async () => {
  for (const table of ["users", "passwords", "user_roles"] as const) {
    await db.deleteFrom(table).execute();
  }
  await data.users.create(TENANT, account(PRIMARY));
  await data.users.create(TENANT, account(LINKED, PRIMARY));
  await data.users.create(TENANT, account(SINGLE));
  for (const id of [PRIMARY, LINKED, SINGLE]) await addRole(id);
});

/** What is stored for the account: all of it, or nothing. */
async function stored(user_id: string) {
  const found: string[] = [];
  for (const table of ["users", "passwords", "user_roles"] as const) {
    const rows = await db
      .selectFrom(table)
      .select("user_id")
      .where("tenant_id", "=", TENANT)
      .where("user_id", "=", user_id)
      .execute();
    if (rows.length > 0) found.push(table);
  }
  return found;
}
const ALL = ["users", "passwords", "user_roles"];

/** Whether this many transactions wait for a lock now. */
async function waiting(count: number) {
  const { rows } = await sql<{ trx: string }>`
    select count(distinct requesting_engine_transaction_id) as trx
    from performance_schema.data_lock_waits
  `.execute(db);
  return Number(rows[0]?.trx) >= count;
}

async function waitUntil(condition: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 300; i++) {
    if (await condition()) return;
    await sleep(10);
  }
  throw new Error("It did not happen in time");
}

/**
 * Run `change` while the deletion of the primary is halfway: it has found the
 * accounts to delete, and waits for one of their rows.
 */
async function duringDeletion(change: () => Promise<unknown>) {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let locked = () => {};
  const isLocked = new Promise<void>((resolve) => (locked = resolve));
  const blocker = db.transaction().execute(async (trx) => {
    await trx
      .selectFrom("passwords")
      .selectAll()
      .where("tenant_id", "=", TENANT)
      .where("user_id", "=", PRIMARY)
      .forUpdate()
      .execute();
    locked();
    await released;
  });
  await isLocked;
  const deletion = data.transaction((trx) => trx.users.remove(TENANT, PRIMARY));
  let changed: PromiseSettledResult<unknown> | undefined;
  try {
    await waitUntil(() => waiting(1));
    const pending = Promise.allSettled([change()]).then(([result]) => {
      changed = result;
    });
    // The change is done, or waits for the deletion too.
    await waitUntil(async () => !!changed || (await waiting(2)));
    release();
    await pending;
  } finally {
    release();
    await blocker;
  }
  expect(await deletion).toBe(true);
  return changed;
}

describe("a link that changes during a deletion", () => {
  it("unlinks nothing when the deletion came first", async () => {
    await duringDeletion(() =>
      data.users.unlink(TENANT, PRIMARY, "auth0", "linked"),
    );
    expect(await stored(PRIMARY)).toEqual([]);
    expect(await stored(LINKED)).toEqual([]);
    expect(await stored(SINGLE)).toEqual(ALL);
  });

  it("refuses to link an account to the deleted user, and keeps it", async () => {
    const result = await duringDeletion(() =>
      data.users.update(TENANT, SINGLE, { linked_to: PRIMARY }),
    );
    expect(result).toMatchObject({
      status: "rejected",
      reason: { status: 400, message: "Primary user does not exist" },
    });
    expect(await stored(SINGLE)).toEqual(ALL);
    expect((await data.users.get(TENANT, SINGLE))?.linked_to).toBeUndefined();
  });

  it("refuses to create an account linked to the deleted user", async () => {
    const result = await duringDeletion(() =>
      data.users.create(TENANT, account("auth0|new", PRIMARY)),
    );
    expect(result).toMatchObject({
      status: "rejected",
      reason: { status: 400, message: "Primary user does not exist" },
    });
    expect(await stored("auth0|new")).toEqual([]);
  });

  it.each([
    [
      "linked",
      SINGLE,
      (trx: typeof data) =>
        trx.users.update(TENANT, SINGLE, { linked_to: PRIMARY }),
      [],
    ],
    [
      "unlinked",
      LINKED,
      (trx: typeof data) =>
        trx.users.unlink(TENANT, PRIMARY, "auth0", "linked"),
      ALL,
    ],
  ])(
    "waits for an account that is being %s, and sees the result",
    async (_, id, change, expected) => {
      let commit = () => {};
      const committed = new Promise<void>((resolve) => (commit = resolve));
      let changed = () => {};
      const isChanged = new Promise<void>((resolve) => (changed = resolve));
      const linking = db.transaction().execute(async (trx) => {
        await change(createAdapters(trx, { useTransactions: false }));
        changed();
        await committed;
      });
      await isChanged;
      const deletion = data.users.remove(TENANT, PRIMARY);
      try {
        await waitUntil(() => waiting(1));
      } finally {
        // Also when the wait fails, or both would hold on to the connections.
        commit();
        await Promise.allSettled([linking, deletion]);
      }
      await linking;
      await deletion;
      expect(await stored(id)).toEqual(expected);
      expect(await stored(PRIMARY)).toEqual([]);
    },
  );

  it("still imports an account before the primary it is linked to", async () => {
    const user = account("auth0|imported", "auth0|later");
    await data.users.create(TENANT, user, {
      importMetadata: { id: user.user_id },
    });
    expect(await stored(user.user_id)).toEqual(["users", "passwords"]);
  });
});

/** Both callers go on once both have arrived. Later calls don't wait. */
function meetingPoint() {
  let arrived = 0;
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return () => {
    if (++arrived >= 2) open();
    return opened;
  };
}

describe("two accounts that need each other's rows", () => {
  const FIRST = "google-oauth2|first";
  const SECOND = "auth0|second";

  beforeEach(async () => {
    await data.users.create(TENANT, account(FIRST));
    await data.users.create(TENANT, account(SECOND));
  });

  /**
   * What verifying the email of an account does when another one has the same
   * email: the account is updated, and the newer one is linked to the older.
   */
  const verify = (
    user_id: string,
    meet: () => Promise<void>,
    retryLockConflicts: boolean,
  ) =>
    data.transaction(
      async (trx) => {
        await trx.users.update(TENANT, user_id, { email_verified: true });
        await meet();
        await trx.users.update(TENANT, SECOND, { linked_to: FIRST });
      },
      { retryLockConflicts },
    );

  it("fail without a retry", async () => {
    const meet = meetingPoint();
    const results = await Promise.allSettled([
      verify(FIRST, meet, false),
      verify(SECOND, meet, false),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
  });

  it("are both verified at once, and linked", async () => {
    const before = lockConflicts();
    for (let i = 0; i < 20; i++) {
      for (const user_id of [FIRST, SECOND]) {
        await data.users.update(TENANT, user_id, { email_verified: false });
      }
      await data.users.unlink(TENANT, FIRST, "auth0", "second");

      const meet = meetingPoint();
      await Promise.all([
        verify(FIRST, meet, true),
        verify(SECOND, meet, true),
      ]);
      const first = await data.users.get(TENANT, FIRST);
      const second = await data.users.get(TENANT, SECOND);
      expect([first?.email_verified, second?.email_verified]).toEqual([
        true,
        true,
      ]);
      expect(second?.linked_to).toBe(FIRST);
    }
    expect(lockConflicts() - before).toBeGreaterThanOrEqual(20);
  });

  it("creates a linked account after a lost conflict", async () => {
    const meet = meetingPoint();
    const create = data.transaction(
      async (trx) => {
        await trx.users.update(TENANT, SECOND, { nickname: "second" });
        await meet();
        await trx.users.create(TENANT, account("email|new", FIRST));
      },
      { retryLockConflicts: true },
    );
    const other = data.transaction(
      async (trx) => {
        // MySQL ends the transaction that has written less: the other one.
        for (const user_id of [FIRST, PRIMARY, LINKED, SINGLE]) {
          await trx.users.update(TENANT, user_id, { nickname: "first" });
        }
        await meet();
        await trx.users.update(TENANT, SECOND, { nickname: "other" });
      },
      { retryLockConflicts: true },
    );
    const before = lockConflicts();
    await Promise.all([create, other]);
    expect(lockConflicts()).toBeGreaterThan(before);
    expect((await data.users.get(TENANT, "email|new"))?.linked_to).toBe(FIRST);
  });

  it("links and deletes users that are in the other's way", async () => {
    for (let i = 0; i < 20; i++) {
      await Promise.all([
        data.users.remove(TENANT, PRIMARY),
        data.users.unlink(TENANT, PRIMARY, "auth0", "linked"),
        data.users.update(TENANT, FIRST, { linked_to: SECOND }),
        data.users.update(TENANT, SECOND, { nickname: `n${i}` }),
      ]);
      expect(await stored(PRIMARY)).toEqual([]);
      await data.users.create(TENANT, account(PRIMARY));
      await data.users.remove(TENANT, LINKED);
      await data.users.create(TENANT, account(LINKED, PRIMARY));
    }
  });
});
