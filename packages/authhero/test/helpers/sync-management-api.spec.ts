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
  ensureManagementApiScopes,
  formatSyncManagementApiResult,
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

  it("grants scopes that runtime code added to the resource server on its own", async () => {
    await ensureManagementApiScopes(data, TENANT, [
      "read:groups",
      "read:users",
    ]);
    expect(await definedScopes()).toContain("read:groups");
    expect(await definedScopes()).not.toContain("update:groups");
    expect(await held()).not.toContain("read:groups");

    const result = await syncManagementApi(data, { tenantId: TENANT });

    expect(result.adminRole.granted).toContain("read:groups");
    expect(result.adminRole.notGranted).toEqual([]);
    // Once offered, removing it is respected like any other permission.
    await revoke("read:groups");
    const again = await syncManagementApi(data, { tenantId: TENANT });
    expect(again.adminRole.notGranted).toEqual(["read:groups"]);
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

  it("grants nothing without the role, and still offers the scopes once it is there", async () => {
    const typo = await syncManagementApi(data, {
      tenantId: TENANT,
      adminRoleName: "Admins",
    });

    expect(typo.adminRole).toMatchObject({ found: false, granted: [] });
    expect(sorted(typo.resourceServer.added)).toEqual(sorted(NEW_SCOPES));
    expect(
      (await data.roles.list(TENANT, {})).roles.map((role) => role.name),
    ).not.toContain("Admins");

    await revoke("delete:users");
    const result = await syncManagementApi(data, { tenantId: TENANT });
    expect(sorted(result.adminRole.granted)).toEqual(sorted(NEW_GRANTED));
    expect(result.adminRole.notGranted).toEqual(["delete:users"]);
    expect((await server()).metadata ?? {}).toEqual({});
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
