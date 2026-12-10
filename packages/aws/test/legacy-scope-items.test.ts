import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import {
  getTestServer,
  clearTestData,
  teardownTestServer,
} from "./helpers/test-server";
import { userPermissionKeys, userRoleKeys } from "../src/keys";

const TENANT = "tenantId";
const USER = "email|legacy";
const ORG = "org-legacy";

// Organization-scoped assignments written by releases before GSI1 attributes
// were added sit only in their organization partition. Every-scope reads must
// still return them.
describe("legacy organization-scoped assignments (aws)", () => {
  let data: Awaited<ReturnType<typeof getTestServer>>["data"];
  let client: Awaited<ReturnType<typeof getTestServer>>["client"];
  let tableName: string;

  beforeEach(async () => {
    ({ data, client, tableName } = await getTestServer());
    await data.tenants.create({
      id: TENANT,
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });
    await data.userOrganizations.create(TENANT, {
      user_id: USER,
      organization_id: ORG,
    });
  });

  afterEach(async () => {
    await clearTestData();
  });

  afterAll(async () => {
    await teardownTestServer();
  });

  async function putLegacy(item: Record<string, unknown>) {
    const now = new Date().toISOString();
    await client.send(
      new PutCommand({
        TableName: tableName,
        Item: { ...item, created_at: now, updated_at: now },
      }),
    );
  }

  it("returns old-shape organization permissions in every-scope reads", async () => {
    await putLegacy({
      PK: userPermissionKeys.pk(TENANT, USER, ORG),
      SK: userPermissionKeys.sk("https://api.example.com", "read:legacy"),
      entityType: "USER_PERMISSION",
      tenant_id: TENANT,
      user_id: USER,
      organization_id: ORG,
      resource_server_identifier: "https://api.example.com",
      permission_name: "read:legacy",
    });
    await data.userPermissions.create(TENANT, USER, {
      user_id: USER,
      resource_server_identifier: "https://api.example.com",
      permission_name: "read:tenant",
    });

    const all = await data.userPermissions.list(TENANT, USER);
    expect(
      all.map((p) => [p.permission_name, p.organization_id ?? ""]).sort(),
    ).toEqual([
      ["read:legacy", ORG],
      ["read:tenant", ""],
    ]);

    const page = await data.userPermissions.listCheckpoint!(TENANT, USER, {
      take: 10,
    });
    expect(page.permissions.map((p) => p.permission_name).sort()).toEqual([
      "read:legacy",
      "read:tenant",
    ]);

    // Writing the same assignment again in the new shape does not duplicate it.
    await data.userPermissions.create(
      TENANT,
      USER,
      {
        user_id: USER,
        resource_server_identifier: "https://api.example.com",
        permission_name: "read:legacy",
      },
      ORG,
    );
    expect(await data.userPermissions.list(TENANT, USER)).toHaveLength(2);
  });

  it("returns old-shape organization roles in every-scope reads", async () => {
    const legacyRole = await data.roles.create(TENANT, { name: "legacy" });
    const tenantRole = await data.roles.create(TENANT, { name: "tenant" });
    await putLegacy({
      PK: userRoleKeys.pk(TENANT, USER, ORG),
      SK: userRoleKeys.sk(legacyRole.id),
      entityType: "USER_ROLE",
      tenant_id: TENANT,
      user_id: USER,
      organization_id: ORG,
      role_id: legacyRole.id,
    });
    await data.userRoles.create(TENANT, USER, tenantRole.id);

    const all = await data.userRoles.list(TENANT, USER);
    expect(all.map((r) => r.name).sort()).toEqual(["legacy", "tenant"]);

    const page = await data.userRoles.listCheckpoint!(TENANT, USER, {
      take: 10,
    });
    expect(page.roles.map((r) => r.name).sort()).toEqual(["legacy", "tenant"]);

    await data.userRoles.create(TENANT, USER, legacyRole.id, ORG);
    expect(await data.userRoles.list(TENANT, USER)).toHaveLength(2);
  });
});
