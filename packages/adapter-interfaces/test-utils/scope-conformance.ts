/**
 * Shared conformance suite for the organization scope argument of
 * `userPermissions` and `userRoles`.
 *
 * Both adapters take an optional organization id on `list` and
 * `listCheckpoint`, and every adapter must read it the same way:
 *
 *   - `undefined` — every scope (tenant-level and all organizations)
 *   - `""`        — tenant-level only
 *   - `"<id>"`    — that organization only
 *
 * Token issuance and the global Management API checks pass `""` to read
 * tenant-level grants, so an adapter that widens `""` lets organization-scoped
 * grants apply outside their organization (#1885, #1198). Each adapter package
 * runs this from its own test directory against its own storage engine:
 *
 *   defineScopeConformance({ describe, it, expect, name, setup });
 *
 * The test functions are injected so this file needs no test-runner
 * dependency. It lives outside `src/` and is not part of the published bundle.
 */
import type { DataAdapters } from "../src";

export interface ScopeConformanceOptions {
  describe: (name: string, fn: () => void) => void;
  it: (name: string, fn: () => Promise<void>) => void;
  expect: (actual: unknown) => any;
  /** Adapter name, used in the suite title. */
  name: string;
  /** Returns a fresh, empty data layer with `tenantId` already created. */
  setup: () => Promise<{ data: DataAdapters; tenantId: string }>;
}

const API = "https://api.example.com/";
const USER = "auth0|scope-user";

async function seedUser(data: DataAdapters, tenantId: string) {
  await data.users.create(tenantId, {
    user_id: USER,
    email: "scope-user@example.com",
    email_verified: true,
    provider: "auth0",
    connection: "Username-Password-Authentication",
    is_social: false,
  });
}

const sorted = (values: string[]) => [...values].sort();

export function defineScopeConformance(options: ScopeConformanceOptions) {
  const { describe, it, expect, name, setup } = options;

  describe(`organization scope conformance (${name})`, () => {
    async function seedPermissions() {
      const { data, tenantId } = await setup();
      await seedUser(data, tenantId);
      await data.organizations.create(tenantId, { id: "org_a", name: "a" });
      await data.organizations.create(tenantId, { id: "org_b", name: "b" });

      await data.userPermissions.create(tenantId, USER, {
        user_id: USER,
        resource_server_identifier: API,
        permission_name: "read:tenant",
      });
      await data.userPermissions.create(
        tenantId,
        USER,
        {
          user_id: USER,
          resource_server_identifier: API,
          permission_name: "write:org-a",
        },
        "org_a",
      );
      // Scope given only on the permission (how tenant import calls create).
      await data.userPermissions.create(tenantId, USER, {
        user_id: USER,
        resource_server_identifier: API,
        permission_name: "write:org-b",
        organization_id: "org_b",
      });
      return { data, tenantId };
    }

    async function seedRoles() {
      const { data, tenantId } = await setup();
      await seedUser(data, tenantId);
      await data.organizations.create(tenantId, { id: "org_a", name: "a" });
      const tenantRole = await data.roles.create(tenantId, {
        name: "tenant-role",
      });
      const orgRole = await data.roles.create(tenantId, { name: "org-role" });
      await data.userRoles.create(tenantId, USER, tenantRole.id, "");
      await data.userRoles.create(tenantId, USER, orgRole.id, "org_a");
      return { data, tenantId, tenantRole, orgRole };
    }

    it("userPermissions.list honors undefined / '' / '<org>'", async () => {
      const { data, tenantId } = await seedPermissions();
      const names = async (org?: string) =>
        sorted(
          (await data.userPermissions.list(tenantId, USER, undefined, org)).map(
            (p) => p.permission_name,
          ),
        );

      expect(await names(undefined)).toEqual([
        "read:tenant",
        "write:org-a",
        "write:org-b",
      ]);
      expect(await names("")).toEqual(["read:tenant"]);
      expect(await names("org_a")).toEqual(["write:org-a"]);
      expect(await names("org_b")).toEqual(["write:org-b"]);
      expect(await names("org_missing")).toEqual([]);
    });

    it("userPermissions.list reports the scope on each row", async () => {
      const { data, tenantId } = await seedPermissions();
      const rows = await data.userPermissions.list(tenantId, USER);
      const byName = new Map(
        rows.map((p) => [p.permission_name, p.organization_id]),
      );
      expect(byName.get("read:tenant")).toBeUndefined();
      expect(byName.get("write:org-a")).toBe("org_a");
      expect(byName.get("write:org-b")).toBe("org_b");
    });

    it("userPermissions.listCheckpoint honors undefined / '' / '<org>'", async () => {
      const { data, tenantId } = await seedPermissions();
      const walk = async (org?: string) => {
        const seen: string[] = [];
        let from: string | undefined;
        for (let pages = 0; pages < 10; pages++) {
          const res = await data.userPermissions.listCheckpoint!(
            tenantId,
            USER,
            { take: 1, from },
            org,
          );
          seen.push(...res.permissions.map((p) => p.permission_name));
          if (!res.next || res.permissions.length === 0) break;
          from = res.next;
        }
        return sorted(seen);
      };

      expect(await walk(undefined)).toEqual([
        "read:tenant",
        "write:org-a",
        "write:org-b",
      ]);
      expect(await walk("")).toEqual(["read:tenant"]);
      expect(await walk("org_a")).toEqual(["write:org-a"]);
    });

    it("userPermissions.create keeps an explicit tenant-level scope", async () => {
      const { data, tenantId } = await setup();
      await seedUser(data, tenantId);
      // The organization argument wins over permission.organization_id, even
      // when it is "".
      await data.userPermissions.create(
        tenantId,
        USER,
        {
          user_id: USER,
          resource_server_identifier: API,
          permission_name: "read:explicit",
          organization_id: "org_a",
        },
        "",
      );
      const tenantLevel = await data.userPermissions.list(
        tenantId,
        USER,
        undefined,
        "",
      );
      expect(tenantLevel.map((p) => p.permission_name)).toEqual([
        "read:explicit",
      ]);
    });

    it("keeps assignments apart when ids contain separators", async () => {
      const { data, tenantId } = await setup();
      await seedUser(data, tenantId);
      await data.userPermissions.create(
        tenantId,
        USER,
        {
          user_id: USER,
          resource_server_identifier: API,
          permission_name: "read#org_a",
        },
        "org_b",
      );
      await data.userPermissions.create(
        tenantId,
        USER,
        {
          user_id: USER,
          resource_server_identifier: API,
          permission_name: "read",
        },
        "org_a#org_b",
      );
      const all = await data.userPermissions.list(tenantId, USER);
      expect(
        sorted(all.map((p) => `${p.permission_name}@${p.organization_id}`)),
      ).toEqual(["read#org_a@org_b", "read@org_a#org_b"]);
    });

    it("userPermissions.remove only removes the given scope", async () => {
      const { data, tenantId } = await seedPermissions();
      await data.userPermissions.create(
        tenantId,
        USER,
        {
          user_id: USER,
          resource_server_identifier: API,
          permission_name: "read:tenant",
        },
        "org_a",
      );
      await data.userPermissions.remove(
        tenantId,
        USER,
        { resource_server_identifier: API, permission_name: "read:tenant" },
        "org_a",
      );
      const tenantLevel = await data.userPermissions.list(
        tenantId,
        USER,
        undefined,
        "",
      );
      expect(tenantLevel.map((p) => p.permission_name)).toEqual([
        "read:tenant",
      ]);
      const orgA = await data.userPermissions.list(
        tenantId,
        USER,
        undefined,
        "org_a",
      );
      expect(orgA.map((p) => p.permission_name)).toEqual(["write:org-a"]);
    });

    it("userRoles.list honors undefined / '' / '<org>'", async () => {
      const { data, tenantId, tenantRole, orgRole } = await seedRoles();
      const ids = async (org?: string) =>
        sorted(
          (await data.userRoles.list(tenantId, USER, undefined, org)).map(
            (r) => r.id,
          ),
        );

      expect(await ids(undefined)).toEqual(sorted([tenantRole.id, orgRole.id]));
      expect(await ids("")).toEqual([tenantRole.id]);
      expect(await ids("org_a")).toEqual([orgRole.id]);
      expect(await ids("org_missing")).toEqual([]);
    });

    it("userRoles.listCheckpoint honors undefined / '' / '<org>'", async () => {
      const { data, tenantId, tenantRole, orgRole } = await seedRoles();
      // The same role held in two scopes is one row in checkpoint mode.
      await data.userRoles.create(tenantId, USER, tenantRole.id, "org_a");
      const walk = async (org?: string) => {
        const seen: string[] = [];
        let from: string | undefined;
        for (let pages = 0; pages < 10; pages++) {
          const res = await data.userRoles.listCheckpoint!(
            tenantId,
            USER,
            { take: 1, from },
            org,
          );
          seen.push(...res.roles.map((r) => r.id));
          if (!res.next || res.roles.length === 0) break;
          from = res.next;
        }
        return sorted(seen);
      };

      expect(await walk(undefined)).toEqual(
        sorted([tenantRole.id, orgRole.id]),
      );
      expect(await walk("")).toEqual([tenantRole.id]);
      expect(await walk("org_a")).toEqual(sorted([tenantRole.id, orgRole.id]));
    });
  });
}
