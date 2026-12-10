import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import {
  CodeExecutor,
  DataAdapters,
  GrantType,
  User,
  UserGroupsAdapter,
} from "@authhero/adapter-interfaces";
import { calculateScopesAndPermissions } from "../../src/helpers/scopes-permissions";
import { postUserLoginHook } from "../../src/hooks";
import {
  resolveUserPermissionNames,
  resolveUserRoles,
} from "../../src/helpers/effective-authorization";
import { Bindings, Variables } from "../../src/types";
import { getTestServer } from "./test-server";

// #1883: roles assigned to a group reach its members' tokens and
// event.authorization.roles, under the same scope rule as direct roles.

const TENANT_ID = "tenantId";
const AUDIENCE = "https://api.example.com/";
const MEMBER = "auth0|group-member";
const OTHER_ORG_MEMBER = "auth0|org-b-only";

type Env = Awaited<ReturnType<typeof getTestServer>>["env"];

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

async function seed(env: Env) {
  const { data } = env;
  await data.resourceServers.create(TENANT_ID, {
    name: "Example API",
    identifier: AUDIENCE,
    scopes: [
      { value: "read:a", description: "Tenant-level, through the group" },
      { value: "write:org-a", description: "Org A, through the group" },
      { value: "write:org-b", description: "Org B, through the group" },
      { value: "read:direct", description: "Direct role" },
    ],
    options: { enforce_policies: true, token_dialect: "access_token_authz" },
  });
  await data.users.create(TENANT_ID, newUser(MEMBER));
  await data.users.create(TENANT_ID, newUser(OTHER_ORG_MEMBER));

  const orgA = await data.organizations.create(TENANT_ID, { name: "a" });
  const orgB = await data.organizations.create(TENANT_ID, { name: "b" });
  for (const organization_id of [orgA.id, orgB.id]) {
    await data.userOrganizations.create(TENANT_ID, {
      user_id: MEMBER,
      organization_id,
    });
  }
  await data.userOrganizations.create(TENANT_ID, {
    user_id: OTHER_ORG_MEMBER,
    organization_id: orgB.id,
  });

  const roleWith = async (name: string, permission_name: string) => {
    const role = await data.roles.create(TENANT_ID, { name });
    await data.rolePermissions.assign(TENANT_ID, role.id, [
      {
        role_id: role.id,
        resource_server_identifier: AUDIENCE,
        permission_name,
      },
    ]);
    return role.id;
  };
  const viewer = await roleWith("viewer", "read:a");
  const editorA = await roleWith("editor-a", "write:org-a");
  const editorB = await roleWith("editor-b", "write:org-b");
  const direct = await roleWith("direct-role", "read:direct");
  await data.userRoles.create(TENANT_ID, MEMBER, direct, "");

  const { groups, userGroups, groupRoles } = data;
  if (!groups || !userGroups || !groupRoles) {
    throw new Error("the test adapter must implement groups");
  }
  const group = await groups.create(TENANT_ID, { name: "Ops" });
  await userGroups.assign(TENANT_ID, group.id, [MEMBER, OTHER_ORG_MEMBER]);
  await groupRoles.assign(TENANT_ID, group.id, [viewer]);
  await groupRoles.assign(TENANT_ID, group.id, [editorA], orgA.id);
  await groupRoles.assign(TENANT_ID, group.id, [editorB], orgB.id);

  return { orgA, orgB };
}

/** Runs calculateScopesAndPermissions on a real request context. */
async function tokenPermissions(
  env: Env,
  userId: string,
  organizationId?: string,
): Promise<{ status: number; permissions: string[] }> {
  const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.get("/", async (ctx) => {
    const result = await calculateScopesAndPermissions(ctx, {
      grantType: GrantType.AuthorizationCode,
      tenantId: TENANT_ID,
      clientId: "clientId",
      userId,
      audience: AUDIENCE,
      requestedScopes: [],
      organizationId,
    });
    return ctx.json({ permissions: [...result.permissions].sort() });
  });
  const response = await app.request("/", {}, env);
  const body: unknown = await response.json();
  const permissions =
    typeof body === "object" &&
    body !== null &&
    "permissions" in body &&
    Array.isArray(body.permissions)
      ? body.permissions.filter((p): p is string => typeof p === "string")
      : [];
  return { status: response.status, permissions };
}

describe.each([
  ["single-statement resolution", false],
  ["per-role fallback", true],
])("group roles in tokens (%s)", (_label, fallback) => {
  async function setup() {
    const { env } = await getTestServer();
    const seeded = await seed(env);
    const testEnv = fallback
      ? { ...env, data: withoutResolution(env.data) }
      : env;
    return { env: testEnv, ...seeded };
  }

  it("adds tenant-level group roles to a token without an organization", async () => {
    const { env } = await setup();
    const result = await tokenPermissions(env, MEMBER);
    expect(result.status).toBe(200);
    expect(result.permissions).toEqual(["read:a", "read:direct"]);
  });

  it("adds a group's organization roles only to that organization's tokens", async () => {
    const { env, orgA, orgB } = await setup();
    expect((await tokenPermissions(env, MEMBER, orgA.id)).permissions).toEqual([
      "read:a",
      "read:direct",
      "write:org-a",
    ]);
    expect((await tokenPermissions(env, MEMBER, orgB.id)).permissions).toEqual([
      "read:a",
      "read:direct",
      "write:org-b",
    ]);
  });

  it("refuses an organization token to a group member who is not an org member", async () => {
    const { env, orgA, orgB } = await setup();
    const refused = await tokenPermissions(env, OTHER_ORG_MEMBER, orgA.id);
    expect(refused.status).toBe(403);
    expect(refused.permissions).toEqual([]);

    const allowed = await tokenPermissions(env, OTHER_ORG_MEMBER, orgB.id);
    expect(allowed.permissions).toEqual(["read:a", "write:org-b"]);
  });
});

describe("group roles in event.authorization.roles", () => {
  it("lists tenant-level roles, direct and inherited", async () => {
    const seen: unknown[] = [];
    const codeExecutor: CodeExecutor = {
      async execute(params) {
        seen.push(params.event.authorization);
        return { success: true, durationMs: 1, apiCalls: [], logs: [] };
      },
    };
    const server = await getTestServer({ codeExecutor });
    const { env } = server;
    await seed(env);

    const action = await env.data.actions.create(TENANT_ID, {
      name: "capture",
      code: "exports.onExecutePostLogin = async () => {};",
    });
    await env.data.hooks.create(TENANT_ID, {
      trigger_id: "post-user-login",
      enabled: true,
      code_id: action.id,
      synchronous: true,
    });
    const user = await env.data.users.get(TENANT_ID, MEMBER);
    if (!user) throw new Error("seeded user missing");
    const loginSession = await env.data.loginSessions.create(TENANT_ID, {
      csrf_token: "csrf",
      authParams: {
        client_id: "clientId",
        response_type: "code",
        redirect_uri: "http://localhost/cb",
        scope: "openid",
      },
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    });
    const client = await env.data.clients.get(TENANT_ID, "clientId");
    const tenant = await env.data.tenants.get(TENANT_ID);
    if (!client || !tenant) throw new Error("test client missing");

    const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app.get("/callback", async (ctx) => {
      ctx.set("tenant_id", TENANT_ID);
      ctx.set("client_id", "clientId");
      await postUserLoginHook(ctx, env.data, TENANT_ID, user, loginSession, {
        client: { ...client, tenant, connections: [] },
        authParams: loginSession.authParams,
      });
      return ctx.text("ok");
    });
    const response = await app.request("/callback", {}, env);
    expect(response.status).toBe(200);

    expect(seen).toHaveLength(1);
    const authorization = seen[0];
    const roles =
      typeof authorization === "object" &&
      authorization !== null &&
      "roles" in authorization &&
      Array.isArray(authorization.roles)
        ? [...authorization.roles].sort()
        : undefined;
    // A login without an organization: organization roles (editor-a,
    // editor-b) are not listed. Organization logins are covered in
    // test/hooks/post-login-effective-roles.spec.ts.
    expect(roles).toEqual(["direct-role", "viewer"]);
  });
});

describe("single-statement permission resolution", () => {
  it("ignores rows whose audience differs only by case", async () => {
    const { env } = await getTestServer();
    await seed(env);
    const userGroups = env.data.userGroups;
    const listEffectivePermissions =
      userGroups?.listEffectivePermissions?.bind(userGroups);
    if (!userGroups || !listEffectivePermissions) {
      throw new Error("listEffectivePermissions missing");
    }
    // What a case-insensitive collation (MySQL) returns for an assignment
    // stored under another spelling of the audience.
    const data: DataAdapters = {
      ...env.data,
      userGroups: {
        ...userGroups,
        listEffectivePermissions: async (tenantId, userId, params) => [
          ...(await listEffectivePermissions(tenantId, userId, params)),
          {
            resource_server_identifier: AUDIENCE.toUpperCase(),
            permission_name: "write:other-spelling",
          },
        ],
      },
    };

    const names = await resolveUserPermissionNames(data, {
      tenantId: TENANT_ID,
      userId: MEMBER,
      audience: AUDIENCE,
    });
    expect(names.sort()).toEqual(["read:a", "read:direct"]);
  });
});

describe("group adapters only partly configured", () => {
  it.each([
    ["single-statement resolution", false],
    ["per-role fallback", true],
  ])(
    "ignores group grants without the groups adapter (%s)",
    async (_label, fallback) => {
      const { env } = await getTestServer();
      await seed(env);
      const base = fallback ? withoutResolution(env.data) : env.data;
      const data: DataAdapters = { ...base, groups: undefined };

      const roles = await resolveUserRoles(data, {
        tenantId: TENANT_ID,
        userId: MEMBER,
      });
      expect(roles.map((role) => role.name)).toEqual(["direct-role"]);

      const names = await resolveUserPermissionNames(data, {
        tenantId: TENANT_ID,
        userId: MEMBER,
        audience: AUDIENCE,
      });
      expect(names).toEqual(["read:direct"]);
    },
  );
});

describe("per-role fallback with large roles", () => {
  it("reads every permission of a role, not only the first 1000", async () => {
    const { env } = await getTestServer();
    await seed(env);
    const { groups, userGroups, groupRoles } = env.data;
    if (!groups || !userGroups || !groupRoles) {
      throw new Error("the test adapter must implement groups");
    }
    const role = await env.data.roles.create(TENANT_ID, { name: "bulk" });
    await env.data.rolePermissions.assign(
      TENANT_ID,
      role.id,
      Array.from({ length: 1001 }, (_, i) => ({
        role_id: role.id,
        resource_server_identifier: AUDIENCE,
        permission_name: `bulk:${i.toString().padStart(4, "0")}`,
      })),
    );
    const group = await groups.create(TENANT_ID, { name: "Bulk" });
    await userGroups.assign(TENANT_ID, group.id, [MEMBER]);
    await groupRoles.assign(TENANT_ID, group.id, [role.id]);

    const params = { tenantId: TENANT_ID, userId: MEMBER, audience: AUDIENCE };
    const single = await resolveUserPermissionNames(env.data, params);
    const fallback = await resolveUserPermissionNames(
      withoutResolution(env.data),
      params,
    );
    expect(single.filter((name) => name.startsWith("bulk:"))).toHaveLength(
      1001,
    );
    expect(fallback.sort()).toEqual(single.sort());
  });
});
