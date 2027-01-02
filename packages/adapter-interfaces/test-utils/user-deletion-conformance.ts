import type { describe, expect, it } from "vitest";
import type { DataAdapters } from "../src";

/**
 * Checks that `users.remove` deletes a user with the accounts linked to it and
 * everything stored for them, against an adapter with a real database. It reads
 * the tables from the database, so a new table with a `user_id` that the
 * adapter doesn't clean up fails here.
 */

const TENANT = "t1";
const OTHER_TENANT = "t2";
const PRIMARY = "google-oauth2|primary";
const SINGLE = "auth0|single";
// More than a page of users.list, and than D1's 100 parameters per statement.
const LINKED = Array.from({ length: 120 }, (_, i) => `auth0|linked${i}`);

/** Tables whose rows stay, or that `users.remove` has nothing to do with. */
const KEPT_TABLES = new Set([
  "users",
  // Kept for the audit trail until their retention ends.
  "logs",
  // Erasure storage, with an erasure process of its own.
  "user_subjects",
  "user_keys",
  // No adapter writes to these.
  "authentication_codes",
  "otps",
]);

interface Column {
  name: string;
  numeric: boolean;
  /** NOT NULL without a default. */
  required: boolean;
}

interface TestApi {
  describe: typeof describe;
  it: typeof it;
  expect: typeof expect;
}

export interface UserDeletionTarget {
  data: Pick<DataAdapters, "tenants" | "users">;
  /** Every table with its columns. */
  tables: () => Promise<Map<string, Column[]>>;
  /** Run one statement and return its rows. Foreign keys are not enforced. */
  run: (statement: string) => Promise<Record<string, unknown>[]>;
  /** Make the delete of this user's row fail with "user delete blocked". */
  blockUserDelete: (user_id: string) => Promise<void>;
}

export function defineUserDeletionConformance({
  describe,
  it,
  expect,
  name,
  setup,
}: TestApi & { name: string; setup: () => Promise<UserDeletionTarget> }) {
  async function seeded() {
    const target = await setup();
    const { data, run } = target;
    const owners: [tenant: string, user_id: string][] = [];
    const createUser = async (
      tenant: string,
      user_id: string,
      linked_to?: string,
    ) => {
      const [provider = "", id] = user_id.split("|");
      await data.users.create(tenant, {
        user_id,
        email: `${id}@example.com`,
        email_verified: true,
        provider,
        connection: provider,
        is_social: false,
        linked_to,
      });
      owners.push([tenant, user_id]);
    };
    for (const tenant of [TENANT, OTHER_TENANT]) {
      await data.tenants.create({ id: tenant, friendly_name: tenant });
      await createUser(tenant, PRIMARY);
      await createUser(tenant, SINGLE);
      for (const id of tenant === TENANT ? LINKED : LINKED.slice(0, 2)) {
        await createUser(tenant, id, PRIMARY);
      }
    }

    const tables = [...(await target.tables())].filter(
      ([table, columns]) =>
        !KEPT_TABLES.has(table) && columns.some((c) => c.name === "user_id"),
    );
    let serial = 0;
    for (const [table, columns] of tables) {
      await run(`delete from \`${table}\``);
      const filled = columns.filter(
        (c) => c.required || c.name === "user_id" || c.name === "tenant_id",
      );
      const rows = owners.map(([tenant, user_id]) => {
        serial++;
        const values = filled.map((c) => {
          if (c.name === "tenant_id") return `'${tenant}'`;
          if (c.name === "user_id") return `'${user_id}'`;
          return c.numeric ? "1" : `'r${serial}'`;
        });
        return `(${values.join(", ")})`;
      });
      await run(
        `insert into \`${table}\` (${filled.map((c) => `\`${c.name}\``).join(", ")}) values ${rows.join(", ")}`,
      );
    }

    /** For each table, whose rows are there. */
    const stored = async () => {
      const result: Record<string, string[]> = {};
      for (const table of ["users", ...tables.map(([table]) => table)]) {
        const rows = await run(`select tenant_id, user_id from \`${table}\``);
        result[table] = rows
          .map((row) => `${row.tenant_id}:${row.user_id}`)
          .sort();
      }
      return result;
    };
    /** What `stored` returns when only these users are gone. */
    const without = (tenant: string, ids: string[]) => {
      const left = owners
        .filter(([t, id]) => t !== tenant || !ids.includes(id))
        .map(([t, id]) => `${t}:${id}`)
        .sort();
      return Object.fromEntries(
        ["users", ...tables.map(([table]) => table)].map((t) => [t, left]),
      );
    };
    expect(await stored()).toEqual(without(TENANT, []));
    expect(tables.length).toBeGreaterThan(10);
    return { ...target, stored, without };
  }

  describe(`user deletion: ${name}`, () => {
    it("removes the user, its linked accounts and all their rows, in its tenant only", async () => {
      const { data, stored, without } = await seeded();
      expect(await data.users.remove(TENANT, PRIMARY)).toBe(true);
      expect(await stored()).toEqual(without(TENANT, [PRIMARY, ...LINKED]));
    });

    it("removes only the linked account when that is the one deleted", async () => {
      const { data, stored, without } = await seeded();
      expect(await data.users.remove(TENANT, "auth0|linked7")).toBe(true);
      expect(await stored()).toEqual(without(TENANT, ["auth0|linked7"]));
    });

    it("keeps an account that was unlinked first", async () => {
      const { data, stored, without } = await seeded();
      await data.users.unlink(TENANT, PRIMARY, "auth0", "linked7");
      await data.users.remove(TENANT, PRIMARY);
      expect(await stored()).toEqual(
        without(TENANT, [
          PRIMARY,
          ...LINKED.filter((id) => id !== "auth0|linked7"),
        ]),
      );
    });

    for (const blocked of [PRIMARY, "auth0|linked99"]) {
      it(`leaves everything in place when deleting ${blocked} fails`, async () => {
        const { data, stored, without, blockUserDelete } = await seeded();
        await blockUserDelete(blocked);
        await expect(data.users.remove(TENANT, PRIMARY)).rejects.toThrow(
          "user delete blocked",
        );
        expect(await stored()).toEqual(without(TENANT, []));
      });
    }
  });
}
