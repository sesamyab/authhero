/**
 * Benchmark for #1883 phase 2: resolving a user's effective permissions and
 * roles through nested groups.
 *
 * Run: `pnpm --filter @authhero/drizzle bench:groups`
 * (env: BENCH_USERS, BENCH_GROUPS, BENCH_SAMPLES to change the shape).
 *
 * Engine: SQLite through better-sqlite3, in process, with the drizzle
 * adapter and the drizzle migrations D1 runs. Not D1 itself: D1 adds a
 * network round trip per statement, so the statement count per resolution
 * is reported next to the timings.
 *
 * Compared:
 * - single query: `resolveUserPermissionNames` with
 *   `userGroups.listEffectivePermissions` (user_groups → group_closure →
 *   group_roles → role_permissions in one statement), and
 *   `listEffectiveRoles`, as token issuance uses when the adapter has them.
 * - per-role fan-out: authhero's own resolver
 *   (`resolveUserPermissionNames` in `helpers/effective-authorization.ts`)
 *   on the same adapters with those methods removed, so it takes the
 *   fallback token issuance takes: direct permissions and roles under the
 *   token's scopes, the user's groups, each group's ancestors through
 *   `groups.get`, each group's roles, then each distinct role's permissions
 *   (`rolePermissions.listCheckpoint`).
 * - groups claim: the user's groups plus ancestors, as `resolveGroupsClaim`.
 */
import { describe, it } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import fs from "fs";
import path from "path";
import type {
  DataAdapters,
  Group,
  UserGroupsAdapter,
} from "@authhero/adapter-interfaces";
import * as schema from "../src/schema/sqlite";
import createAdapters from "../src/adapters";
// authhero's resolver itself (type-only imports, so it loads standalone).
import { resolveUserPermissionNames } from "../../authhero/src/helpers/effective-authorization";

const TENANT = "bench";
const AUDIENCE = "https://api.bench.example/";
const OTHER_AUDIENCE = "https://other.bench.example/";
const USERS = Number(process.env.BENCH_USERS ?? 100_000);
const GROUPS = Number(process.env.BENCH_GROUPS ?? 1_000);
const SAMPLES = Number(process.env.BENCH_SAMPLES ?? 500);
const WARMUP = 50;
const ROLES = 200;
const PERMISSIONS_PER_ROLE = 10;
const MEMBERSHIPS_PER_USER = 3;
// Level sizes of the group forest: 10 roots, 6 levels, so the deepest
// groups have 5 ancestors (the default limit).
const LEVEL_SHARES = [0.01, 0.03, 0.09, 0.27, 0.3, 0.3];

/**
 * Groups per level: the shares of GROUPS, at least one each, the last level
 * taking the rest. Throws when GROUPS can't give every level a group, so the
 * forest always holds exactly the reported count.
 */
function levelSizes(total: number): number[] {
  const sizes = LEVEL_SHARES.slice(0, -1).map((share) =>
    Math.max(1, Math.round(total * share)),
  );
  const last = total - sizes.reduce((sum, size) => sum + size, 0);
  if (!Number.isInteger(total) || last < 1) {
    throw new Error(
      `BENCH_GROUPS=${total} is too small for ${LEVEL_SHARES.length} levels`,
    );
  }
  return [...sizes, last];
}
const LEVEL_SIZES = levelSizes(GROUPS);

// Deterministic PRNG so runs are comparable.
let seed = 1883;
function random(): number {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}
const pick = <T>(values: T[]): T => {
  const value = values[Math.floor(random() * values.length)];
  if (value === undefined) throw new Error("empty list");
  return value;
};

function applyMigrations(sqlite: Database.Database) {
  const dir = path.join(__dirname, "../drizzle");
  for (const file of fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const statements = fs
      .readFileSync(path.join(dir, file), "utf-8")
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const statement of statements) sqlite.exec(statement);
  }
}

/** Insert one row per entry with every NOT NULL column without a default. */
function bulkInsert(
  sqlite: Database.Database,
  table: string,
  rows: Array<Record<string, string | number>>,
) {
  const first = rows[0];
  if (!first) return;
  const columns = Object.keys(first);
  const statement = sqlite.prepare(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  );
  sqlite.transaction(() => {
    for (const row of rows) statement.run(...columns.map((c) => row[c]));
  })();
}

/** Filler values for the NOT NULL, default-less columns of `users`. */
function userRow(
  sqlite: Database.Database,
): (userId: string) => Record<string, string | number> {
  const required = sqlite
    .prepare("PRAGMA table_info(users)")
    .all()
    .flatMap((column: unknown) => {
      if (typeof column !== "object" || column === null) return [];
      const c = Object.fromEntries(Object.entries(column));
      return c.notnull === 1 && c.dflt_value === null
        ? [{ name: String(c.name), type: String(c.type) }]
        : [];
    });
  const now = new Date().toISOString();
  return (userId) => {
    const row: Record<string, string | number> = {};
    for (const column of required) {
      if (column.name === "tenant_id") row[column.name] = TENANT;
      else if (column.name === "user_id") row[column.name] = userId;
      else if (column.name.endsWith("_at")) row[column.name] = now;
      else if (/int/i.test(column.type)) row[column.name] = 0;
      else row[column.name] = `${column.name}-${userId}`;
    }
    return row;
  };
}

async function seedData(sqlite: Database.Database, data: DataAdapters) {
  const now = new Date().toISOString();
  await data.tenants.create({
    id: TENANT,
    friendly_name: "Bench",
    audience: AUDIENCE,
    sender_email: "bench@example.com",
    sender_name: "Bench",
  });
  const scopes = Array.from({ length: 50 }, (_, i) => `perm:${i}`);
  await data.resourceServers.create(TENANT, {
    name: "Bench API",
    identifier: AUDIENCE,
    scopes: scopes.map((value) => ({ value })),
  });

  // Roles: 10 permissions each, mostly on the bench API.
  const roleIds: string[] = [];
  for (let r = 0; r < ROLES; r++) {
    const role = await data.roles.create(TENANT, { name: `role-${r}` });
    roleIds.push(role.id);
    const permissions = new Set<string>();
    while (permissions.size < PERMISSIONS_PER_ROLE)
      permissions.add(pick(scopes));
    await data.rolePermissions.assign(TENANT, role.id, [
      ...[...permissions].map((permission_name) => ({
        role_id: role.id,
        resource_server_identifier: AUDIENCE,
        permission_name,
      })),
      {
        role_id: role.id,
        resource_server_identifier: OTHER_AUDIENCE,
        permission_name: "other:read",
      },
    ]);
  }

  // Groups: a forest of 6 levels built through setParent.
  const { groups, groupRoles } = data;
  if (!groups?.setParent || !groupRoles) throw new Error("groups adapter");
  const levels: string[][] = [];
  for (const [level, size] of LEVEL_SIZES.entries()) {
    const ids: string[] = [];
    for (let i = 0; i < size; i++) {
      const group = await groups.create(TENANT, { name: `g${level}-${i}` });
      ids.push(group.id);
      const parents = levels[level - 1];
      if (parents) await groups.setParent(TENANT, group.id, pick(parents));
      await groupRoles.assign(TENANT, group.id, [pick(roleIds)]);
      if (random() < 0.1) {
        await groupRoles.assign(TENANT, group.id, [pick(roleIds)], "org_1");
      }
    }
    levels.push(ids);
  }
  const allGroups = levels.flat();
  // Memberships lean to the lower levels, as teams sit at the leaves.
  const memberGroups = [
    ...allGroups,
    ...(levels[4] ?? []),
    ...(levels[5] ?? []),
    ...(levels[5] ?? []),
  ];

  const userIds = Array.from({ length: USERS }, (_, i) => `auth0|u${i}`);
  const toUserRow = userRow(sqlite);
  bulkInsert(sqlite, "users", userIds.map(toUserRow));

  const memberships: Array<Record<string, string>> = [];
  const userRoles: Array<Record<string, string>> = [];
  const userPermissions: Array<Record<string, string>> = [];
  for (const user_id of userIds) {
    const mine = new Set<string>();
    while (mine.size < MEMBERSHIPS_PER_USER) mine.add(pick(memberGroups));
    for (const group_id of mine) {
      memberships.push({
        tenant_id: TENANT,
        user_id,
        group_id,
        created_at: now,
      });
    }
    if (random() < 0.2) {
      userRoles.push({
        tenant_id: TENANT,
        user_id,
        role_id: pick(roleIds),
        organization_id: "",
        created_at: now,
      });
    }
    if (random() < 0.1) {
      userPermissions.push({
        tenant_id: TENANT,
        user_id,
        resource_server_identifier: AUDIENCE,
        permission_name: pick(scopes),
        organization_id: "",
        created_at: now,
      });
    }
  }
  bulkInsert(sqlite, "user_groups", memberships);
  bulkInsert(sqlite, "user_roles", userRoles);
  bulkInsert(sqlite, "user_permissions", userPermissions);
  sqlite.exec("ANALYZE");
  return { userIds, memberships: memberships.length };
}

// --- the groups claim, walking parent_id as resolveGroupsClaim ---------------

async function collect<T>(
  page: (from?: string) => Promise<{ items: T[]; next?: string }>,
): Promise<T[]> {
  const out: T[] = [];
  let from: string | undefined;
  for (let i = 0; i < 1000; i++) {
    const result = await page(from);
    out.push(...result.items);
    if (!result.next) break;
    from = result.next;
  }
  return out;
}

async function groupsWithAncestors(
  data: DataAdapters,
  userId: string,
): Promise<Group[]> {
  const { userGroups, groups } = data;
  if (!userGroups || !groups) return [];
  const direct = await collect(async (from) => {
    const r = await userGroups.listGroups(TENANT, userId, { from, take: 100 });
    return { items: r.groups, next: r.next };
  });
  const cache = new Map<string, Promise<Group | null>>();
  const load = (id: string) => {
    let group = cache.get(id);
    if (!group) {
      group = groups.get(TENANT, id);
      cache.set(id, group);
    }
    return group;
  };
  const chains = await Promise.all(
    direct.map(async (membership) => {
      const chain: Group[] = [membership];
      let parentId = membership.parent_id;
      for (let hop = 0; parentId && hop < 64; hop++) {
        const parent = await load(parentId);
        if (!parent) break;
        chain.push(parent);
        parentId = parent.parent_id;
      }
      return chain;
    }),
  );
  return chains.flat();
}

/** The same adapters without the single-statement resolution methods. */
function withoutResolution(data: DataAdapters): DataAdapters {
  const { userGroups } = data;
  if (!userGroups) return data;
  const reduced: UserGroupsAdapter = {
    assign: userGroups.assign.bind(userGroups),
    remove: userGroups.remove.bind(userGroups),
    listMembers: userGroups.listMembers.bind(userGroups),
    listGroups: userGroups.listGroups.bind(userGroups),
  };
  return { ...data, userGroups: reduced };
}

function permissionNames(data: DataAdapters, userId: string) {
  return resolveUserPermissionNames(data, {
    tenantId: TENANT,
    userId,
    audience: AUDIENCE,
  });
}

// --- measurement --------------------------------------------------------------

function percentile(sorted: number[], p: number): number {
  const index = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1,
  );
  return sorted[Math.max(0, index)] ?? 0;
}

async function measure(
  label: string,
  users: string[],
  counter: { statements: number },
  fn: (userId: string) => Promise<unknown>,
) {
  for (const userId of users.slice(0, WARMUP)) await fn(userId);
  const times: number[] = [];
  const statements: number[] = [];
  // Only the users after the warm-up are timed.
  for (const userId of users.slice(WARMUP)) {
    counter.statements = 0;
    const start = performance.now();
    await fn(userId);
    times.push(performance.now() - start);
    statements.push(counter.statements);
  }
  times.sort((a, b) => a - b);
  statements.sort((a, b) => a - b);
  return {
    label,
    p50: percentile(times, 50),
    p95: percentile(times, 95),
    statementsP50: percentile(statements, 50),
    statementsP95: percentile(statements, 95),
  };
}

describe("group resolution benchmark", () => {
  it(
    `resolves ${SAMPLES} users out of ${USERS}`,
    async () => {
      const sqlite = new Database(":memory:");
      const counter = { statements: 0 };
      let lastQuery: { sql: string; params: unknown[] } | undefined;
      const db = drizzle(sqlite, {
        schema,
        logger: {
          logQuery: (sql, params) => {
            counter.statements++;
            lastQuery = { sql, params };
          },
        },
      });
      applyMigrations(sqlite);
      const data = createAdapters(db, { controlPlane: false });
      const fallback = withoutResolution(data);

      const seedStart = performance.now();
      const { userIds, memberships } = await seedData(sqlite, data);
      const seedSeconds = (performance.now() - seedStart) / 1000;

      const sample = Array.from({ length: SAMPLES + WARMUP }, () =>
        pick(userIds),
      );

      // Both paths must agree before their timings mean anything.
      for (const userId of sample.slice(0, 100)) {
        const a = (await permissionNames(data, userId)).sort();
        const b = (await permissionNames(fallback, userId)).sort();
        if (JSON.stringify(a) !== JSON.stringify(b)) {
          throw new Error(`paths disagree for ${userId}`);
        }
      }

      const results = [
        await measure("permissions, single query", sample, counter, (u) =>
          permissionNames(data, u),
        ),
        await measure("permissions, per-role fan-out", sample, counter, (u) =>
          permissionNames(fallback, u),
        ),
        await measure(
          "roles, single query",
          sample,
          counter,
          (u) =>
            data.userGroups?.listEffectiveRoles?.(TENANT, u) ??
            Promise.resolve(),
        ),
        await measure("groups claim (walk parent_id)", sample, counter, (u) =>
          groupsWithAncestors(data, u),
        ),
      ];

      // The plan of the single permissions statement, to show which
      // indexes it uses.
      await permissionNames(data, pick(userIds));
      const query = lastQuery;
      const plan = query
        ? sqlite
            .prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
            .all(...query.params)
            .map((row: unknown) =>
              typeof row === "object" && row !== null && "detail" in row
                ? `    ${String(row.detail)}`
                : "",
            )
        : [];

      const closureRows = Number(
        sqlite.prepare("SELECT count(*) FROM group_closure").pluck().get(),
      );
      console.log(
        [
          `SQLite ${sqlite.prepare("select sqlite_version() as v").pluck().get()} (better-sqlite3, in-memory, drizzle adapter)`,
          `${USERS} users, ${GROUPS} groups (6 levels), ${memberships} memberships, ${closureRows} closure rows, ${ROLES} roles; seeded in ${seedSeconds.toFixed(1)} s`,
          `${SAMPLES} random users after ${WARMUP} warm-up calls`,
          "",
          "| resolution | p50 ms | p95 ms | statements p50 / p95 |",
          "| --- | ---: | ---: | ---: |",
          ...results.map(
            (r) =>
              `| ${r.label} | ${r.p50.toFixed(3)} | ${r.p95.toFixed(3)} | ${r.statementsP50} / ${r.statementsP95} |`,
          ),
          "",
          "Query plan of the single permissions statement:",
          ...plan,
        ].join("\n"),
      );
    },
    30 * 60 * 1000,
  );
});
