import { describe, it, expect } from "vitest";
import {
  DataAdapters,
  User,
  UserGroupsAdapter,
} from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { getAdminToken } from "../../helpers/token";

// GET /users/{id}/effective-permissions and /effective-roles (#1883 phase 2,
// AuthHero extensions). Every case runs against the adapter's single-query
// resolution and against the per-role fallback.

const TENANT_ID = "tenantId";
const API = "https://api.example.com/";
// Same identifier, different case: a separate audience.
const API_UPPER = "https://API.example.com/";
const OTHER_API = "https://other.example.com/";
const USER = "auth0|member";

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

function newUser(user_id: string): User {
  const now = new Date().toISOString();
  return {
    user_id,
    email: `${user_id.split("|")[1]}@example.com`,
    email_verified: true,
    provider: "auth0",
    connection: "Username-Password-Authentication",
    is_social: false,
    created_at: now,
    updated_at: now,
    last_ip: "",
    last_login: "",
    login_count: 0,
  };
}

/**
 * Company > Engineering, USER a member of Engineering.
 * - Direct permission API read:direct, and API read:shared directly.
 * - Direct role "admin": API read:shared, OTHER_API other:read.
 * - Engineering (depth 0): role "engineer": API read:shared, API write:eng.
 * - Company (depth 1): role "viewer": API_UPPER read:upper.
 * - Engineering in organization A: role "org-a": API write:org-a.
 */
async function seed(server: Server) {
  const { data } = server.env;
  for (const identifier of [API, API_UPPER, OTHER_API]) {
    await data.resourceServers.create(TENANT_ID, {
      name: identifier,
      identifier,
      scopes: [],
    });
  }
  await data.users.create(TENANT_ID, newUser(USER));
  const orgA = await data.organizations.create(TENANT_ID, { name: "a" });

  const role = async (
    name: string,
    permissions: Array<[string, string]>,
  ): Promise<string> => {
    const created = await data.roles.create(TENANT_ID, { name });
    await data.rolePermissions.assign(
      TENANT_ID,
      created.id,
      permissions.map(([resource_server_identifier, permission_name]) => ({
        role_id: created.id,
        resource_server_identifier,
        permission_name,
      })),
    );
    return created.id;
  };
  const admin = await role("admin", [
    [API, "read:shared"],
    [OTHER_API, "other:read"],
  ]);
  const engineer = await role("engineer", [
    [API, "read:shared"],
    [API, "write:eng"],
  ]);
  const viewer = await role("viewer", [[API_UPPER, "read:upper"]]);
  const orgRole = await role("org-a", [[API, "write:org-a"]]);

  for (const permission_name of ["read:direct", "read:shared"]) {
    await data.userPermissions.create(TENANT_ID, USER, {
      user_id: USER,
      resource_server_identifier: API,
      permission_name,
    });
  }
  await data.userRoles.create(TENANT_ID, USER, admin);

  const { groups, userGroups, groupRoles } = data;
  if (!groups?.setParent || !userGroups || !groupRoles) {
    throw new Error("the test adapter must implement nested groups");
  }
  const company = await groups.create(TENANT_ID, { name: "Company" });
  const engineering = await groups.create(TENANT_ID, { name: "Engineering" });
  await groups.setParent(TENANT_ID, engineering.id, company.id);
  await groupRoles.assign(TENANT_ID, company.id, [viewer]);
  await groupRoles.assign(TENANT_ID, engineering.id, [engineer]);
  await groupRoles.assign(TENANT_ID, engineering.id, [orgRole], orgA.id);
  await userGroups.assign(TENANT_ID, engineering.id, [USER]);

  return {
    orgA: orgA.id,
    roles: { admin, engineer, viewer, orgRole },
    company: company.id,
    engineering: engineering.id,
  };
}

async function body(response: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = await response.json();
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`expected an object, got ${JSON.stringify(parsed)}`);
  }
  return Object.fromEntries(Object.entries(parsed));
}

const paths = [
  ["single-query resolution", (data: DataAdapters) => data],
  ["per-role fallback", withoutResolution],
] as const;

describe.each(paths)("effective authorization (%s)", (_label, dataFor) => {
  async function setup() {
    // The management app reads the adapter given to init, so the fallback
    // variant wraps it there; fixtures are written through the full adapter.
    const server = await getTestServer({ wrapDataAdapter: dataFor });
    const token = await getAdminToken();
    const seeded = await seed(server);
    const get = (path: string) =>
      server.managementApp.request(
        path,
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`,
            "tenant-id": TENANT_ID,
          },
        },
        server.env,
      );
    return { ...seeded, get, data: server.env.data };
  }

  it("lists permissions with every source, ordered by audience then name", async () => {
    const { get, roles, company, engineering } = await setup();
    const response = await get(`/users/${USER}/effective-permissions`);
    expect(response.status).toBe(200);
    const result = await body(response);
    expect(result.next).toBeUndefined();
    expect(result.permissions).toEqual([
      {
        resource_server_identifier: API_UPPER,
        permission_name: "read:upper",
        sources: [
          {
            type: "role",
            role_id: roles.viewer,
            group_id: company,
            depth: 1,
          },
        ],
      },
      {
        resource_server_identifier: API,
        permission_name: "read:direct",
        sources: [{ type: "direct" }],
      },
      {
        resource_server_identifier: API,
        permission_name: "read:shared",
        sources: [
          { type: "direct" },
          { type: "role", role_id: roles.admin },
          {
            type: "role",
            role_id: roles.engineer,
            group_id: engineering,
            depth: 0,
          },
        ],
      },
      {
        resource_server_identifier: API,
        permission_name: "write:eng",
        sources: [
          {
            type: "role",
            role_id: roles.engineer,
            group_id: engineering,
            depth: 0,
          },
        ],
      },
      {
        resource_server_identifier: OTHER_API,
        permission_name: "other:read",
        sources: [{ type: "role", role_id: roles.admin }],
      },
    ]);
  });

  it("matches the audience exactly", async () => {
    const { get } = await setup();
    const lower = await body(
      await get(
        `/users/${USER}/effective-permissions?audience=${encodeURIComponent(API)}`,
      ),
    );
    const names = (list: unknown) =>
      (Array.isArray(list) ? list : []).map((p: { permission_name?: string }) =>
        String(p.permission_name),
      );
    expect(names(lower.permissions)).toEqual([
      "read:direct",
      "read:shared",
      "write:eng",
    ]);
    const upper = await body(
      await get(
        `/users/${USER}/effective-permissions?audience=${encodeURIComponent(API_UPPER)}`,
      ),
    );
    expect(names(upper.permissions)).toEqual(["read:upper"]);
  });

  it("adds organization-scoped assignments only for that organization", async () => {
    const { get, orgA, roles, engineering } = await setup();
    const query = `audience=${encodeURIComponent(API)}`;
    const tenantLevel = await body(
      await get(`/users/${USER}/effective-permissions?${query}`),
    );
    expect(JSON.stringify(tenantLevel)).not.toContain("write:org-a");

    const inOrg = await body(
      await get(
        `/users/${USER}/effective-permissions?${query}&organization_id=${orgA}`,
      ),
    );
    expect(inOrg.permissions).toContainEqual({
      resource_server_identifier: API,
      permission_name: "write:org-a",
      sources: [
        {
          type: "role",
          role_id: roles.orgRole,
          group_id: engineering,
          depth: 0,
        },
      ],
    });
  });

  it("pages with a checkpoint cursor", async () => {
    const { get } = await setup();
    const first = await body(
      await get(`/users/${USER}/effective-permissions?take=2`),
    );
    expect(Array.isArray(first.permissions) && first.permissions.length).toBe(
      2,
    );
    expect(typeof first.next).toBe("string");

    const seen = [
      ...(Array.isArray(first.permissions) ? first.permissions : []),
    ];
    let next = first.next;
    for (let i = 0; i < 5 && typeof next === "string"; i++) {
      const page = await body(
        await get(
          `/users/${USER}/effective-permissions?take=2&from=${encodeURIComponent(next)}`,
        ),
      );
      seen.push(...(Array.isArray(page.permissions) ? page.permissions : []));
      next = page.next;
    }
    expect(next).toBeUndefined();

    const all = await body(await get(`/users/${USER}/effective-permissions`));
    expect(seen).toEqual(all.permissions);
  });

  it("rejects a bad cursor or take", async () => {
    const { get } = await setup();
    const badCursor = await get(
      `/users/${USER}/effective-permissions?from=not-a-cursor`,
    );
    expect(badCursor.status).toBe(400);
    expect((await body(badCursor)).errorCode).toBe("invalid_query_string");
    expect((await get(`/users/${USER}/effective-roles?take=0`)).status).toBe(
      400,
    );
    expect((await get(`/users/${USER}/effective-roles?take=101`)).status).toBe(
      400,
    );
  });

  it("404s for an unknown user or organization", async () => {
    const { get } = await setup();
    const user = await get(`/users/auth0|nobody/effective-permissions`);
    expect(user.status).toBe(404);
    expect((await body(user)).errorCode).toBe("inexistent_user");
    const org = await get(
      `/users/${USER}/effective-roles?organization_id=org_missing`,
    );
    expect(org.status).toBe(404);
    expect((await body(org)).errorCode).toBe("inexistent_organization");
  });

  it("lists effective roles with sources, ordered by name", async () => {
    const { get, roles, company, engineering, orgA } = await setup();
    const result = await body(await get(`/users/${USER}/effective-roles`));
    expect(result.roles).toEqual([
      { id: roles.admin, name: "admin", sources: [{ type: "direct" }] },
      {
        id: roles.engineer,
        name: "engineer",
        sources: [{ type: "group", group_id: engineering, depth: 0 }],
      },
      {
        id: roles.viewer,
        name: "viewer",
        sources: [{ type: "group", group_id: company, depth: 1 }],
      },
    ]);

    const inOrg = await body(
      await get(`/users/${USER}/effective-roles?organization_id=${orgA}`),
    );
    expect(inOrg.roles).toContainEqual({
      id: roles.orgRole,
      name: "org-a",
      sources: [{ type: "group", group_id: engineering, depth: 0 }],
    });
  });

  it("filters effective roles to those granting the audience", async () => {
    const { get, roles } = await setup();
    const ids = async (audience: string) => {
      const result = await body(
        await get(
          `/users/${USER}/effective-roles?audience=${encodeURIComponent(audience)}`,
        ),
      );
      return (Array.isArray(result.roles) ? result.roles : []).map(
        (role: { id?: string }) => String(role.id),
      );
    };
    expect(await ids(OTHER_API)).toEqual([roles.admin]);
    expect(await ids(API_UPPER)).toEqual([roles.viewer]);
    expect(await ids(API)).toEqual([roles.admin, roles.engineer]);
  });

  it("follows group moves and deletes immediately", async () => {
    const { get, data, company, engineering } = await setup();
    const names = async () => {
      const result = await body(await get(`/users/${USER}/effective-roles`));
      return (Array.isArray(result.roles) ? result.roles : []).map(
        (role: { name?: string }) => String(role.name),
      );
    };
    expect(await names()).toEqual(["admin", "engineer", "viewer"]);

    await data.groups?.setParent?.(TENANT_ID, engineering, null);
    expect(await names()).toEqual(["admin", "engineer"]);

    await data.groups?.setParent?.(TENANT_ID, engineering, company);
    expect(await names()).toEqual(["admin", "engineer", "viewer"]);

    await data.groups?.remove(TENANT_ID, company, { recursive: true });
    expect(await names()).toEqual(["admin"]);
  });
});
