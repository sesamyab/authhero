import { beforeEach, describe, expect, it } from "vitest";
import { Kysely, SqliteDialect } from "kysely";
import SQLite from "better-sqlite3";
import createAdapters, {
  Database,
  migrateToLatest,
} from "@authhero/kysely-adapter";
import type { DataAdapters } from "@authhero/adapter-interfaces";
import {
  MANAGEMENT_API_AUDIENCE,
  MANAGEMENT_API_SCOPES,
  seed,
  syncManagementApi,
} from "../../src";
import {
  formatSyncManagementApiResult,
  getOrCreateAdminRole,
  SENSITIVE_MANAGEMENT_SCOPES,
} from "../../src/helpers/sync-management-api";
import { getTestServer } from "../../../drizzle/test/helpers/test-server";

const TENANT = "control_plane";
const ALL = MANAGEMENT_API_SCOPES.map((scope) => scope.value);

const GROUP_SCOPES = ALL.filter((scope) => /:groups$/.test(scope));
// What an installation from before these scopes existed does not have.
const NEW_SCOPES = [
  ...GROUP_SCOPES,
  "update:logs",
  "access:all_organizations",
  "read:tenant_data",
  "read:tenant_data_credentials",
];
const NEW_SENSITIVE = [
  "access:all_organizations",
  "read:tenant_data_credentials",
];
const NEW_GRANTED = NEW_SCOPES.filter((s) => !NEW_SENSITIVE.includes(s));

const kyselyOn = (database: SQLite.Database) =>
  new Kysely<Database>({ dialect: new SqliteDialect({ database }) });

// The migrated, empty database: running all migrations per test is slow.
let migrated: Buffer | undefined;

async function kyselyAdapters(): Promise<DataAdapters> {
  if (!migrated) {
    const sqlite = new SQLite(":memory:");
    await migrateToLatest(kyselyOn(sqlite), false);
    migrated = sqlite.serialize();
  }
  return createAdapters(kyselyOn(new SQLite(migrated)));
}

const sorted = (values: Iterable<string>) => [...values].sort();

describe.each([
  ["kysely", kyselyAdapters],
  ["drizzle", async (): Promise<DataAdapters> => getTestServer().data],
])("syncManagementApi on %s", (_name, setup) => {
  let data: DataAdapters;

  const server = async () => {
    const { resource_servers } = await data.resourceServers.list(TENANT, {
      per_page: 500,
    });
    return resource_servers.find(
      (rs) => rs.identifier === MANAGEMENT_API_AUDIENCE,
    )!;
  };
  const definedScopes = async () =>
    (await server()).scopes!.map((scope) => scope.value);
  const adminRole = async () =>
    (await data.roles.list(TENANT, { per_page: 500 })).roles.find(
      (role) => role.name === "Tenant Admin",
    )!;
  const held = async () =>
    (
      await data.rolePermissions.list(TENANT, (await adminRole()).id, {
        per_page: 1000,
      })
    ).map((permission) => permission.permission_name);

  const permissions = (roleId: string, scopes: readonly string[]) =>
    scopes.map((scope) => ({
      role_id: roleId,
      resource_server_identifier: MANAGEMENT_API_AUDIENCE,
      permission_name: scope,
    }));
  const revoke = async (...scopes: string[]) => {
    const { id } = await adminRole();
    await data.rolePermissions.remove(TENANT, id, permissions(id, scopes));
  };
  const undefine = async (...scopes: string[]) => {
    const { id, scopes: defined } = await server();
    await data.resourceServers.update(TENANT, id!, {
      scopes: defined!.filter((scope) => !scopes.includes(scope.value)),
    });
  };

  /** Everything that a sync could change, to compare before and after. */
  const state = async () => {
    const { scopes, metadata, updated_at } = await server();
    return { scopes, metadata, updated_at, held: sorted(await held()) };
  };

  beforeEach(async () => {
    data = await setup();
    await seed(data, {
      adminUsername: "admin",
      adminPassword: "Passw0rd!x",
      createManagementClient: false,
      debug: false,
    });
    // Seeded by a version that did not know the new scopes.
    await undefine(...NEW_SCOPES);
    await revoke(...NEW_SCOPES);
  });

  it("adds the missing scopes to the resource server and grants all but the sensitive ones", async () => {
    const result = await syncManagementApi(data, { tenantId: TENANT });

    expect(result).toMatchObject({
      dryRun: false,
      upToDate: false,
      resourceServer: { found: true, inherited: false },
      adminRole: { found: true, name: "Tenant Admin", notGranted: [] },
    });
    expect(sorted(result.resourceServer.added)).toEqual(sorted(NEW_SCOPES));
    expect(sorted(result.adminRole.granted)).toEqual(sorted(NEW_GRANTED));
    expect(sorted(result.adminRole.withheld)).toEqual(sorted(NEW_SENSITIVE));

    expect(sorted(await definedScopes())).toEqual(sorted(ALL));
    expect(sorted(await held())).toEqual(
      sorted(ALL.filter((scope) => !NEW_SENSITIVE.includes(scope))),
    );
  });

  it("changes nothing on the second run, and keeps reporting what is withheld", async () => {
    await syncManagementApi(data, { tenantId: TENANT });
    const before = await state();

    const again = await syncManagementApi(data, { tenantId: TENANT });

    expect(again.upToDate).toBe(true);
    expect(again.resourceServer.added).toEqual([]);
    expect(again.adminRole.granted).toEqual([]);
    expect(sorted(again.adminRole.withheld)).toEqual(sorted(NEW_SENSITIVE));
    expect(await state()).toEqual(before);
  });

  it("keeps custom scopes, edited descriptions and other permissions", async () => {
    const { id, scopes } = await server();
    const edited = scopes!.map((scope) =>
      scope.value === "read:users"
        ? { ...scope, description: "Our own words" }
        : scope,
    );
    const custom = { value: "read:invoices", description: "Invoices" };
    await data.resourceServers.update(TENANT, id!, {
      scopes: [custom, ...edited],
      metadata: { owner: "platform" },
    });
    const role = await adminRole();
    await data.rolePermissions.assign(TENANT, role.id, [
      ...permissions(role.id, ["read:invoices"]),
      {
        role_id: role.id,
        resource_server_identifier: "https://api.example.com",
        permission_name: "read:groups",
      },
    ]);

    await syncManagementApi(data, { tenantId: TENANT });

    const after = await server();
    // Untouched and in the same order, with the new ones after them.
    expect(after.scopes!.slice(0, edited.length + 1)).toEqual([
      custom,
      ...edited,
    ]);
    expect(after.metadata).toEqual({ owner: "platform" });
    // One permission for another API with the name of a new management scope
    // does not count as holding the management scope.
    expect((await held()).filter((s) => s === "read:groups")).toHaveLength(2);
    expect(await held()).toContain("read:invoices");
  });

  it("does not grant a permission again that was removed from the role", async () => {
    await revoke("delete:users");

    const result = await syncManagementApi(data, { tenantId: TENANT });

    expect(result.adminRole.notGranted).toEqual(["delete:users"]);
    expect(await held()).not.toContain("delete:users");
    expect(await held()).toContain("read:groups");
  });

  it("does not grant a permission again that was removed after a sync granted it", async () => {
    await syncManagementApi(data, { tenantId: TENANT });
    await revoke("delete:groups");

    const result = await syncManagementApi(data, { tenantId: TENANT });

    expect(result.upToDate).toBe(true);
    expect(result.adminRole.notGranted).toEqual(["delete:groups"]);
    expect(await held()).not.toContain("delete:groups");
  });

  it("reports scopes that reached the resource server another way, and grants them with grantScopes", async () => {
    const { id, scopes } = await server();
    await data.resourceServers.update(TENANT, id!, {
      scopes: [...scopes!, { value: "read:groups" }],
    });
    await revoke("delete:users");

    const first = await syncManagementApi(data, { tenantId: TENANT });
    expect(sorted(first.adminRole.notGranted)).toEqual([
      "delete:users",
      "read:groups",
    ]);

    const second = await syncManagementApi(data, {
      tenantId: TENANT,
      grantScopes: ["read:groups", "read:tenant_data_credentials"],
    });
    expect(sorted(second.adminRole.granted)).toEqual([
      "read:groups",
      "read:tenant_data_credentials",
    ]);
    expect(second.adminRole.notGranted).toEqual(["delete:users"]);
    expect(second.adminRole.withheld).toEqual(["access:all_organizations"]);
    expect(await held()).toContain("read:tenant_data_credentials");
  });

  it("keeps scopes that were added while it granted the role", async () => {
    // Another writer gets in between the sync's first read and its write.
    const meanwhile: DataAdapters = {
      ...data,
      rolePermissions: {
        ...data.rolePermissions,
        assign: async (...args) => {
          const { id, scopes } = await server();
          await data.resourceServers.update(TENANT, id!, {
            scopes: [
              ...scopes!,
              { value: "read:groups", description: "Mine" },
              { value: "custom:scope", description: "Mine too" },
            ],
          });
          return data.rolePermissions.assign(...args);
        },
      },
    };
    await syncManagementApi(meanwhile, { tenantId: TENANT });

    const { scopes } = await server();
    expect(scopes!.filter((scope) => scope.value === "read:groups")).toEqual([
      { value: "read:groups", description: "Mine" },
    ]);
    expect(await definedScopes()).toEqual(
      expect.arrayContaining([...ALL, "custom:scope"]),
    );
  });

  it("gives the same result when two syncs overlap", async () => {
    // The second one starts from what the first one read, and writes last.
    const stale = await data.resourceServers.list(TENANT, { per_page: 500 });
    const overlapping: DataAdapters = {
      ...data,
      resourceServers: { ...data.resourceServers, list: async () => stale },
    };
    await syncManagementApi(data, { tenantId: TENANT });
    const after = { defined: await definedScopes(), held: await held() };
    await syncManagementApi(overlapping, { tenantId: TENANT });

    expect(sorted(await definedScopes())).toEqual(sorted(after.defined));
    expect(sorted(await held())).toEqual(sorted(after.held));
  });

  it("reports permissions the role already held but that only now take effect", async () => {
    const role = await adminRole();
    await data.rolePermissions.assign(
      TENANT,
      role.id,
      permissions(role.id, ["read:groups", "read:tenant_data_credentials"]),
    );

    const result = await syncManagementApi(data, { tenantId: TENANT });

    expect(sorted(result.adminRole.activated)).toEqual([
      "read:groups",
      "read:tenant_data_credentials",
    ]);
    expect(result.adminRole.withheld).toEqual(["access:all_organizations"]);
  });

  it("grants nothing without the role, and reports what to grant once it is there", async () => {
    const typo = await syncManagementApi(data, {
      tenantId: TENANT,
      adminRoleName: "Admins",
    });

    expect(typo.adminRole).toMatchObject({ found: false, granted: [] });
    expect(sorted(typo.resourceServer.added)).toEqual(sorted(NEW_SCOPES));
    expect(sorted(typo.adminRole.notGranted)).toEqual(sorted(NEW_GRANTED));
    expect(sorted(typo.adminRole.withheld)).toEqual(sorted(NEW_SENSITIVE));
    expect(formatSyncManagementApiResult(typo)).toContain("not found");
    expect(
      (await data.roles.list(TENANT, {})).roles.map((role) => role.name),
    ).not.toContain("Admins");

    await revoke("delete:users");
    const result = await syncManagementApi(data, {
      tenantId: TENANT,
      grantScopes: typo.adminRole.notGranted,
    });
    expect(sorted(result.adminRole.granted)).toEqual(sorted(NEW_GRANTED));
    expect(result.adminRole.notGranted).toEqual(["delete:users"]);
  });

  it("recovers when the resource server could not be updated after the role", async () => {
    const update = data.resourceServers.update;
    const failing: DataAdapters = {
      ...data,
      resourceServers: { ...data.resourceServers, update: async () => false },
    };
    await expect(
      syncManagementApi(failing, { tenantId: TENANT }),
    ).rejects.toThrow(/resource server/);
    expect(data.resourceServers.update).toBe(update);

    const result = await syncManagementApi(data, { tenantId: TENANT });
    expect(sorted(result.resourceServer.added)).toEqual(sorted(NEW_SCOPES));
    expect(result.adminRole.notGranted).toEqual([]);
    expect(await held()).toContain("read:groups");
  });

  it("leaves no admin role behind when its first grant fails, so a retry completes it", async () => {
    await data.roles.remove(TENANT, (await adminRole()).id);
    const details = { name: "Tenant Admin", description: "Admins" };
    let given: string | undefined;
    const failing: DataAdapters = {
      ...data,
      rolePermissions: {
        ...data.rolePermissions,
        assign: async (tenantId, roleId, scopes) => {
          given = roleId;
          await data.rolePermissions.assign(
            tenantId,
            roleId,
            scopes.slice(0, 10),
          );
          return false;
        },
      },
    };
    await expect(
      getOrCreateAdminRole(failing, TENANT, details),
    ).rejects.toThrow(/role/);
    expect(await adminRole()).toBeUndefined();
    expect(given).toBeDefined();
    expect(await data.rolePermissions.list(TENANT, given!)).toEqual([]);

    const retried = await getOrCreateAdminRole(data, TENANT, details);
    expect(retried.created).toBe(true);
    expect(sorted(await held())).toEqual(sorted(ALL));

    // From then on a permission that is missing stays off.
    await revoke("delete:users");
    const again = await getOrCreateAdminRole(data, TENANT, details);
    expect(again.created).toBe(false);
    expect(await held()).not.toContain("delete:users");
  });

  it("grants the scopes to a new admin role when the adapter picks its own id", async () => {
    await data.roles.remove(TENANT, (await adminRole()).id);
    let given: string | undefined;
    const ownIds: DataAdapters = {
      ...data,
      roles: {
        ...data.roles,
        create: (tenantId, { id, ...role }) => {
          given = id;
          return data.roles.create(tenantId, role);
        },
      },
    };
    await getOrCreateAdminRole(ownIds, TENANT, {
      name: "Tenant Admin",
      description: "Admins",
    });
    expect(sorted(await held())).toEqual(sorted(ALL));
    expect(given).toBeDefined();
    expect(await data.rolePermissions.list(TENANT, given!)).toEqual([]);
  });

  it("removes the new role again when it has its own id and cannot get the scopes", async () => {
    await data.roles.remove(TENANT, (await adminRole()).id);
    const granted: string[] = [];
    const failing: DataAdapters = {
      ...data,
      roles: {
        ...data.roles,
        create: (tenantId, { id: _, ...role }) =>
          data.roles.create(tenantId, role),
      },
      rolePermissions: {
        ...data.rolePermissions,
        // The second grant, to the id the adapter picked, stops halfway.
        assign: async (tenantId, roleId, scopes) => {
          granted.push(roleId);
          const part = granted.length > 1 ? scopes.slice(0, 10) : scopes;
          await data.rolePermissions.assign(tenantId, roleId, part);
          return granted.length === 1;
        },
      },
    };
    const details = { name: "Tenant Admin", description: "Admins" };
    await expect(
      getOrCreateAdminRole(failing, TENANT, details),
    ).rejects.toThrow(/role/);

    expect(await adminRole()).toBeUndefined();
    expect(granted).toHaveLength(2);
    for (const roleId of granted) {
      expect(await data.rolePermissions.list(TENANT, roleId)).toEqual([]);
    }
  });

  it("does not update the resource server when the grant fails", async () => {
    const failing: DataAdapters = {
      ...data,
      rolePermissions: { ...data.rolePermissions, assign: async () => false },
    };
    await expect(
      syncManagementApi(failing, { tenantId: TENANT }),
    ).rejects.toThrow(/role/);
    expect(await definedScopes()).not.toContain("read:groups");
  });

  it("writes nothing on a dry run, and reports the same as the real one", async () => {
    const before = await state();

    const dry = await syncManagementApi(data, {
      tenantId: TENANT,
      dryRun: true,
    });

    expect(await state()).toEqual(before);
    const real = await syncManagementApi(data, { tenantId: TENANT });
    expect({ ...dry, dryRun: false }).toEqual(real);
    expect(formatSyncManagementApiResult(dry)).toContain("would be synced");
  });

  it("reports a missing resource server and leaves creating it to the seed", async () => {
    await data.resourceServers.remove(TENANT, (await server()).id!);

    const result = await syncManagementApi(data, { tenantId: TENANT });

    expect(result.resourceServer).toMatchObject({ found: false, added: [] });
    expect(result.adminRole).toMatchObject({ found: true, granted: [] });
    expect(result.upToDate).toBe(false);
    expect(await server()).toBeUndefined();
    expect(await held()).not.toContain("read:groups");
    expect(formatSyncManagementApiResult(result)).toContain("Run the seed");
  });

  it("finds the resource server, the role and its permissions beyond the first page", async () => {
    // Remove and recreate both, so they come after the others.
    const role = await adminRole();
    const api = await server();
    const roleScopes = await held();
    await data.roles.remove(TENANT, role.id);
    await data.resourceServers.remove(TENANT, api.id!);
    for (let i = 0; i < 120; i++) {
      await data.roles.create(TENANT, { name: `Role ${i}` });
      await data.resourceServers.create(TENANT, {
        name: `API ${i}`,
        identifier: `${MANAGEMENT_API_AUDIENCE}:${i}`,
      });
    }
    await data.resourceServers.create(TENANT, {
      name: api.name,
      identifier: api.identifier,
      scopes: api.scopes,
    });
    const { id } = await data.roles.create(TENANT, { name: role.name });
    // More than one page of permissions in front of the management ones.
    const other = Array.from({ length: 1010 }, (_, i) => ({
      role_id: id,
      resource_server_identifier: "https://api.example.com",
      permission_name: `scope:${i}`,
    }));
    await data.rolePermissions.assign(TENANT, id, [
      ...other,
      ...permissions(id, roleScopes),
    ]);

    const result = await syncManagementApi(data, { tenantId: TENANT });

    expect(result.resourceServer.found).toBe(true);
    expect(result.adminRole.id).toBe(id);
    expect(result.adminRole.notGranted).toEqual([]);
    expect(sorted(result.adminRole.granted)).toEqual(sorted(NEW_GRANTED));
  }, 30_000);

  it("leaves a synced copy alone that inherits its scopes from the control plane", async () => {
    const { id } = await server();
    await data.resourceServers.update(TENANT, id!, {
      is_system: true,
      scopes: [],
    });

    const result = await syncManagementApi(data, { tenantId: TENANT });

    expect(result).toMatchObject({
      upToDate: true,
      resourceServer: { found: true, inherited: true, added: [] },
    });
    expect(await definedScopes()).toEqual([]);
  });

  it("syncs a control plane row that is published to other tenants", async () => {
    await data.resourceServers.update(TENANT, (await server()).id!, {
      is_system: true,
    });

    await syncManagementApi(data, { tenantId: TENANT });

    expect(await definedScopes()).toContain("read:groups");
  });

  it("refuses a scope in grantScopes that does not exist", async () => {
    await expect(
      syncManagementApi(data, {
        tenantId: TENANT,
        grantScopes: ["read:grups"],
      }),
    ).rejects.toThrow("read:grups");
  });

  it("runs as part of seed() when the Management API already exists", async () => {
    await revoke("delete:users");

    await seed(data, {
      adminUsername: "admin",
      adminPassword: "Passw0rd!x",
      createManagementClient: false,
      debug: false,
    });

    expect(sorted(await definedScopes())).toEqual(sorted(ALL));
    expect(await held()).toContain("read:groups");
    expect(await held()).not.toContain("delete:users");
    for (const scope of NEW_SENSITIVE) {
      expect(await held()).not.toContain(scope);
    }
  });
});

describe("the sensitive management scopes", () => {
  it("are all real scopes", () => {
    for (const scope of SENSITIVE_MANAGEMENT_SCOPES) {
      expect(ALL).toContain(scope);
    }
  });

  // Frozen on purpose. A scope that is added to MANAGEMENT_API_SCOPES reaches
  // everyone who holds the admin role on the next deploy unless it is listed
  // as sensitive, so this fails until someone decides: add the new scope to
  // SENSITIVE_MANAGEMENT_SCOPES, or update the snapshot to accept that it is
  // granted. The criteria are in the comment on that list.
  it("classifies every scope", () => {
    expect({
      withheld: sorted(SENSITIVE_MANAGEMENT_SCOPES),
      granted: sorted(
        ALL.filter((scope) => !SENSITIVE_MANAGEMENT_SCOPES.includes(scope)),
      ),
    }).toMatchSnapshot();
  });
});
