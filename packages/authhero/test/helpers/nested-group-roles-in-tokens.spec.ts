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
import {
  resolveEffectivePermissions,
  resolveUserPermissionNames,
  resolveUserRoles,
} from "../../src/helpers/effective-authorization";
import { postUserLoginHook } from "../../src/hooks";
import { Bindings, Variables } from "../../src/types";
import { getTestServer } from "./test-server";

// #1883 phase 2: a member of a nested group inherits the roles of every
// ancestor group, in tokens and in event.authorization.roles, under the same
// scope rule as direct roles. Moves and deletes apply immediately.

const TENANT_ID = "tenantId";
const AUDIENCE = "https://api.example.com/";
const MEMBER = "auth0|backend-dev";
const NOT_IN_ORG_A = "auth0|not-in-org-a";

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

function groupAdapters(data: DataAdapters) {
  const { groups, userGroups, groupRoles } = data;
  if (!groups?.setParent || !userGroups || !groupRoles) {
    throw new Error("the test adapter must implement nested groups");
  }
  const setParent = groups.setParent.bind(groups);
  return { groups, setParent, userGroups, groupRoles };
}

/**
 * Company > Engineering > Backend, and a separate Sales group. Both users are
 * members of Backend only. Company grants read:company, Engineering grants
 * write:org-a in organization A only, Backend grants write:backend, Sales
 * grants read:sales.
 */
async function seed(env: Env) {
  const { data } = env;
  await data.resourceServers.create(TENANT_ID, {
    name: "Example API",
    identifier: AUDIENCE,
    scopes: [
      { value: "read:company", description: "From the root group" },
      { value: "write:org-a", description: "From the middle group, org A" },
      { value: "write:backend", description: "From the user's own group" },
      { value: "read:sales", description: "From another tree" },
    ],
    options: { enforce_policies: true, token_dialect: "access_token_authz" },
  });
  await data.users.create(TENANT_ID, newUser(MEMBER));
  await data.users.create(TENANT_ID, newUser(NOT_IN_ORG_A));

  const orgA = await data.organizations.create(TENANT_ID, { name: "a" });
  const orgB = await data.organizations.create(TENANT_ID, { name: "b" });
  for (const organization_id of [orgA.id, orgB.id]) {
    await data.userOrganizations.create(TENANT_ID, {
      user_id: MEMBER,
      organization_id,
    });
  }
  await data.userOrganizations.create(TENANT_ID, {
    user_id: NOT_IN_ORG_A,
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
  const companyViewer = await roleWith("company-viewer", "read:company");
  const engOrgA = await roleWith("eng-org-a", "write:org-a");
  const backendDev = await roleWith("backend-dev", "write:backend");
  const salesViewer = await roleWith("sales-viewer", "read:sales");

  const { groups, setParent, userGroups, groupRoles } = groupAdapters(data);
  const company = await groups.create(TENANT_ID, { name: "Company" });
  const engineering = await groups.create(TENANT_ID, { name: "Engineering" });
  const backend = await groups.create(TENANT_ID, { name: "Backend" });
  const sales = await groups.create(TENANT_ID, { name: "Sales" });
  await setParent(TENANT_ID, engineering.id, company.id);
  await setParent(TENANT_ID, backend.id, engineering.id);

  await groupRoles.assign(TENANT_ID, company.id, [companyViewer]);
  await groupRoles.assign(TENANT_ID, engineering.id, [engOrgA], orgA.id);
  await groupRoles.assign(TENANT_ID, backend.id, [backendDev]);
  await groupRoles.assign(TENANT_ID, sales.id, [salesViewer]);
  await userGroups.assign(TENANT_ID, backend.id, [MEMBER, NOT_IN_ORG_A]);

  return {
    orgA,
    orgB,
    company: company.id,
    engineering: engineering.id,
    backend: backend.id,
    sales: sales.id,
  };
}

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
  ["per-group fallback", true],
])("nested group roles in tokens (%s)", (_label, fallback) => {
  async function setup() {
    const { env } = await getTestServer();
    const seeded = await seed(env);
    const testEnv = fallback
      ? { ...env, data: withoutResolution(env.data) }
      : env;
    return { env: testEnv, ...seeded };
  }

  it("adds the tenant-level roles of every ancestor group", async () => {
    const { env } = await setup();
    const result = await tokenPermissions(env, MEMBER);
    expect(result.status).toBe(200);
    expect(result.permissions).toEqual(["read:company", "write:backend"]);
  });

  it("applies an ancestor's organization role only in that organization", async () => {
    const { env, orgA, orgB } = await setup();
    expect((await tokenPermissions(env, MEMBER, orgA.id)).permissions).toEqual([
      "read:company",
      "write:backend",
      "write:org-a",
    ]);
    expect((await tokenPermissions(env, MEMBER, orgB.id)).permissions).toEqual([
      "read:company",
      "write:backend",
    ]);
  });

  it("applies an ancestor's organization role only to organization members", async () => {
    const { env, orgA, orgB } = await setup();
    const refused = await tokenPermissions(env, NOT_IN_ORG_A, orgA.id);
    expect(refused.status).toBe(403);
    expect(refused.permissions).toEqual([]);
    expect(
      (await tokenPermissions(env, NOT_IN_ORG_A, orgB.id)).permissions,
    ).toEqual(["read:company", "write:backend"]);
  });

  it("reports where each inherited role is assigned and how far up", async () => {
    const { env, company, engineering, backend, orgA } = await setup();
    const roles = await resolveUserRoles(env.data, {
      tenantId: TENANT_ID,
      userId: MEMBER,
      organizationId: orgA.id,
    });
    expect(
      roles
        .map((role) => ({
          name: role.name,
          group_id: role.group_id,
          depth: role.depth,
          organization_id: role.organization_id,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    ).toEqual([
      { name: "backend-dev", group_id: backend, depth: 0, organization_id: "" },
      {
        name: "company-viewer",
        group_id: company,
        depth: 2,
        organization_id: "",
      },
      {
        name: "eng-org-a",
        group_id: engineering,
        depth: 1,
        organization_id: orgA.id,
      },
    ]);
  });

  it("follows moves and deletes immediately", async () => {
    const { env, engineering, backend, company, sales } = await setup();
    // Engineering (with Backend) moves from Company to Sales.
    const { setParent, groups } = groupAdapters(env.data);
    await setParent(TENANT_ID, engineering, sales);
    expect((await tokenPermissions(env, MEMBER)).permissions).toEqual([
      "read:sales",
      "write:backend",
    ]);

    // Backend moves to the top level.
    await setParent(TENANT_ID, backend, null);
    expect((await tokenPermissions(env, MEMBER)).permissions).toEqual([
      "write:backend",
    ]);

    // Back under Company, which is then deleted with everything below it.
    await setParent(TENANT_ID, engineering, company);
    await setParent(TENANT_ID, backend, engineering);
    expect((await tokenPermissions(env, MEMBER)).permissions).toEqual([
      "read:company",
      "write:backend",
    ]);
    await groups.remove(TENANT_ID, company, { recursive: true });
    expect((await tokenPermissions(env, MEMBER)).permissions).toEqual([]);
  });
});

interface CapturedAssignment {
  name: string;
  organization_id: string;
  source: string;
  group_id?: string;
  depth?: number;
}

function readAuthorization(value: unknown): {
  roles: string[];
  role_assignments: CapturedAssignment[];
} {
  if (
    typeof value !== "object" ||
    value === null ||
    !("roles" in value) ||
    !Array.isArray(value.roles) ||
    !("role_assignments" in value) ||
    !Array.isArray(value.role_assignments)
  ) {
    throw new Error("event.authorization missing");
  }
  const role_assignments: CapturedAssignment[] = [];
  for (const entry of value.role_assignments) {
    if (typeof entry !== "object" || entry === null) continue;
    const name = "name" in entry ? entry.name : undefined;
    const organization_id =
      "organization_id" in entry ? entry.organization_id : undefined;
    const source = "source" in entry ? entry.source : undefined;
    const group_id = "group_id" in entry ? entry.group_id : undefined;
    const depth = "depth" in entry ? entry.depth : undefined;
    if (
      typeof name !== "string" ||
      typeof organization_id !== "string" ||
      typeof source !== "string"
    ) {
      continue;
    }
    role_assignments.push({
      name,
      organization_id,
      source,
      ...(typeof group_id === "string" ? { group_id } : {}),
      ...(typeof depth === "number" ? { depth } : {}),
    });
  }
  return {
    roles: value.roles.filter((r): r is string => typeof r === "string"),
    role_assignments,
  };
}

describe.each([
  ["single-statement resolution", false],
  ["per-group fallback", true],
])("nested group roles in event.authorization (%s)", (_label, fallback) => {
  async function setup() {
    const seen: unknown[] = [];
    const codeExecutor: CodeExecutor = {
      async execute(params) {
        seen.push(params.event.authorization);
        return { success: true, durationMs: 1, apiCalls: [], logs: [] };
      },
    };
    const server = await getTestServer({ codeExecutor });
    const seeded = await seed(server.env);
    const action = await server.env.data.actions.create(TENANT_ID, {
      name: "capture",
      code: "exports.onExecutePostLogin = async () => {};",
    });
    await server.env.data.hooks.create(TENANT_ID, {
      trigger_id: "post-user-login",
      enabled: true,
      code_id: action.id,
      synchronous: true,
    });
    const env = fallback
      ? { ...server.env, data: withoutResolution(server.env.data) }
      : server.env;
    return { env, seen, ...seeded };
  }

  /** Runs the post-login hooks and returns what a code action saw. */
  async function loginAuthorization(
    env: Env,
    seen: unknown[],
    organization?: string,
  ) {
    const user = await env.data.users.get(TENANT_ID, MEMBER);
    if (!user) throw new Error("seeded user missing");
    const loginSession = await env.data.loginSessions.create(TENANT_ID, {
      csrf_token: "csrf",
      authParams: {
        client_id: "clientId",
        response_type: "code",
        redirect_uri: "http://localhost/cb",
        scope: "openid",
        audience: AUDIENCE,
        ...(organization ? { organization } : {}),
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
    const before = seen.length;
    const response = await app.request("/callback", {}, env);
    expect(response.status).toBe(200);
    expect(seen).toHaveLength(before + 1);
    return readAuthorization(seen[before]);
  }

  it("lists the tenant-level roles of every ancestor group, with depth", async () => {
    const { env, seen, company, backend } = await setup();
    const authorization = await loginAuthorization(env, seen);

    expect(authorization.roles).toEqual(["backend-dev", "company-viewer"]);
    expect(authorization.role_assignments).toEqual([
      {
        name: "backend-dev",
        organization_id: "",
        source: "group",
        group_id: backend,
        depth: 0,
      },
      {
        name: "company-viewer",
        organization_id: "",
        source: "group",
        group_id: company,
        depth: 2,
      },
    ]);
    // The token for the same login draws on exactly these roles.
    expect((await tokenPermissions(env, MEMBER)).permissions).toEqual([
      "read:company",
      "write:backend",
    ]);
  });

  it("adds an ancestor's organization role in an organization login", async () => {
    const { env, seen, orgA, company, engineering, backend } = await setup();
    const authorization = await loginAuthorization(env, seen, orgA.id);

    expect(authorization.roles).toEqual([
      "backend-dev",
      "company-viewer",
      "eng-org-a",
    ]);
    expect(authorization.role_assignments).toEqual([
      {
        name: "backend-dev",
        organization_id: "",
        source: "group",
        group_id: backend,
        depth: 0,
      },
      {
        name: "company-viewer",
        organization_id: "",
        source: "group",
        group_id: company,
        depth: 2,
      },
      {
        name: "eng-org-a",
        organization_id: orgA.id,
        source: "group",
        group_id: engineering,
        depth: 1,
      },
    ]);
    expect((await tokenPermissions(env, MEMBER, orgA.id)).permissions).toEqual([
      "read:company",
      "write:backend",
      "write:org-a",
    ]);
  });

  it("leaves out an ancestor's role for another organization", async () => {
    const { env, seen, orgB } = await setup();
    const authorization = await loginAuthorization(env, seen, orgB.id);
    expect(authorization.roles).toEqual(["backend-dev", "company-viewer"]);
  });

  it("lists a group reached through two memberships once, at the nearest depth", async () => {
    const { env, seen, company, engineering, backend } = await setup();
    // The user is also a member of Engineering, Backend's parent.
    await groupAdapters(env.data).userGroups.assign(TENANT_ID, engineering, [
      MEMBER,
    ]);
    const authorization = await loginAuthorization(env, seen);

    expect(authorization.role_assignments).toEqual([
      {
        name: "backend-dev",
        organization_id: "",
        source: "group",
        group_id: backend,
        depth: 0,
      },
      {
        name: "company-viewer",
        organization_id: "",
        source: "group",
        group_id: company,
        depth: 1,
      },
    ]);
  });
});

describe("permission fallback row counts", () => {
  // One role held directly and through three groups: the effective
  // permissions endpoints get one row per assignment and permission, token
  // issuance only the distinct names, and the role's permissions are read
  // once either way.
  async function setup() {
    const { env } = await getTestServer();
    const { data } = env;
    await data.users.create(TENANT_ID, newUser(MEMBER));
    const role = await data.roles.create(TENANT_ID, { name: "shared" });
    await data.rolePermissions.assign(
      TENANT_ID,
      role.id,
      ["read:a", "write:a"].map((permission_name) => ({
        role_id: role.id,
        resource_server_identifier: AUDIENCE,
        permission_name,
      })),
    );
    await data.userRoles.create(TENANT_ID, MEMBER, role.id);
    const { groups, setParent, userGroups, groupRoles } = groupAdapters(data);
    const [top, middle, leaf] = await Promise.all(
      ["Top", "Middle", "Leaf"].map((name) =>
        groups.create(TENANT_ID, { name }),
      ),
    );
    await setParent(TENANT_ID, middle!.id, top!.id);
    await setParent(TENANT_ID, leaf!.id, middle!.id);
    for (const group of [top!, middle!, leaf!]) {
      await groupRoles.assign(TENANT_ID, group.id, [role.id]);
    }
    await userGroups.assign(TENANT_ID, leaf!.id, [MEMBER]);

    let reads = 0;
    const reduced = withoutResolution(data);
    const counted: DataAdapters = {
      ...reduced,
      rolePermissions: {
        ...reduced.rolePermissions,
        list: async (...args) => {
          reads++;
          return reduced.rolePermissions.list(...args);
        },
        ...(reduced.rolePermissions.listCheckpoint
          ? {
              listCheckpoint: async (...args) => {
                reads++;
                return reduced.rolePermissions.listCheckpoint!(...args);
              },
            }
          : {}),
      },
    };
    return { data: counted, reads: () => reads };
  }

  it("expands provenance rows only for the effective permissions endpoints", async () => {
    const endpoint = await setup();
    const rows = await resolveEffectivePermissions(endpoint.data, {
      tenantId: TENANT_ID,
      userId: MEMBER,
      audience: AUDIENCE,
    });
    expect(rows).toHaveLength(8);
    expect(endpoint.reads()).toBe(1);

    const token = await setup();
    const names = await resolveUserPermissionNames(token.data, {
      tenantId: TENANT_ID,
      userId: MEMBER,
      audience: AUDIENCE,
    });
    expect(names.sort()).toEqual(["read:a", "write:a"]);
    expect(token.reads()).toBe(1);
  });
});

describe("deep nesting", () => {
  it.each([
    ["single-statement resolution", false],
    ["per-group fallback", true],
  ])(
    "resolves every ancestor the configured depth allows (%s)",
    async (_label, fallback) => {
      const { env } = await getTestServer();
      const { data } = env;
      await data.users.create(TENANT_ID, newUser(MEMBER));
      const role = await data.roles.create(TENANT_ID, { name: "root-role" });
      const { groups, setParent, userGroups, groupRoles } = groupAdapters(data);

      // 66 groups: the member's group is 65 levels below the root.
      const chain: string[] = [];
      for (let i = 0; i < 66; i++) {
        chain.push((await groups.create(TENANT_ID, { name: `g${i}` })).id);
      }
      for (let i = 1; i < chain.length; i++) {
        await setParent(TENANT_ID, chain[i]!, chain[i - 1]!, { maxDepth: 70 });
      }
      await groupRoles.assign(TENANT_ID, chain[0]!, [role.id]);
      await userGroups.assign(TENANT_ID, chain[65]!, [MEMBER]);

      const roles = await resolveUserRoles(
        fallback ? withoutResolution(data) : data,
        { tenantId: TENANT_ID, userId: MEMBER },
      );
      expect(roles).toEqual([
        expect.objectContaining({
          id: role.id,
          group_id: chain[0],
          depth: 65,
        }),
      ]);
    },
  );
});
