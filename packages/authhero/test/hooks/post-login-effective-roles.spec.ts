import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { testClient } from "hono/testing";
import {
  AuthorizationResponseMode,
  AuthorizationResponseType,
  CodeExecutor,
  DataAdapters,
  GrantType,
  User,
  UserGroupsAdapter,
} from "@authhero/adapter-interfaces";
import { calculateScopesAndPermissions } from "../../src/helpers/scopes-permissions";
import { toLoginAuthorization } from "../../src/helpers/effective-authorization";
import { postUserLoginHook } from "../../src/hooks";
import { createFrontChannelAuthResponse } from "../../src/authentication-flows/common";
import { getEnrichedClient } from "../../src/helpers/client";
import { Bindings, Variables } from "../../src/types";
import { getTestServer } from "../helpers/test-server";

// #1883 follow-up: event.authorization.roles lists the user's roles in the
// login's scope, the roles token issuance draws permissions from, and
// event.authorization.role_assignments (AuthHero extension) says where each
// one comes from.

const TENANT_ID = "tenantId";
const AUDIENCE = "https://api.example.com/";
/** Member of organizations a and b, and of the group. */
const MEMBER = "auth0|member";
/** Holds an organization-a role but is not a member of organization a. */
const OUTSIDER = "auth0|outsider";

type TestServer = Awaited<ReturnType<typeof getTestServer>>;
type Env = TestServer["env"];

/** Each role grants one permission named after it: `perm:<role name>`. */
const permissionOf = (roleName: string) => `perm:${roleName}`;

const ROLE_NAMES: string[] = [
  "tenant-direct",
  "tenant-group",
  "shared",
  "org-a-direct",
  "org-a-group",
  "org-b-direct",
  "org-b-group",
];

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

async function seed(env: Env) {
  const { data } = env;
  await data.resourceServers.create(TENANT_ID, {
    name: "Example API",
    identifier: AUDIENCE,
    scopes: ROLE_NAMES.map((name) => ({
      value: permissionOf(name),
      description: name,
    })),
    options: { enforce_policies: true, token_dialect: "access_token_authz" },
  });
  await data.users.create(TENANT_ID, newUser(MEMBER));
  await data.users.create(TENANT_ID, newUser(OUTSIDER));

  const orgA = await data.organizations.create(TENANT_ID, { name: "a" });
  const orgB = await data.organizations.create(TENANT_ID, { name: "b" });
  for (const organization_id of [orgA.id, orgB.id]) {
    await data.userOrganizations.create(TENANT_ID, {
      user_id: MEMBER,
      organization_id,
    });
  }

  const roleIds = new Map<string, string>();
  for (const name of ROLE_NAMES) {
    const role = await data.roles.create(TENANT_ID, { name });
    await data.rolePermissions.assign(TENANT_ID, role.id, [
      {
        role_id: role.id,
        resource_server_identifier: AUDIENCE,
        permission_name: permissionOf(name),
      },
    ]);
    roleIds.set(name, role.id);
  }
  const roleId = (name: string) => {
    const id = roleIds.get(name);
    if (!id) throw new Error(`role ${name} missing`);
    return id;
  };

  // Direct assignments.
  await data.userRoles.create(TENANT_ID, MEMBER, roleId("tenant-direct"), "");
  await data.userRoles.create(TENANT_ID, MEMBER, roleId("shared"), "");
  await data.userRoles.create(
    TENANT_ID,
    MEMBER,
    roleId("org-a-direct"),
    orgA.id,
  );
  await data.userRoles.create(
    TENANT_ID,
    MEMBER,
    roleId("org-b-direct"),
    orgB.id,
  );
  await data.userRoles.create(
    TENANT_ID,
    OUTSIDER,
    roleId("org-a-direct"),
    orgA.id,
  );

  // Group assignments.
  const { groups, userGroups, groupRoles } = data;
  if (!groups || !userGroups || !groupRoles) {
    throw new Error("the test adapter must implement groups");
  }
  const group = await groups.create(TENANT_ID, { name: "Ops" });
  await userGroups.assign(TENANT_ID, group.id, [MEMBER]);
  await groupRoles.assign(TENANT_ID, group.id, [
    roleId("tenant-group"),
    roleId("shared"),
  ]);
  await groupRoles.assign(
    TENANT_ID,
    group.id,
    [roleId("org-a-group")],
    orgA.id,
  );
  await groupRoles.assign(
    TENANT_ID,
    group.id,
    [roleId("org-b-group")],
    orgB.id,
  );

  return { orgA, orgB, groupId: group.id, roleId };
}

interface CapturedAuthorization {
  roles: string[];
  role_assignments: unknown[];
}

function readAuthorization(value: unknown): CapturedAuthorization {
  if (
    typeof value !== "object" ||
    value === null ||
    !("roles" in value) ||
    !Array.isArray(value.roles) ||
    !("role_assignments" in value) ||
    !Array.isArray(value.role_assignments)
  ) {
    throw new Error(`unexpected event.authorization: ${JSON.stringify(value)}`);
  }
  return {
    roles: value.roles.filter((r): r is string => typeof r === "string"),
    role_assignments: value.role_assignments,
  };
}

/** Runs the post-login hooks and returns what a code action saw. */
async function loginAuthorization(
  env: Env,
  seen: unknown[],
  userId: string,
  organization?: string,
): Promise<CapturedAuthorization> {
  const user = await env.data.users.get(TENANT_ID, userId);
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

/** Runs calculateScopesAndPermissions on a real request context. */
async function tokenPermissions(
  env: Env,
  userId: string,
  organizationId?: string,
): Promise<string[]> {
  let permissions: string[] = [];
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
    permissions = [...result.permissions].sort();
    return ctx.text("ok");
  });
  const response = await app.request("/", {}, env);
  expect(response.status).toBe(200);
  return permissions;
}

describe.each([
  ["single-statement resolution", false],
  ["per-role fallback", true],
])("event.authorization in post-login actions (%s)", (_label, fallback) => {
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

  it("lists tenant roles and that organization's roles in an organization login", async () => {
    const { env, seen, orgA } = await setup();
    const authorization = await loginAuthorization(env, seen, MEMBER, orgA.id);
    // Not org-b-direct / org-b-group: another organization's roles.
    expect(authorization.roles).toEqual([
      "org-a-direct",
      "org-a-group",
      "shared",
      "tenant-direct",
      "tenant-group",
    ]);
  });

  it("resolves an organization given by name like token issuance does", async () => {
    const { env, seen } = await setup();
    const authorization = await loginAuthorization(env, seen, MEMBER, "b");
    expect(authorization.roles).toEqual([
      "org-b-direct",
      "org-b-group",
      "shared",
      "tenant-direct",
      "tenant-group",
    ]);
  });

  it("lists only tenant roles, direct and from groups, without an organization", async () => {
    const { env, seen } = await setup();
    const authorization = await loginAuthorization(env, seen, MEMBER);
    expect(authorization.roles).toEqual([
      "shared",
      "tenant-direct",
      "tenant-group",
    ]);
  });

  it("describes where each role comes from in role_assignments", async () => {
    const { env, seen, orgA, groupId, roleId } = await setup();
    const authorization = await loginAuthorization(env, seen, MEMBER, orgA.id);
    // One entry per assignment: `shared` is held directly and through the
    // group, so it appears twice.
    expect(authorization.role_assignments).toEqual([
      {
        id: roleId("shared"),
        name: "shared",
        organization_id: "",
        source: "direct",
      },
      {
        id: roleId("shared"),
        name: "shared",
        organization_id: "",
        source: "group",
        group_id: groupId,
        depth: 0,
      },
      {
        id: roleId("tenant-direct"),
        name: "tenant-direct",
        organization_id: "",
        source: "direct",
      },
      {
        id: roleId("tenant-group"),
        name: "tenant-group",
        organization_id: "",
        source: "group",
        group_id: groupId,
        depth: 0,
      },
      {
        id: roleId("org-a-direct"),
        name: "org-a-direct",
        organization_id: orgA.id,
        source: "direct",
      },
      {
        id: roleId("org-a-group"),
        name: "org-a-group",
        organization_id: orgA.id,
        source: "group",
        group_id: groupId,
        depth: 0,
      },
    ]);
  });

  it("leaves out organization roles of a user who is not a member", async () => {
    // Some hook call sites run before the membership gate of token issuance.
    const { env, seen, orgA } = await setup();
    const authorization = await loginAuthorization(
      env,
      seen,
      OUTSIDER,
      orgA.id,
    );
    expect(authorization.roles).toEqual([]);
    expect(authorization.role_assignments).toEqual([]);
  });

  it("lists a role whose permissions are all for another API, which adds nothing to the token", async () => {
    const { env, seen } = await setup();
    const otherApi = "https://other.example.com/";
    await env.data.resourceServers.create(TENANT_ID, {
      name: "Other API",
      identifier: otherApi,
      scopes: [{ value: "perm:other-api", description: "other API" }],
      options: { enforce_policies: true, token_dialect: "access_token_authz" },
    });
    const role = await env.data.roles.create(TENANT_ID, { name: "other-api" });
    await env.data.rolePermissions.assign(TENANT_ID, role.id, [
      {
        role_id: role.id,
        resource_server_identifier: otherApi,
        permission_name: "perm:other-api",
      },
    ]);
    await env.data.userRoles.create(TENANT_ID, MEMBER, role.id, "");

    const authorization = await loginAuthorization(env, seen, MEMBER);
    expect(authorization.roles).toContain("other-api");
    // The login's audience is AUDIENCE: the role's permission is not there.
    const permissions = await tokenPermissions(env, MEMBER);
    expect(permissions).not.toContain("perm:other-api");
    expect(permissions).toEqual(
      authorization.roles
        .filter((name) => name !== "other-api")
        .map(permissionOf)
        .sort(),
    );
  });

  it.each([
    ["without an organization", undefined],
    ["in organization a", "a"],
    ["in organization b", "b"],
  ])(
    "lists the roles the token's permissions are drawn from (%s)",
    async (_case, orgName) => {
      const { env, seen, orgA, orgB } = await setup();
      const organizationId =
        orgName === "a" ? orgA.id : orgName === "b" ? orgB.id : undefined;
      const authorization = await loginAuthorization(
        env,
        seen,
        MEMBER,
        organizationId,
      );
      const permissions = await tokenPermissions(env, MEMBER, organizationId);
      expect(authorization.roles.map(permissionOf).sort()).toEqual(permissions);
    },
  );
});

describe("front-channel completion of an organization login", () => {
  // Universal-login handlers (password, OTP, TOTP, ...) hand the login
  // session's authParams to createFrontChannelAuthResponse without a resolved
  // organization. The tokens of an implicit response and the Actions must
  // still use the same organization.
  async function complete(
    userId: string,
    options: { organization?: string; allOrganizations?: boolean } = {},
  ) {
    const seen: unknown[] = [];
    const server = await getTestServer();
    const { env } = server;
    const { orgA } = await seed(env);
    env.hooks = {
      onExecutePostLogin: async (event) => {
        seen.push(event.authorization);
      },
    };
    if (options.allOrganizations) {
      // Global access:all_organizations on the Management API: skips the
      // membership check for every organization.
      await env.data.userPermissions.create(
        TENANT_ID,
        userId,
        {
          user_id: userId,
          resource_server_identifier: "urn:authhero:management",
          permission_name: "access:all_organizations",
        },
        "",
      );
    }
    const client = await getEnrichedClient(env, "clientId");
    const user = await env.data.users.get(TENANT_ID, userId);
    if (!user) throw new Error("seeded user missing");
    const authParams = {
      client_id: "clientId",
      response_type: AuthorizationResponseType.TOKEN_ID_TOKEN,
      scope: "openid",
      audience: AUDIENCE,
      redirect_uri: "http://example.com/callback",
      nonce: "nonce",
      organization: options.organization ?? orgA.id,
    };
    const loginSession = await env.data.loginSessions.create(TENANT_ID, {
      expires_at: new Date(Date.now() + 300_000).toISOString(),
      csrf_token: "csrf",
      authParams,
    });

    const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
    app.get("/complete", async (ctx) => {
      ctx.set("tenant_id", TENANT_ID);
      return createFrontChannelAuthResponse(ctx, {
        authParams,
        client,
        user,
        loginSession,
      });
    });
    const response = await app.request("/complete", {}, env);
    return { response, seen, orgA };
  }

  function jwtPayload(token: string): Record<string, unknown> {
    const payload: unknown = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
    );
    if (typeof payload !== "object" || payload === null) {
      throw new Error("token payload is not an object");
    }
    return { ...payload };
  }

  it("issues tokens for the organization whose roles the Actions saw", async () => {
    const { response, seen, orgA } = await complete(MEMBER);
    expect(response.status).toBe(302);
    const location = response.headers.get("location") ?? "";
    const fragment = new URLSearchParams(new URL(location).hash.substring(1));
    const accessToken = fragment.get("access_token");
    if (!accessToken) throw new Error(`no access token in ${location}`);
    const payload = jwtPayload(accessToken);
    const claim = payload.permissions;
    const permissions = Array.isArray(claim)
      ? claim.filter((p): p is string => typeof p === "string").sort()
      : [];

    expect(payload.org_id).toBe(orgA.id);
    expect(seen).toHaveLength(1);
    const authorization = readAuthorization(seen[0]);
    expect(authorization.roles).toEqual([
      "org-a-direct",
      "org-a-group",
      "shared",
      "tenant-direct",
      "tenant-group",
    ]);
    expect(authorization.roles.map(permissionOf).sort()).toEqual(permissions);
  });

  it.each([
    ["a member", false],
    ["a user allowed into every organization", true],
  ])(
    "refuses an organization that doesn't exist for %s before the Actions run",
    async (_case, allOrganizations) => {
      const { response, seen } = await complete(MEMBER, {
        organization: "does-not-exist",
        allOrganizations,
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "invalid_request",
        error_description: "Organization 'does-not-exist' not found",
      });
      expect(seen).toEqual([]);
    },
  );

  it("refuses a user who is not a member before the Actions run", async () => {
    const { response, seen } = await complete(OUTSIDER);
    expect(response.status).toBe(403);
    expect(seen).toEqual([]);
  });
});

describe("toLoginAuthorization", () => {
  it("keeps the nearest depth of a group reached through two memberships", () => {
    const result = toLoginAuthorization([
      {
        id: "r1",
        name: "viewer",
        organization_id: "",
        group_id: "g",
        depth: 2,
      },
      {
        id: "r1",
        name: "viewer",
        organization_id: "",
        group_id: "g",
        depth: 1,
      },
      {
        id: "r1",
        name: "viewer",
        organization_id: "",
        group_id: "g",
        depth: 3,
      },
    ]);
    expect(result.role_assignments).toEqual([
      {
        id: "r1",
        name: "viewer",
        organization_id: "",
        source: "group",
        group_id: "g",
        depth: 1,
      },
    ]);
  });

  it("drops repeated rows and orders names and assignments", () => {
    const result = toLoginAuthorization([
      { id: "r2", name: "beta", organization_id: "org_1", group_id: "g1" },
      { id: "r1", name: "alpha", organization_id: "" },
      { id: "r2", name: "beta", organization_id: "org_1", group_id: "g1" },
      { id: "r3", name: "", organization_id: "" },
    ]);
    expect(result).toEqual({
      roles: ["alpha", "beta", "r3"],
      role_assignments: [
        { id: "r1", name: "alpha", organization_id: "", source: "direct" },
        { id: "r3", name: "r3", organization_id: "", source: "direct" },
        {
          id: "r2",
          name: "beta",
          organization_id: "org_1",
          source: "group",
          group_id: "g1",
        },
      ],
    });
  });
});

describe("silent authentication", () => {
  function jwtPayload(token: string): Record<string, unknown> {
    const payload: unknown = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
    );
    if (typeof payload !== "object" || payload === null) {
      throw new Error("token payload is not an object");
    }
    return { ...payload };
  }

  it.each([
    ["without an organization", undefined],
    ["in an organization", "a"],
  ])(
    "gives the actions the roles the token's permissions are drawn from (%s)",
    async (_case, organization) => {
      const seen: unknown[] = [];
      const server = await getTestServer();
      const { env } = server;
      await seed(env);
      env.hooks = {
        onExecutePostLogin: async (event) => {
          seen.push(event.authorization);
        },
      };
      await env.data.sessions.create(TENANT_ID, {
        id: "browserSession",
        user_id: MEMBER,
        login_session_id: "earlierLoginSession",
        device: {
          last_ip: "",
          initial_ip: "",
          last_user_agent: "",
          initial_user_agent: "",
          initial_asn: "",
          last_asn: "",
        },
        clients: ["clientId"],
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        idle_expires_at: new Date(Date.now() + 3600_000).toISOString(),
      });

      const origin = "https://example.com";
      const response = await testClient(server.oauthApp, env).authorize.$get(
        {
          query: {
            client_id: "clientId",
            redirect_uri: `${origin}/callback`,
            state: "state",
            nonce: "nonce",
            scope: "openid",
            audience: AUDIENCE,
            prompt: "none",
            response_type: AuthorizationResponseType.TOKEN_ID_TOKEN,
            response_mode: AuthorizationResponseMode.WEB_MESSAGE,
            ...(organization ? { organization } : {}),
          },
        },
        { headers: { origin, cookie: `tenantId-auth-token=browserSession` } },
      );
      const body = await response.text();
      const accessToken = body.match(/"access_token":"([^"]+)"/)?.[1];
      if (!accessToken) throw new Error(`no access token in ${body}`);
      const claim = jwtPayload(accessToken).permissions;
      const permissions = Array.isArray(claim)
        ? claim.filter((p): p is string => typeof p === "string").sort()
        : [];

      expect(seen).toHaveLength(1);
      const authorization = readAuthorization(seen[0]);
      expect(authorization.roles).toEqual(
        organization
          ? [
              "org-a-direct",
              "org-a-group",
              "shared",
              "tenant-direct",
              "tenant-group",
            ]
          : ["shared", "tenant-direct", "tenant-group"],
      );
      expect(authorization.roles.map(permissionOf).sort()).toEqual(permissions);
    },
  );
});
