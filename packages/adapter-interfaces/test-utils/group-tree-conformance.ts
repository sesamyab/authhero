/**
 * Shared conformance suite for group nesting (#1883 phase 2): the
 * `group_closure` maintenance behind `groups.create`, `groups.setParent`,
 * `groups.remove` and `groups.listChildren`. Each SQL adapter runs it from its
 * own test directory with a `closure` reader for its raw table, so the suite
 * can check that the closure always equals the one derived from `parent_id`.
 *
 * The test functions are injected so this file needs no test-runner
 * dependency. It lives outside `src/` and is not part of the published bundle.
 */
import type { DataAdapters, Group, GroupsAdapter } from "../src";
import { DEFAULT_GROUP_MAX_DEPTH } from "../src";

export interface ClosureRow {
  ancestor_id: string;
  descendant_id: string;
  depth: number;
}

/** Group ids of a tenant's raw link rows, without joining live groups. */
export interface GroupLinkRows {
  user_groups: string[];
  group_roles: string[];
}

export interface GroupTreeConformanceOptions {
  describe: (name: string, fn: () => void) => void;
  it: (name: string, fn: () => Promise<void>) => void;
  expect: (actual: unknown) => any;
  /** Adapter name, used in the suite title. */
  name: string;
  /**
   * Returns a fresh, empty data layer with `tenantId` and `otherTenantId`
   * already created, and readers for the raw `group_closure` rows and the
   * raw membership and role-assignment rows of a tenant.
   */
  setup: () => Promise<{
    data: DataAdapters;
    tenantId: string;
    otherTenantId: string;
    closure: (tenantId: string) => Promise<ClosureRow[]>;
    links: (tenantId: string) => Promise<GroupLinkRows>;
    /**
     * Deletes a group's depth-0 closure row, as for a group written by a
     * worker that predates the closure.
     */
    dropSelfRow: (tenantId: string, groupId: string) => Promise<void>;
  }>;
}

type TreeGroups = GroupsAdapter &
  Required<Pick<GroupsAdapter, "setParent" | "listChildren">>;

function treeAdapter(data: DataAdapters): TreeGroups {
  const groups = data.groups;
  if (!groups?.setParent || !groups.listChildren) {
    throw new Error("groups.setParent and groups.listChildren must be set");
  }
  const { setParent, listChildren } = groups;
  return {
    ...groups,
    setParent: setParent.bind(groups),
    listChildren: listChildren.bind(groups),
  };
}

/**
 * "ok" when the write resolved true (or a value other than false), "skipped"
 * when it resolved false, else the HTTP status it threw.
 */
async function statusOf(
  promise: Promise<unknown>,
): Promise<number | "ok" | "skipped"> {
  try {
    return (await promise) === false ? "skipped" : "ok";
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      typeof error.status === "number"
    ) {
      return error.status;
    }
    throw error;
  }
}

const key = (row: ClosureRow) =>
  `${row.ancestor_id}>${row.descendant_id}@${row.depth}`;

/** The closure derived from each group's `parent_id`. */
function expectedClosure(groups: Group[]): string[] {
  const parentOf = new Map(groups.map((g) => [g.id, g.parent_id]));
  const rows: string[] = [];
  for (const group of groups) {
    let current: string | undefined = group.id;
    let depth = 0;
    const seen = new Set<string>();
    while (current !== undefined) {
      if (seen.has(current)) throw new Error(`cycle at ${current}`);
      seen.add(current);
      rows.push(key({ ancestor_id: current, descendant_id: group.id, depth }));
      current = parentOf.get(current);
      depth++;
    }
  }
  return rows.sort();
}

export function defineGroupTreeConformance(
  options: GroupTreeConformanceOptions,
) {
  const { describe, it, expect, name, setup } = options;

  async function init() {
    const env = await setup();
    const groups = treeAdapter(env.data);
    const tenantId = env.tenantId;

    async function make(names: string[]): Promise<string[]> {
      const ids: string[] = [];
      for (const groupName of names) {
        ids.push((await groups.create(tenantId, { name: groupName })).id);
      }
      return ids;
    }

    /** A chain: each group nested in the one before it. */
    async function chain(length: number, prefix = "level"): Promise<string[]> {
      const ids = await make(
        Array.from({ length }, (_, i) => `${prefix}-${i}`),
      );
      for (let i = 1; i < ids.length; i++) {
        await groups.setParent(tenantId, ids[i]!, ids[i - 1]!);
      }
      return ids;
    }

    /** The closure table must always equal the one parent_id implies. */
    async function expectConsistent(tenant = tenantId) {
      const all = await groups.list(tenant, { per_page: 1000 });
      const actual = (await env.closure(tenant)).map(key).sort();
      expect(actual).toEqual(expectedClosure(all.groups));
    }

    async function parentOf(id: string) {
      return (await groups.get(tenantId, id))?.parent_id;
    }

    return {
      ...env,
      groups,
      make,
      chain,
      expectConsistent,
      parentOf,
    };
  }

  describe(`group tree conformance (${name})`, () => {
    it("gives every new group a self-row", async () => {
      const { make, closure, tenantId, expectConsistent } = await init();
      const [a] = await make(["A"]);
      expect(await closure(tenantId)).toEqual([
        { ancestor_id: a, descendant_id: a, depth: 0 },
      ]);
      await expectConsistent();
    });

    it("gives a group created with its members a self-row too", async () => {
      const { groups, make, closure, tenantId, expectConsistent } =
        await init();
      const created = await groups.createWithMembers(
        tenantId,
        { name: "With members" },
        ["auth0|member"],
      );
      expect(await closure(tenantId)).toEqual([
        { ancestor_id: created.id, descendant_id: created.id, depth: 0 },
      ]);

      // Without the self-row it could not be nested, nor would the closure
      // match parent_id afterwards.
      const [parent] = await make(["Parent"]);
      expect(await groups.setParent(tenantId, created.id, parent!)).toBe(true);
      await expectConsistent();
    });

    it("nests a group and lists children", async () => {
      const { groups, make, tenantId, expectConsistent, parentOf } =
        await init();
      const [a, b, c] = await make(["A", "B", "C"]);
      expect(await groups.setParent(tenantId, b!, a!)).toBe(true);
      expect(await groups.setParent(tenantId, c!, a!)).toBe(true);

      expect(await parentOf(b!)).toBe(a);
      expect(await parentOf(a!)).toBeUndefined();
      const children = await groups.listChildren(tenantId, a!);
      expect(children.groups.map((g) => g.id)).toEqual([b, c].sort());
      expect(children.next).toBeUndefined();

      const page = await groups.listChildren(tenantId, a!, { take: 1 });
      expect(page.groups).toHaveLength(1);
      expect(page.next).toBeDefined();
      const rest = await groups.listChildren(tenantId, a!, {
        take: 1,
        from: page.next,
      });
      expect([...page.groups, ...rest.groups].map((g) => g.id)).toEqual(
        [b, c].sort(),
      );
      await expectConsistent();
    });

    it("moves a subtree with its descendants", async () => {
      const { groups, chain, make, tenantId, expectConsistent, closure } =
        await init();
      const [a, b, c] = await chain(3);
      const [d, e] = await make(["D", "E"]);
      await groups.setParent(tenantId, e!, d!);

      // B (with C below it) moves from A to E.
      await groups.setParent(tenantId, b!, e!);
      await expectConsistent();
      const ancestorsOfC = (await closure(tenantId))
        .filter((row) => row.descendant_id === c)
        .sort((x, y) => x.depth - y.depth)
        .map((row) => row.ancestor_id);
      expect(ancestorsOfC).toEqual([c, b, e, d]);
      expect(
        (await closure(tenantId)).some(
          (row) => row.ancestor_id === a && row.descendant_id !== a,
        ),
      ).toBe(false);

      // Moving a group under its current parent changes nothing.
      await groups.setParent(tenantId, b!, e!);
      await expectConsistent();
    });

    it("detaches a group to the top level", async () => {
      const { groups, chain, tenantId, expectConsistent, parentOf } =
        await init();
      const [, b, c] = await chain(3);
      expect(await groups.setParent(tenantId, b!, null)).toBe(true);
      expect(await parentOf(b!)).toBeUndefined();
      expect(await parentOf(c!)).toBe(b);
      await expectConsistent();
    });

    it("writes attribute updates in the same atomic write as the move", async () => {
      const { groups, make, tenantId, expectConsistent, parentOf } =
        await init();
      const [a, b] = await make(["a", "b"]);
      await make(["taken"]);

      // A name conflict fails the whole move: the group stays where it was.
      expect(
        await statusOf(
          groups.setParent(tenantId, b!, a!, { updates: { name: "taken" } }),
        ),
      ).toBe(409);
      expect(await parentOf(b!)).toBeUndefined();
      expect((await groups.get(tenantId, b!))?.name).toBe("b");
      await expectConsistent();

      expect(
        await groups.setParent(tenantId, b!, a!, {
          updates: { name: "renamed", description: "moved" },
        }),
      ).toBe(true);
      const moved = await groups.get(tenantId, b!);
      expect(moved?.parent_id).toBe(a);
      expect(moved?.name).toBe("renamed");
      expect(moved?.description).toBe("moved");
      await expectConsistent();
    });

    it("rejects cycles, including a group under itself", async () => {
      const { groups, chain, tenantId, expectConsistent, parentOf } =
        await init();
      const [a, b, c] = await chain(3);

      expect(await statusOf(groups.setParent(tenantId, a!, a!))).toBe(400);
      expect(await statusOf(groups.setParent(tenantId, a!, c!))).toBe(400);
      expect(await statusOf(groups.setParent(tenantId, b!, c!))).toBe(400);
      expect(await parentOf(a!)).toBeUndefined();
      expect(await parentOf(b!)).toBe(a);
      await expectConsistent();
    });

    it("enforces the default depth limit", async () => {
      const { groups, chain, make, tenantId, expectConsistent } = await init();
      // DEFAULT_GROUP_MAX_DEPTH ancestors is the deepest a group may be.
      const ids = await chain(DEFAULT_GROUP_MAX_DEPTH + 1);
      const [extra] = await make(["too-deep"]);
      expect(
        await statusOf(
          groups.setParent(tenantId, extra!, ids[ids.length - 1]!),
        ),
      ).toBe(400);
      expect(
        await statusOf(
          groups.setParent(tenantId, extra!, ids[ids.length - 2]!),
        ),
      ).toBe("ok");
      await expectConsistent();
    });

    it("counts the height of the moved subtree against a configured limit", async () => {
      const { groups, chain, make, tenantId, expectConsistent } = await init();
      const [x, y] = await chain(2, "sub"); // height 1
      const [p, q] = await make(["P", "Q"]);
      await groups.setParent(tenantId, q!, p!, { maxDepth: 2 });

      // Under Q, Y would have 3 ancestors.
      expect(
        await statusOf(groups.setParent(tenantId, x!, q!, { maxDepth: 2 })),
      ).toBe(400);
      // Under P, Y has 2.
      expect(
        await statusOf(groups.setParent(tenantId, x!, p!, { maxDepth: 2 })),
      ).toBe("ok");
      expect((await groups.get(tenantId, y!))?.parent_id).toBe(x);
      await expectConsistent();
    });

    it("rejects a depth limit that is not a non-negative integer", async () => {
      const { groups, make, tenantId, parentOf } = await init();
      const [a, b] = await make(["A", "B"]);
      for (const maxDepth of [Number.NaN, -1, 1.5]) {
        await expect(
          groups.setParent(tenantId, b!, a!, { maxDepth }),
        ).rejects.toThrow(RangeError);
      }
      expect(await parentOf(b!)).toBeUndefined();
      expect(
        await statusOf(groups.setParent(tenantId, b!, a!, { maxDepth: 1 })),
      ).toBe("ok");
    });

    it("honours requireNoParent and ifParentId", async () => {
      const { groups, make, tenantId, expectConsistent, parentOf } =
        await init();
      const [a, b, c] = await make(["A", "B", "C"]);
      await groups.setParent(tenantId, c!, a!, { requireNoParent: true });

      expect(
        await statusOf(
          groups.setParent(tenantId, c!, b!, { requireNoParent: true }),
        ),
      ).toBe(409);
      expect(await parentOf(c!)).toBe(a);

      expect(
        await statusOf(
          groups.setParent(tenantId, c!, null, { ifParentId: b! }),
        ),
      ).toBe("skipped");
      expect(await parentOf(c!)).toBe(a);
      expect(
        await groups.setParent(tenantId, c!, null, { ifParentId: a! }),
      ).toBe(true);
      expect(await parentOf(c!)).toBeUndefined();
      await expectConsistent();
    });

    it("answers 404 for a missing group or parent, also across tenants", async () => {
      const { data, groups, make, tenantId, otherTenantId } = await init();
      const [a] = await make(["A"]);
      const foreign = await data.groups!.create(otherTenantId, { name: "F" });

      expect(
        await statusOf(groups.setParent(tenantId, "grp_doesnotexist123", a!)),
      ).toBe(404);
      expect(
        await statusOf(groups.setParent(tenantId, a!, "grp_doesnotexist123")),
      ).toBe(404);
      expect(await statusOf(groups.setParent(tenantId, a!, foreign.id))).toBe(
        404,
      );
      expect(
        await statusOf(groups.setParent(otherTenantId, foreign.id, a!)),
      ).toBe(404);
    });

    it("refuses to delete a group with children unless recursive", async () => {
      const { data, groups, chain, make, tenantId, expectConsistent, links } =
        await init();
      const [a, b, c] = await chain(3);
      const [other] = await make(["Other"]);
      const role = await data.roles.create(tenantId, { name: "reader" });
      for (const id of [a!, b!, c!, other!]) {
        await data.userGroups!.assign(tenantId, id, ["auth0|u1"]);
        await data.groupRoles!.assign(tenantId, id, [role.id]);
      }

      expect(await statusOf(groups.remove(tenantId, a!))).toBe(409);
      expect(await groups.get(tenantId, a!)).not.toBeNull();

      // A leaf goes without recursive.
      expect(await groups.remove(tenantId, c!)).toBe(true);
      await expectConsistent();

      expect(await groups.remove(tenantId, a!, { recursive: true })).toBe(true);
      expect(await groups.get(tenantId, a!)).toBeNull();
      expect(await groups.get(tenantId, b!)).toBeNull();
      expect(await groups.get(tenantId, other!)).not.toBeNull();
      const memberships = await data.userGroups!.listGroups(
        tenantId,
        "auth0|u1",
      );
      expect(memberships.groups.map((g) => g.id)).toEqual([other]);
      const assigned = await data.groupRoles!.listGroups(tenantId, role.id);
      expect(assigned.groups.map((g) => g.id)).toEqual([other]);
      // The rows themselves are gone, not only hidden by a join to groups.
      expect(await links(tenantId)).toEqual({
        user_groups: [other],
        group_roles: [other],
      });
      await expectConsistent();

      expect(await groups.remove(tenantId, a!, { recursive: true })).toBe(
        false,
      );
    });

    it("clears links written after a group was removed when removing it again", async () => {
      const { data, groups, make, tenantId, links } = await init();
      const [gone, kept] = await make(["Gone", "Kept"]);
      const role = await data.roles.create(tenantId, { name: "late" });
      await data.userGroups!.assign(tenantId, kept!, ["auth0|u1"]);
      expect(await groups.remove(tenantId, gone!)).toBe(true);

      // A late assignment lands after the group was removed.
      await data.userGroups!.assign(tenantId, gone!, ["auth0|u1"]);
      await data.groupRoles!.assign(tenantId, gone!, [role.id]);

      expect(await groups.remove(tenantId, gone!)).toBe(false);
      expect(await links(tenantId)).toEqual({
        user_groups: [kept],
        group_roles: [],
      });
    });

    it("lets only one of two concurrent opposite moves through", async () => {
      const { groups, make, tenantId, expectConsistent, parentOf } =
        await init();
      for (let round = 0; round < 5; round++) {
        const [a, b] = await make([`A${round}`, `B${round}`]);
        const results = await Promise.all([
          statusOf(groups.setParent(tenantId, a!, b!)),
          statusOf(groups.setParent(tenantId, b!, a!)),
        ]);
        expect(results.filter((r) => r === "ok")).toHaveLength(1);
        expect(results.filter((r) => r === 400 || r === 409)).toHaveLength(1);
        // The move that succeeded is the one stored.
        const [child, parent] = results[0] === "ok" ? [a, b] : [b, a];
        expect(await parentOf(child!)).toBe(parent);
        expect(await parentOf(parent!)).toBeUndefined();
        await expectConsistent();
      }
    });

    it("does not let concurrent moves of separate subtrees close a cycle", async () => {
      const { groups, make, tenantId, expectConsistent, parentOf } =
        await init();
      for (let round = 0; round < 5; round++) {
        // A > X and B > Y. Moving A under Y and B under X at the same time
        // would close A > X > B > Y > A.
        const [a, x, b, y] = await make([
          `A${round}`,
          `X${round}`,
          `B${round}`,
          `Y${round}`,
        ]);
        await groups.setParent(tenantId, x!, a!);
        await groups.setParent(tenantId, y!, b!);
        const results = await Promise.all([
          statusOf(groups.setParent(tenantId, a!, y!)),
          statusOf(groups.setParent(tenantId, b!, x!)),
        ]);
        expect(results.filter((r) => r === "ok")).toHaveLength(1);
        expect(results.filter((r) => r === 400 || r === 409)).toHaveLength(1);
        // The move that succeeded is the one stored; the other root stays
        // at the top level.
        const [moved, parent, untouched] =
          results[0] === "ok" ? [a, y, b] : [b, x, a];
        expect(await parentOf(moved!)).toBe(parent);
        expect(await parentOf(untouched!)).toBeUndefined();
        await expectConsistent();
      }
    });

    it("resolves roles and permissions through ancestor groups", async () => {
      const { data, groups, chain, tenantId } = await init();
      const listEffectiveRoles = data.userGroups?.listEffectiveRoles?.bind(
        data.userGroups,
      );
      const listEffectivePermissions =
        data.userGroups?.listEffectivePermissions?.bind(data.userGroups);
      if (!listEffectiveRoles || !listEffectivePermissions) {
        throw new Error("the single-statement resolution must be set");
      }
      const audience = "https://api.example.com/";
      const [top, middle, leaf] = await chain(3);
      const roleFor = async (roleName: string, permission: string) => {
        const role = await data.roles.create(tenantId, { name: roleName });
        await data.rolePermissions.assign(tenantId, role.id, [
          {
            role_id: role.id,
            resource_server_identifier: audience,
            permission_name: permission,
          },
        ]);
        return role.id;
      };
      const topRole = await roleFor("top", "read:top");
      const middleOrgRole = await roleFor("middle-org", "write:org");
      const leafRole = await roleFor("leaf", "read:leaf");
      await data.groupRoles!.assign(tenantId, top!, [topRole]);
      await data.groupRoles!.assign(
        tenantId,
        middle!,
        [middleOrgRole],
        "org_1",
      );
      await data.groupRoles!.assign(tenantId, leaf!, [leafRole]);
      await data.userGroups!.assign(tenantId, leaf!, ["auth0|u1"]);

      const roles = await listEffectiveRoles(tenantId, "auth0|u1", "org_1");
      expect(
        roles
          .map(
            (r) =>
              `${r.name}:${r.group_id === top ? "top" : r.group_id === middle ? "middle" : "leaf"}:${r.depth}:${r.organization_id}`,
          )
          .sort(),
      ).toEqual(["leaf:leaf:0:", "middle-org:middle:1:org_1", "top:top:2:"]);

      const tenantOnly = await listEffectivePermissions(tenantId, "auth0|u1", {
        audience,
      });
      expect(tenantOnly.map((p) => p.permission_name).sort()).toEqual([
        "read:leaf",
        "read:top",
      ]);
      expect(tenantOnly.find((p) => p.permission_name === "read:top")).toEqual({
        resource_server_identifier: audience,
        permission_name: "read:top",
        role_id: topRole,
        group_id: top,
        depth: 2,
      });

      // Without an audience, every resource server's permissions come back.
      const otherAudience = "https://other.example.com/";
      await data.rolePermissions.assign(tenantId, leafRole, [
        {
          role_id: leafRole,
          resource_server_identifier: otherAudience,
          permission_name: "read:other",
        },
      ]);
      const everyAudience = await listEffectivePermissions(
        tenantId,
        "auth0|u1",
        {},
      );
      expect(
        everyAudience
          .map((p) => `${p.resource_server_identifier}${p.permission_name}`)
          .sort(),
      ).toEqual([
        `${audience}read:leaf`,
        `${audience}read:top`,
        `${otherAudience}read:other`,
      ]);
      const oneAudience = await listEffectivePermissions(tenantId, "auth0|u1", {
        audience,
      });
      expect(oneAudience.map((p) => p.permission_name).sort()).toEqual([
        "read:leaf",
        "read:top",
      ]);

      // Detaching the leaf drops what its former ancestors granted.
      await groups.setParent(tenantId, leaf!, null);
      const after = await listEffectivePermissions(tenantId, "auth0|u1", {
        audience,
        organizationId: "org_1",
      });
      expect(after.map((p) => p.permission_name)).toEqual(["read:leaf"]);
    });

    it("resolves a group's own roles even without its closure self-row", async () => {
      const { data, chain, make, tenantId, dropSelfRow } = await init();
      const listEffectiveRoles = data.userGroups?.listEffectiveRoles?.bind(
        data.userGroups,
      );
      const listEffectivePermissions =
        data.userGroups?.listEffectivePermissions?.bind(data.userGroups);
      if (!listEffectiveRoles || !listEffectivePermissions) {
        throw new Error("the single-statement resolution must be set");
      }
      const audience = "https://api.example.com/";
      const [top, leaf] = await chain(2);
      const [loose] = await make(["Loose"]);
      const assignRole = async (groupId: string, permission: string) => {
        const role = await data.roles.create(tenantId, { name: permission });
        await data.rolePermissions.assign(tenantId, role.id, [
          {
            role_id: role.id,
            resource_server_identifier: audience,
            permission_name: permission,
          },
        ]);
        await data.groupRoles!.assign(tenantId, groupId, [role.id]);
      };
      await assignRole(top!, "read:top");
      await assignRole(leaf!, "read:leaf");
      await assignRole(loose!, "read:loose");
      await data.userGroups!.assign(tenantId, leaf!, ["auth0|u1"]);
      await data.userGroups!.assign(tenantId, loose!, ["auth0|u1"]);

      // A nested group and a top-level one, both written without their
      // self-row (e.g. between the closure migration and the deploy).
      await dropSelfRow(tenantId, leaf!);
      await dropSelfRow(tenantId, loose!);

      const label = (groupId: string | undefined) =>
        groupId === top ? "top" : groupId === leaf ? "leaf" : "loose";
      const roles = await listEffectiveRoles(tenantId, "auth0|u1");
      expect(
        roles.map((r) => `${r.name}:${label(r.group_id)}:${r.depth}`).sort(),
      ).toEqual(["read:leaf:leaf:0", "read:loose:loose:0", "read:top:top:1"]);

      const permissions = await listEffectivePermissions(tenantId, "auth0|u1", {
        audience,
      });
      expect(
        permissions
          .map((p) => `${p.permission_name}:${label(p.group_id)}:${p.depth}`)
          .sort(),
      ).toEqual(["read:leaf:leaf:0", "read:loose:loose:0", "read:top:top:1"]);
    });

    it("keeps tenants' trees apart", async () => {
      const { data, groups, make, tenantId, otherTenantId, expectConsistent } =
        await init();
      const [a, b] = await make(["A", "B"]);
      await groups.setParent(tenantId, b!, a!);
      const p = await data.groups!.create(otherTenantId, { name: "A" });
      const q = await data.groups!.create(otherTenantId, { name: "B" });
      await groups.setParent(otherTenantId, q.id, p.id);

      await groups.remove(tenantId, a!, { recursive: true });
      await expectConsistent();
      await expectConsistent(otherTenantId);
      expect(await groups.get(otherTenantId, q.id)).not.toBeNull();
    });

    it("removes a tenant's closure rows with the tenant", async () => {
      const { data, groups, chain, closure, tenantId, otherTenantId } =
        await init();
      await chain(3);
      const p = await data.groups!.create(otherTenantId, { name: "P" });
      const q = await data.groups!.create(otherTenantId, { name: "Q" });
      await groups.setParent(otherTenantId, q.id, p.id);
      const otherRows = (await closure(otherTenantId)).length;

      expect(await data.tenants.remove(tenantId)).toBe(true);

      expect(await closure(tenantId)).toEqual([]);
      expect(await closure(otherTenantId)).toHaveLength(otherRows);
    });
  });
}
