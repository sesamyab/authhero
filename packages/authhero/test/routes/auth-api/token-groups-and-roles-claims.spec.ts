import { describe, it, expect } from "vitest";
import {
  AuthorizationResponseType,
  DataAdapters,
  ResourceServerOptions,
  UserGroupsAdapter,
} from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { getAdminToken } from "../../helpers/token";
import { parseJWT } from "../../../src/utils/jwt";

// #1883 phase 2, AuthHero extensions on user access tokens:
// - `groups` (RFC 9068 §2.2.3.1): the user's group names plus every ancestor
//   group, when the resource server (or the tenant default) turns it on.
// - `max_permissions_in_token`: above the cap the token carries `roles`
//   instead of `permissions`.
// Every case runs on the single-query resolution and the per-role fallback.

const TENANT_ID = "tenantId";
const API = "https://claims-api.example.com/";
const USER = "email|claims-user";

type Server = Awaited<ReturnType<typeof getTestServer>>;

/** The same data layer without the single-statement resolution methods. */
function withoutResolution(data: DataAdapters): DataAdapters {
  const userGroups = data.userGroups;
  if (!userGroups) return data;
  const reduced: UserGroupsAdapter = {
    assign: userGroups.assign,
    remove: userGroups.remove,
    listMembers: userGroups.listMembers,
    listGroups: userGroups.listGroups,
  };
  return { ...data, userGroups: reduced };
}

/**
 * Company > Engineering, the user a member of Engineering.
 * - Engineering: role "engineer" (read:a, read:b, read:c).
 * - Company in organization A: role "org-a-admin" (write:a).
 * - Direct permission read:d.
 */
async function seed(server: Server, options: ResourceServerOptions) {
  const { data } = server.env;
  await data.resourceServers.create(TENANT_ID, {
    name: "Claims API",
    identifier: API,
    scopes: ["read:a", "read:b", "read:c", "read:d", "write:a"].map(
      (value) => ({ value }),
    ),
    options,
  });
  await data.users.create(TENANT_ID, {
    user_id: USER,
    email: "claims@example.com",
    provider: "email",
    connection: "email",
    email_verified: true,
    is_social: false,
  });
  await data.userPermissions.create(TENANT_ID, USER, {
    user_id: USER,
    resource_server_identifier: API,
    permission_name: "read:d",
  });
  const orgA = await data.organizations.create(TENANT_ID, { name: "a" });
  await data.userOrganizations.create(TENANT_ID, {
    user_id: USER,
    organization_id: orgA.id,
  });

  const role = async (name: string, permissions: string[]) => {
    const created = await data.roles.create(TENANT_ID, { name });
    await data.rolePermissions.assign(
      TENANT_ID,
      created.id,
      permissions.map((permission_name) => ({
        role_id: created.id,
        resource_server_identifier: API,
        permission_name,
      })),
    );
    return created.id;
  };
  const engineer = await role("engineer", ["read:a", "read:b", "read:c"]);
  const orgAdmin = await role("org-a-admin", ["write:a"]);

  const { groups, userGroups, groupRoles } = data;
  if (!groups?.setParent || !userGroups || !groupRoles) {
    throw new Error("the test adapter must implement nested groups");
  }
  const company = await groups.create(TENANT_ID, { name: "Company" });
  const engineering = await groups.create(TENANT_ID, { name: "Engineering" });
  await groups.setParent(TENANT_ID, engineering.id, company.id);
  await groupRoles.assign(TENANT_ID, engineering.id, [engineer]);
  await groupRoles.assign(TENANT_ID, company.id, [orgAdmin], orgA.id);
  await userGroups.assign(TENANT_ID, engineering.id, [USER]);
  return { orgA: orgA.id, company: company.id, engineering: engineering.id };
}

let codeCounter = 0;

/** Mint an access token for USER through the authorization_code grant. */
async function mint(
  server: Server,
  organization?: { id: string; name: string },
): Promise<Record<string, unknown>> {
  const { data } = server.env;
  const loginSession = await data.loginSessions.create(TENANT_ID, {
    authParams: {
      client_id: "clientId",
      audience: API,
      scope: "openid",
      redirect_uri: "https://example.com/callback",
      response_type: AuthorizationResponseType.CODE,
      ...(organization ? { organization: organization.id } : {}),
    },
    expires_at: new Date(Date.now() + 600000).toISOString(),
    csrf_token: "csrf",
  });
  const code_id = `claims-code-${++codeCounter}`;
  await data.codes.create(TENANT_ID, {
    code_id,
    user_id: USER,
    code_type: "authorization_code",
    login_id: loginSession.id,
    expires_at: new Date(Date.now() + 600000).toISOString(),
    redirect_uri: "https://example.com/callback",
  });
  const response = await server.oauthApp.request(
    "/oauth/token",
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: "clientId",
        client_secret: "clientSecret",
        code: code_id,
        redirect_uri: "https://example.com/callback",
      }).toString(),
    },
    server.env,
  );
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  const token =
    typeof body === "object" && body !== null && "access_token" in body
      ? String(body.access_token)
      : "";
  const payload = parseJWT(token)?.payload;
  if (typeof payload !== "object" || payload === null) {
    throw new Error("no access token payload");
  }
  return Object.fromEntries(Object.entries(payload));
}

const sorted = (value: unknown) =>
  Array.isArray(value) ? [...value].map(String).sort() : value;

const RBAC: ResourceServerOptions = {
  enforce_policies: true,
  token_dialect: "access_token_authz",
};

describe.each([
  ["single-query resolution", (data: DataAdapters) => data],
  ["per-role fallback", withoutResolution],
] as const)("groups and roles claims (%s)", (_label, wrap) => {
  const server = () => getTestServer({ wrapDataAdapter: wrap });

  it("emits neither claim by default", async () => {
    const s = await server();
    await seed(s, RBAC);
    const payload = await mint(s);
    expect(payload.groups).toBeUndefined();
    expect(payload.roles).toBeUndefined();
    expect(sorted(payload.permissions)).toEqual([
      "read:a",
      "read:b",
      "read:c",
      "read:d",
    ]);
  });

  it("adds group names with their ancestors when the API asks for them", async () => {
    const s = await server();
    await seed(s, { ...RBAC, include_groups_claim: true });
    const payload = await mint(s);
    expect(payload.groups).toEqual(["Company", "Engineering"]);
  });

  it("adds the groups claim without RBAC too", async () => {
    const s = await server();
    await seed(s, { include_groups_claim: true });
    const payload = await mint(s);
    expect(payload.groups).toEqual(["Company", "Engineering"]);
    expect(payload.permissions).toBeUndefined();
  });

  it("follows the tenant default unless the API overrides it", async () => {
    const s = await server();
    await s.env.data.tenants.update(TENANT_ID, {
      flags: { include_groups_claim: true },
    });
    await seed(s, RBAC);
    expect((await mint(s)).groups).toEqual(["Company", "Engineering"]);

    const rs = await s.env.data.resourceServers.list(TENANT_ID);
    const api = rs.resource_servers.find((r) => r.identifier === API);
    if (!api?.id) throw new Error("resource server missing");
    await s.env.data.resourceServers.update(TENANT_ID, api.id, {
      options: { ...RBAC, include_groups_claim: false },
    });
    expect((await mint(s)).groups).toBeUndefined();
  });

  it("follows group moves in the next token", async () => {
    const s = await server();
    const { engineering } = await seed(s, {
      ...RBAC,
      include_groups_claim: true,
    });
    await s.env.data.groups?.setParent?.(TENANT_ID, engineering, null);
    expect((await mint(s)).groups).toEqual(["Engineering"]);
  });

  it("swaps permissions for roles above the cap", async () => {
    const s = await server();
    await seed(s, { ...RBAC, max_permissions_in_token: 3 });
    const payload = await mint(s);
    expect(payload.permissions).toBeUndefined();
    // read:d is a direct permission: no role carries it, so it is only
    // visible through GET /users/{id}/effective-permissions.
    expect(payload.roles).toEqual(["engineer"]);
  });

  it("clears the cap and the groups override when they are set to null", async () => {
    const s = await server();
    await s.env.data.tenants.update(TENANT_ID, {
      flags: { include_groups_claim: true },
    });
    await seed(s, {
      ...RBAC,
      include_groups_claim: false,
      max_permissions_in_token: 3,
    });
    const before = await mint(s);
    expect(before.permissions).toBeUndefined();
    expect(before.groups).toBeUndefined();

    // Options are merged on update, so null is the only way to unset one.
    const rs = await s.env.data.resourceServers.list(TENANT_ID);
    const api = rs.resource_servers.find((r) => r.identifier === API);
    if (!api?.id) throw new Error("resource server missing");
    const token = await getAdminToken();
    const response = await s.managementApp.request(
      `/resource-servers/${api.id}`,
      {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": TENANT_ID,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          options: {
            max_permissions_in_token: null,
            include_groups_claim: null,
          },
        }),
      },
      s.env,
    );
    expect(response.status, await response.text()).toBe(200);

    const after = await mint(s);
    expect(after.roles).toBeUndefined();
    expect(sorted(after.permissions)).toEqual([
      "read:a",
      "read:b",
      "read:c",
      "read:d",
    ]);
    // The API no longer overrides the tenant default.
    expect(after.groups).toEqual(["Company", "Engineering"]);
  });

  it("keeps permissions at or below the cap", async () => {
    const s = await server();
    await seed(s, { ...RBAC, max_permissions_in_token: 4 });
    const payload = await mint(s);
    expect(payload.roles).toBeUndefined();
    expect(sorted(payload.permissions)).toEqual([
      "read:a",
      "read:b",
      "read:c",
      "read:d",
    ]);
  });

  it("lists organization roles in the roles claim only in that organization", async () => {
    const s = await server();
    const { orgA } = await seed(s, { ...RBAC, max_permissions_in_token: 0 });
    expect((await mint(s)).roles).toEqual(["engineer"]);
    expect((await mint(s, { id: orgA, name: "a" })).roles).toEqual([
      "engineer",
      "org-a-admin",
    ]);
  });
});
