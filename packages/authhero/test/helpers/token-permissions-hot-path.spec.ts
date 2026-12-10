import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import {
  DataAdapters,
  GrantType,
  UserGroupsAdapter,
} from "@authhero/adapter-interfaces";
import * as effectiveAuthorization from "../../src/helpers/effective-authorization";
import { calculateScopesAndPermissions } from "../../src/helpers/scopes-permissions";
import { Bindings, Variables } from "../../src/types";
import { getTestServer } from "./test-server";

// Token issuance resolves distinct permission names (one read per distinct
// role on the fallback path) and never expands a provenance row per group
// that holds a role, also when the cap swaps permissions for roles (#1883).

vi.mock("../../src/helpers/effective-authorization", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("../../src/helpers/effective-authorization")
    >();
  return {
    ...original,
    resolveEffectivePermissions: vi.fn(original.resolveEffectivePermissions),
  };
});

const TENANT_ID = "tenantId";
const AUDIENCE = "https://hot-path.example.com/";
const MEMBER = "auth0|hot-path";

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

/** One role, held directly and through three nested groups. */
async function seed(env: Env, maxPermissions?: number) {
  const { data } = env;
  await data.resourceServers.create(TENANT_ID, {
    name: "Hot path API",
    identifier: AUDIENCE,
    scopes: [{ value: "read:a" }, { value: "write:a" }],
    options: {
      enforce_policies: true,
      token_dialect: "access_token_authz",
      ...(maxPermissions !== undefined
        ? { max_permissions_in_token: maxPermissions }
        : {}),
    },
  });
  const now = new Date().toISOString();
  await data.users.create(TENANT_ID, {
    user_id: MEMBER,
    email: "hot-path@example.com",
    email_verified: true,
    provider: "auth0",
    connection: "Username-Password-Authentication",
    is_social: false,
    created_at: now,
    updated_at: now,
    last_ip: "",
    last_login: "",
    login_count: 0,
  });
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
  const { groups, userGroups, groupRoles } = data;
  if (!groups?.setParent || !userGroups || !groupRoles) {
    throw new Error("the test adapter must implement nested groups");
  }
  const ids: string[] = [];
  for (const name of ["Top", "Middle", "Leaf"]) {
    ids.push((await groups.create(TENANT_ID, { name })).id);
  }
  await groups.setParent(TENANT_ID, ids[1]!, ids[0]!);
  await groups.setParent(TENANT_ID, ids[2]!, ids[1]!);
  for (const id of ids) await groupRoles.assign(TENANT_ID, id, [role.id]);
  await userGroups.assign(TENANT_ID, ids[2]!, [MEMBER]);
}

async function token(env: Env) {
  const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
  app.get("/", async (ctx) => {
    const result = await calculateScopesAndPermissions(ctx, {
      grantType: GrantType.AuthorizationCode,
      tenantId: TENANT_ID,
      clientId: "clientId",
      userId: MEMBER,
      audience: AUDIENCE,
      requestedScopes: [],
    });
    return ctx.json({
      permissions: [...result.permissions].sort(),
      roles: "roles" in result ? result.roles : undefined,
    });
  });
  const response = await app.request("/", {}, env);
  expect(response.status).toBe(200);
  return response.json();
}

describe("token permissions on the fallback path", () => {
  const spy = vi.mocked(effectiveAuthorization.resolveEffectivePermissions);
  beforeEach(() => {
    spy.mockClear();
  });

  it("resolves distinct names without provenance rows", async () => {
    const { env } = await getTestServer();
    await seed(env);
    const result = await token({ ...env, data: withoutResolution(env.data) });
    expect(result.permissions).toEqual(["read:a", "write:a"]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("builds the over-cap roles claim without provenance rows", async () => {
    const { env } = await getTestServer();
    await seed(env, 1);
    const result = await token({ ...env, data: withoutResolution(env.data) });
    expect(result.permissions).toEqual([]);
    expect(result.roles).toEqual(["shared"]);
    expect(spy).not.toHaveBeenCalled();
  });
});
