/**
 * Shared conformance suite for walking a whole list by a unique field.
 *
 * `fetchAll` sorts by a unique field and asks for `field:>last` until a page
 * comes back short, and callers act on rows that are not in the result (a sync
 * removes them). So every list it can read must, for that field, honor `sort`
 * in both directions and `>` / `<` in `q`, alone and next to another clause.
 *
 * Runs like the keyset suite: each adapter package calls it from its own test
 * directory, and the test functions are injected.
 */
import type { DataAdapters, ListParams } from "../src";

export interface CursorWalkConformanceOptions {
  describe: (name: string, fn: () => void) => void;
  it: (name: string, fn: () => Promise<void>, timeout?: number) => void;
  expect: (actual: unknown) => any;
  /** Adapter name, used in the suite title. */
  name: string;
  /** Returns a fresh, empty data layer with `tenantId` already created. */
  setup: () => Promise<{ data: DataAdapters; tenantId: string }>;
  /** Entities the adapter does not store. */
  skip?: string[];
}

interface Entity {
  name: string;
  field: string;
  /** A clause that matches every created row. */
  matchAll?: string;
  prepare?(data: DataAdapters, tenantId: string): Promise<void>;
  create(
    data: DataAdapters,
    tenantId: string,
    id: string,
    i: number,
  ): Promise<string>;
  list(
    data: DataAdapters,
    tenantId: string,
    params: ListParams,
  ): Promise<string[]>;
}

const USER_ID = "email|cursor-walk";

const ENTITIES: Entity[] = [
  {
    name: "tenants",
    field: "id",
    async create(data, _tenantId, id) {
      await data.tenants.create({
        id,
        friendly_name: `Tenant ${id}`,
        audience: "https://example.com",
        sender_email: "login@example.com",
        sender_name: "SenderName",
      });
      return id;
    },
    list: async (data, tenantId, params) =>
      (await data.tenants.list(params)).tenants
        .map((t) => t.id)
        .filter((id) => id !== tenantId),
  },
  {
    name: "clients",
    field: "client_id",
    async create(data, tenantId, client_id) {
      await data.clients.create(tenantId, { client_id, name: "Client" });
      return client_id;
    },
    list: async (data, tenantId, params) =>
      (await data.clients.list(tenantId, params)).clients.map(
        (c) => c.client_id,
      ),
  },
  {
    name: "connections",
    field: "id",
    matchAll: "strategy:mock-strategy",
    async create(data, tenantId, id) {
      await data.connections.create(tenantId, {
        id,
        name: `connection-${id}`,
        strategy: "mock-strategy",
        options: {},
      });
      return id;
    },
    list: async (data, tenantId, params) =>
      (await data.connections.list(tenantId, params)).connections.map(
        (c) => c.id!,
      ),
  },
  {
    name: "resource servers",
    field: "id",
    matchAll: "name:API",
    async create(data, tenantId, id) {
      await data.resourceServers.create(tenantId, {
        id,
        name: `My API ${id}`,
        identifier: `https://${id}.example.com`,
        scopes: [],
      });
      return id;
    },
    list: async (data, tenantId, params) =>
      (await data.resourceServers.list(tenantId, params)).resource_servers.map(
        (r) => r.id!,
      ),
  },
  {
    name: "roles",
    field: "id",
    async create(data, tenantId, id) {
      return (await data.roles.create(tenantId, { id, name: `role-${id}` })).id;
    },
    list: async (data, tenantId, params) =>
      (await data.roles.list(tenantId, params)).roles.map((r) => r.id),
  },
  {
    name: "hooks",
    field: "hook_id",
    matchAll: "trigger_id:post-user-login",
    async create(data, tenantId, hook_id, i) {
      await data.hooks.create(tenantId, {
        hook_id,
        url: `https://example.com/hook-${i}`,
        trigger_id: "post-user-login",
        enabled: true,
        synchronous: false,
      });
      return hook_id;
    },
    list: async (data, tenantId, params) =>
      (await data.hooks.list(tenantId, params)).hooks.map((h) => h.hook_id),
  },
  {
    name: "actions",
    field: "id",
    async create(data, tenantId, id) {
      const action = await data.actions.create(
        tenantId,
        { name: `action-${id}`, code: "exports = {}" },
        { importMetadata: { id } },
      );
      return action.id;
    },
    list: async (data, tenantId, params) =>
      (await data.actions.list(tenantId, params)).actions.map((a) => a.id),
  },
  {
    name: "flows",
    field: "id",
    create: async (data, tenantId, id) =>
      (await data.flows.create(tenantId, { name: `flow-${id}` })).id,
    list: async (data, tenantId, params) =>
      (await data.flows.list(tenantId, params)).flows.map((f) => f.id),
  },
  {
    name: "forms",
    field: "id",
    create: async (data, tenantId, id) =>
      (await data.forms.create(tenantId, { name: `form-${id}` })).id,
    list: async (data, tenantId, params) =>
      (await data.forms.list(tenantId, params)).forms.map((f) => f.id),
  },
  {
    name: "organizations",
    field: "id",
    async create(data, tenantId, id) {
      const organization = await data.organizations.create(tenantId, {
        id,
        name: `org-${id}`,
      });
      return organization.id;
    },
    list: async (data, tenantId, params) =>
      (await data.organizations.list(tenantId, params)).organizations.map(
        (o) => o.id,
      ),
  },
  {
    name: "organizations of a user",
    field: "id",
    async prepare(data, tenantId) {
      await data.users.create(tenantId, {
        user_id: USER_ID,
        email: "cursor-walk@example.com",
        provider: "email",
        connection: "email",
        email_verified: true,
        is_social: false,
      });
    },
    async create(data, tenantId, id) {
      const organization = await data.organizations.create(tenantId, {
        id,
        name: `org-${id}`,
      });
      await data.userOrganizations.create(tenantId, {
        user_id: USER_ID,
        organization_id: organization.id,
      });
      return organization.id;
    },
    list: async (data, tenantId, params) =>
      (
        await data.userOrganizations.listUserOrganizations(
          tenantId,
          USER_ID,
          params,
        )
      ).organizations.map((o) => o.id),
  },
];

const ROWS = 105;
const PAGE = 100;

// Rows are created in an order that is neither ascending nor descending by id:
// 52 is coprime with 105, so every id comes up once.
const rowId = (i: number) =>
  `row-${((i * 52) % ROWS).toString().padStart(3, "0")}`;

export function defineCursorWalkConformance(
  options: CursorWalkConformanceOptions,
) {
  const { describe, it, expect, setup, skip = [] } = options;

  describe(`${options.name}: cursor walk conformance`, () => {
    for (const entity of ENTITIES) {
      if (skip.includes(entity.name)) continue;

      it(`${entity.name}: visits every row once, in both directions`, async () => {
        const { data, tenantId } = await setup();
        await entity.prepare?.(data, tenantId);
        const ids: string[] = [];
        for (let i = 0; i < ROWS; i++) {
          ids.push(await entity.create(data, tenantId, rowId(i), i));
        }
        const expected = [...ids].sort();

        for (const matchAll of [undefined, entity.matchAll]) {
          for (const sort_order of ["asc", "desc"] as const) {
            const page = (last?: string) => {
              const operator = sort_order === "asc" ? ">" : "<";
              const position = last && `${entity.field}:${operator}"${last}"`;
              const q = [matchAll, position].filter(Boolean).join(" AND ");
              return entity.list(data, tenantId, {
                page: 0,
                per_page: PAGE,
                sort: { sort_by: entity.field, sort_order },
                ...(q && { q }),
              });
            };
            const first = await page();
            const rest = await page(first.at(-1));

            const walked = [...first, ...rest];
            expect(walked).toEqual(
              sort_order === "asc" ? expected : [...expected].reverse(),
            );
          }
        }
      }, 60_000);
    }

    // A caller takes a short page as the last one.
    it("organizations of a user: a deleted organization does not make a page short", async () => {
      const { data, tenantId } = await setup();
      const entity = ENTITIES.find(
        (e) => e.name === "organizations of a user",
      )!;
      await entity.prepare?.(data, tenantId);
      for (let i = 0; i < ROWS; i++) {
        await entity.create(data, tenantId, rowId(i), i);
      }
      // Two within the first page, and the one right before its last row.
      const deleted = ["row-000", "row-050", "row-101"];
      for (const id of deleted) await data.organizations.remove(tenantId, id);
      const expected = Array.from({ length: ROWS }, (_, i) => rowId(i))
        .filter((id) => !deleted.includes(id))
        .sort();

      const list = (params: ListParams) =>
        entity.list(data, tenantId, {
          page: 0,
          per_page: PAGE,
          sort: { sort_by: "id", sort_order: "asc" },
          ...params,
        });
      const first = await list({});
      expect(first).toEqual(expected.slice(0, PAGE));
      const last = first.at(-1);
      expect(await list({ q: `id:>"${last}"` })).toEqual(expected.slice(PAGE));
      expect(await list({ page: 1 })).toEqual(expected.slice(PAGE));
      expect(
        await list({
          q: `id:<"${last}"`,
          per_page: 1,
          sort: { sort_by: "id", sort_order: "desc" },
        }),
      ).toEqual([expected[PAGE - 2]]);
    }, 60_000);
  });
}
