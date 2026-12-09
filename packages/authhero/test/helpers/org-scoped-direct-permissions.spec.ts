import { describe, it, expect } from "vitest";
import { Context } from "hono";
import { GrantType } from "@authhero/adapter-interfaces";
import { calculateScopesAndPermissions } from "../../src/helpers/scopes-permissions";
import { getTestServer } from "./test-server";
import { Bindings, Variables } from "../../src/types";

// #1885: a permission assigned directly to a user within an organization
// (user_permissions.organization_id = '<org>') applies only in tokens for that
// organization.

const TENANT_ID = "tenantId";
const AUDIENCE = "https://api.example.com/";
const USER_ID = "auth0|scoped-user";

type Env = Awaited<ReturnType<typeof getTestServer>>["env"];

function makeCtx(
  env: Env,
): Context<{ Bindings: Bindings; Variables: Variables }> {
  return { env, var: {} } as Context<{
    Bindings: Bindings;
    Variables: Variables;
  }>;
}

async function seed(env: Env) {
  await env.data.resourceServers.create(TENANT_ID, {
    name: "Example API",
    identifier: AUDIENCE,
    scopes: [
      { value: "read:tenant", description: "Tenant-level" },
      { value: "write:org-only", description: "Org-only" },
    ],
    options: { enforce_policies: true, token_dialect: "access_token_authz" },
  });
  await env.data.users.create(TENANT_ID, {
    user_id: USER_ID,
    email: "scoped-user@example.com",
    email_verified: true,
    connection: "Username-Password-Authentication",
    provider: "auth0",
    is_social: false,
  });
  const organization = await env.data.organizations.create(TENANT_ID, {
    name: "acme",
  });
  await env.data.userOrganizations.create(TENANT_ID, {
    user_id: USER_ID,
    organization_id: organization.id,
  });
  await env.data.userPermissions.create(TENANT_ID, USER_ID, {
    user_id: USER_ID,
    resource_server_identifier: AUDIENCE,
    permission_name: "read:tenant",
  });
  await env.data.userPermissions.create(
    TENANT_ID,
    USER_ID,
    {
      user_id: USER_ID,
      resource_server_identifier: AUDIENCE,
      permission_name: "write:org-only",
    },
    organization.id,
  );
  return { organization };
}

describe("organization-scoped direct permissions (#1885)", () => {
  it("are left out of a token without an organization", async () => {
    const { env } = await getTestServer();
    await seed(env);

    const result = await calculateScopesAndPermissions(makeCtx(env), {
      grantType: GrantType.AuthorizationCode,
      tenantId: TENANT_ID,
      clientId: "clientId",
      userId: USER_ID,
      audience: AUDIENCE,
      requestedScopes: ["read:tenant", "write:org-only"],
    });

    expect(result.permissions).toEqual(["read:tenant"]);
  });

  it("are included, with tenant-level ones, in a token for their organization", async () => {
    const { env } = await getTestServer();
    const { organization } = await seed(env);

    const result = await calculateScopesAndPermissions(makeCtx(env), {
      grantType: GrantType.AuthorizationCode,
      tenantId: TENANT_ID,
      clientId: "clientId",
      userId: USER_ID,
      audience: AUDIENCE,
      requestedScopes: ["read:tenant", "write:org-only"],
      organizationId: organization.id,
    });

    // Org tokens read direct permissions for "" and the token's organization,
    // the same scope rule as roles (#1883).
    expect([...result.permissions].sort()).toEqual([
      "read:tenant",
      "write:org-only",
    ]);
  });

  it("are not returned for a tenant-level lookup", async () => {
    const { env } = await getTestServer();
    await seed(env);

    const tenantLevel = await env.data.userPermissions.list(
      TENANT_ID,
      USER_ID,
      undefined,
      "",
    );
    expect(tenantLevel.map((p) => p.permission_name)).toEqual(["read:tenant"]);
  });
});
