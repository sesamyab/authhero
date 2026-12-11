import { describe, it, expect } from "vitest";
import { GROUP_ID_PATTERN } from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { getAdminToken } from "../../helpers/token";

// Management API for user groups (#1883): Auth0's paths, scopes, status
// codes and body shapes, plus the POST /groups and members extensions.

const TENANT_ID = "tenantId";

type Server = Awaited<ReturnType<typeof getTestServer>>;

async function setup(options: Parameters<typeof getTestServer>[0] = {}) {
  const server = await getTestServer(options);
  const token = await getAdminToken();
  return { ...server, token };
}

function call(
  server: Server,
  token: string,
  method: string,
  path: string,
  body?: unknown,
) {
  return server.managementApp.request(
    path,
    {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "tenant-id": TENANT_ID,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    server.env,
  );
}

async function json(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new Error(`expected an object, got ${JSON.stringify(body)}`);
  }
  return Object.fromEntries(Object.entries(body));
}

async function jsonArray(response: Response): Promise<unknown[]> {
  const body: unknown = await response.json();
  if (!Array.isArray(body)) {
    throw new Error(`expected an array, got ${JSON.stringify(body)}`);
  }
  return body;
}

function ids(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  return items.map((item) =>
    typeof item === "object" && item !== null && "id" in item
      ? String(item.id)
      : "",
  );
}

async function createGroup(server: Server, token: string, name: string) {
  const response = await call(server, token, "POST", "/groups", { name });
  expect(response.status).toBe(201);
  const body = await json(response);
  return String(body.id);
}

async function createUser(server: Server, user_id: string) {
  await server.env.data.users.create(TENANT_ID, {
    user_id,
    email: `${user_id.split("|")[1]}@example.com`,
    email_verified: true,
    provider: "auth0",
    connection: "Username-Password-Authentication",
    is_social: false,
  });
}

describe("groups management API", () => {
  it("creates, reads, lists, updates and deletes tenant groups", async () => {
    const server = await setup();
    const { token } = server;

    const created = await call(server, token, "POST", "/groups", {
      name: "Engineering",
      description: "All engineers",
    });
    expect(created.status).toBe(201);
    const group = await json(created);
    expect(String(group.id)).toMatch(GROUP_ID_PATTERN);
    expect(group).toMatchObject({
      name: "Engineering",
      description: "All engineers",
      type: "tenant",
      tenant_name: TENANT_ID,
    });
    expect(group.connection_id).toBeUndefined();
    expect(group.created_at).toBeTypeOf("string");
    expect(group.updated_at).toBeTypeOf("string");

    const duplicate = await call(server, token, "POST", "/groups", {
      name: "Engineering",
    });
    expect(duplicate.status).toBe(409);

    await createGroup(server, token, "Sales");

    const list = await call(server, token, "GET", "/groups");
    expect(list.status).toBe(200);
    expect((await jsonArray(list)).length).toBe(2);

    const totals = await json(
      await call(
        server,
        token,
        "GET",
        "/groups?include_totals=true&per_page=1",
      ),
    );
    expect(totals).toMatchObject({ start: 0, limit: 1, total: 2 });
    expect(ids(totals.groups)).toHaveLength(1);

    const firstPage = await json(
      await call(server, token, "GET", "/groups?take=1"),
    );
    expect(ids(firstPage.groups)).toHaveLength(1);
    expect(firstPage.next).toBeTypeOf("string");
    const secondPage = await json(
      await call(
        server,
        token,
        "GET",
        `/groups?take=1&from=${encodeURIComponent(String(firstPage.next))}`,
      ),
    );
    expect(ids(secondPage.groups)).toHaveLength(1);
    expect(secondPage.next).toBeUndefined();

    const byName = await jsonArray(
      await call(server, token, "GET", "/groups?name=Sales"),
    );
    expect(byName).toHaveLength(1);

    const fields = await jsonArray(
      await call(server, token, "GET", "/groups?name=Sales&fields=id,name"),
    );
    expect(Object.keys(Object(fields[0])).sort()).toEqual(["id", "name"]);

    const id = String(group.id);
    const fetched = await call(server, token, "GET", `/groups/${id}`);
    expect(fetched.status).toBe(200);
    expect(await json(fetched)).toEqual(group);

    const patched = await call(server, token, "PATCH", `/groups/${id}`, {
      description: "Builders",
    });
    expect(patched.status).toBe(200);
    expect(await json(patched)).toMatchObject({
      id,
      name: "Engineering",
      description: "Builders",
    });

    const deleted = await call(server, token, "DELETE", `/groups/${id}`);
    expect(deleted.status).toBe(204);

    const missing = await call(server, token, "GET", `/groups/${id}`);
    expect(missing.status).toBe(404);
    expect(await json(missing)).toEqual({
      statusCode: 404,
      error: "Not Found",
      message: "The group does not exist.",
      errorCode: "inexistent_group",
    });
    expect((await call(server, token, "DELETE", `/groups/${id}`)).status).toBe(
      404,
    );
  });

  it("accepts printable Unicode names and returns them as sent", async () => {
    const server = await setup();
    const { token } = server;

    const names = [
      "Säljare åäö ÅÄÖ",
      "営業チーム",
      "🚀 Launch 👩\u200D💻",
      "🚀".repeat(128),
      "Sa\u0308ljare",
    ];
    const created: Record<string, string> = {};
    for (const name of names) {
      const response = await call(server, token, "POST", "/groups", { name });
      expect(response.status).toBe(201);
      const body = await json(response);
      expect(body.name).toBe(name);
      created[name] = String(body.id);

      const byName = await jsonArray(
        await call(
          server,
          token,
          "GET",
          `/groups?name=${encodeURIComponent(name)}`,
        ),
      );
      expect(ids(byName)).toEqual([created[name]]);
    }

    // The composed spelling is a different name from the decomposed one.
    const composed = await call(server, token, "POST", "/groups", {
      name: "Säljare",
    });
    expect(composed.status).toBe(201);
    const duplicate = await call(server, token, "POST", "/groups", {
      name: "営業チーム",
    });
    expect(duplicate.status).toBe(409);

    const id = created["営業チーム"];
    const renamed = await call(server, token, "PATCH", `/groups/${id}`, {
      name: "営業 東京 🗼",
    });
    expect(renamed.status).toBe(200);
    expect((await json(renamed)).name).toBe("営業 東京 🗼");
    const fetched = await json(
      await call(server, token, "GET", `/groups/${id}`),
    );
    expect(fetched.name).toBe("営業 東京 🗼");

    const searched = await jsonArray(
      await call(
        server,
        token,
        "GET",
        `/groups?search=${encodeURIComponent("東京")}`,
      ),
    );
    expect(ids(searched)).toEqual([id]);
  });

  it("rejects group names outside the Unicode rule", async () => {
    const server = await setup();
    const { token } = server;
    const id = await createGroup(server, token, "Valid");

    for (const name of [
      "",
      "a".repeat(129),
      "🚀".repeat(129),
      "line\nbreak",
      "tab\there",
      "nul\u0000",
      "sep\u2028arator",
      "bidi\u202Eoverride",
      "zero\u200Bwidth",
      "lone\uD83Dsurrogate",
    ]) {
      const create = await call(server, token, "POST", "/groups", { name });
      expect(create.status, JSON.stringify(name)).toBe(400);
      const update = await call(server, token, "PATCH", `/groups/${id}`, {
        name,
      });
      expect(update.status, JSON.stringify(name)).toBe(400);
    }
    const fetched = await json(
      await call(server, token, "GET", `/groups/${id}`),
    );
    expect(fetched.name).toBe("Valid");
  });

  it("validates the take parameter", async () => {
    const server = await setup();
    const response = await call(
      server,
      server.token,
      "GET",
      "/groups?take=101",
    );
    expect(response.status).toBe(400);
  });

  it("manages members of tenant groups only", async () => {
    const server = await setup();
    const { token } = server;
    await createUser(server, "auth0|member-a");
    await createUser(server, "auth0|member-b");
    const id = await createGroup(server, token, "Support");

    const added = await call(server, token, "POST", `/groups/${id}/members`, {
      members: ["auth0|member-a", "auth0|member-b"],
    });
    expect(added.status).toBe(204);
    // Idempotent.
    expect(
      (
        await call(server, token, "POST", `/groups/${id}/members`, {
          members: ["auth0|member-a"],
        })
      ).status,
    ).toBe(204);

    const unknown = await call(server, token, "POST", `/groups/${id}/members`, {
      members: ["auth0|nobody"],
    });
    expect(unknown.status).toBe(404);

    const members = await json(
      await call(server, token, "GET", `/groups/${id}/members?take=1`),
    );
    expect(members.members).toEqual([
      {
        id: "auth0|member-a",
        member_type: "user",
        type: "tenant",
        created_at: expect.any(String),
      },
    ]);
    expect(members.next).toBeTypeOf("string");

    const userGroups = await call(
      server,
      token,
      "GET",
      "/users/auth0|member-a/groups",
    );
    expect(userGroups.status).toBe(200);
    const memberships = await jsonArray(userGroups);
    expect(memberships).toEqual([
      expect.objectContaining({
        id,
        name: "Support",
        tenant_name: TENANT_ID,
        membership_created_at: expect.any(String),
      }),
    ]);
    const userGroupsTotals = await json(
      await call(
        server,
        token,
        "GET",
        "/users/auth0|member-a/groups?include_totals=true",
      ),
    );
    expect(userGroupsTotals).toMatchObject({ start: 0, total: 1 });
    expect(
      (await call(server, token, "GET", "/users/auth0|nobody/groups")).status,
    ).toBe(404);

    const removed = await call(
      server,
      token,
      "DELETE",
      `/groups/${id}/members`,
      { members: ["auth0|member-b"] },
    );
    expect(removed.status).toBe(204);
    const remaining = await json(
      await call(server, token, "GET", `/groups/${id}/members`),
    );
    expect(ids(remaining.members)).toEqual(["auth0|member-a"]);

    // SCIM owns the members of a connection group.
    const { groups } = server.env.data;
    if (!groups) throw new Error("groups adapter missing");
    const scimGroup = await groups.create(TENANT_ID, {
      name: "From IdP",
      type: "connection",
      connection_id: "mock-strategy",
    });
    const refused = await call(
      server,
      token,
      "POST",
      `/groups/${scimGroup.id}/members`,
      { members: ["auth0|member-a"] },
    );
    expect(refused.status).toBe(400);
    const renamed = await call(
      server,
      token,
      "PATCH",
      `/groups/${scimGroup.id}`,
      { name: "Renamed" },
    );
    expect(renamed.status).toBe(400);
  });

  it("assigns tenant-level roles to a group", async () => {
    const server = await setup();
    const { token } = server;
    const id = await createGroup(server, token, "Admins");
    const role = await server.env.data.roles.create(TENANT_ID, {
      name: "admin",
    });

    const assigned = await call(server, token, "POST", `/groups/${id}/roles`, {
      roles: [role.id],
    });
    expect(assigned.status).toBe(204);

    const tooMany = await call(server, token, "POST", `/groups/${id}/roles`, {
      roles: Array.from({ length: 11 }, (_, i) => `rol_${i}`),
    });
    expect(tooMany.status).toBe(400);

    const unknownRole = await call(
      server,
      token,
      "POST",
      `/groups/${id}/roles`,
      {
        roles: ["rol_missing"],
      },
    );
    expect(unknownRole.status).toBe(404);

    const roles = await json(
      await call(server, token, "GET", `/groups/${id}/roles`),
    );
    expect(ids(roles.roles)).toEqual([role.id]);

    const roleGroups = await json(
      await call(server, token, "GET", `/roles/${role.id}/groups`),
    );
    expect(ids(roleGroups.groups)).toEqual([id]);
    expect(
      (await call(server, token, "GET", "/roles/rol_missing/groups")).status,
    ).toBe(404);

    const removed = await call(server, token, "DELETE", `/groups/${id}/roles`, {
      roles: [role.id],
    });
    expect(removed.status).toBe(204);
    const after = await json(
      await call(server, token, "GET", `/groups/${id}/roles`),
    );
    expect(after.roles).toEqual([]);
  });

  it("keeps /users/{id}/roles direct-only", async () => {
    const server = await setup();
    const { token } = server;
    await createUser(server, "auth0|direct-only");
    const id = await createGroup(server, token, "Inherited");
    const role = await server.env.data.roles.create(TENANT_ID, {
      name: "inherited",
    });
    await call(server, token, "POST", `/groups/${id}/roles`, {
      roles: [role.id],
    });
    await call(server, token, "POST", `/groups/${id}/members`, {
      members: ["auth0|direct-only"],
    });

    const userRoles = await jsonArray(
      await call(server, token, "GET", "/users/auth0|direct-only/roles"),
    );
    expect(userRoles).toEqual([]);
    const roleUsers = await jsonArray(
      await call(server, token, "GET", `/roles/${role.id}/users`),
    );
    expect(roleUsers).toEqual([]);
  });

  it("assigns organization roles to a group and lists organization groups", async () => {
    const server = await setup();
    const { token } = server;
    const { data } = server.env;
    const organization = await data.organizations.create(TENANT_ID, {
      name: "acme",
    });
    const orgId = organization.id;
    const id = await createGroup(server, token, "Acme admins");
    await createGroup(server, token, "Unrelated");
    const role = await data.roles.create(TENANT_ID, { name: "org-admin" });

    const assigned = await call(
      server,
      token,
      "POST",
      `/organizations/${orgId}/groups/${id}/roles`,
      { roles: [role.id] },
    );
    expect(assigned.status).toBe(204);

    const orgRoles = await json(
      await call(
        server,
        token,
        "GET",
        `/organizations/${orgId}/groups/${id}/roles`,
      ),
    );
    expect(ids(orgRoles.roles)).toEqual([role.id]);
    // Not a tenant-level assignment.
    const tenantRoles = await json(
      await call(server, token, "GET", `/groups/${id}/roles`),
    );
    expect(tenantRoles.roles).toEqual([]);

    // A connection group of a connection enabled on the organization.
    const { groups } = data;
    if (!groups) throw new Error("groups adapter missing");
    await data.organizationConnections.create(TENANT_ID, orgId, {
      connection_id: "mock-strategy",
    });
    const scimGroup = await groups.create(TENANT_ID, {
      name: "From IdP",
      type: "connection",
      connection_id: "mock-strategy",
    });

    const orgGroups = await json(
      await call(server, token, "GET", `/organizations/${orgId}/groups`),
    );
    expect(ids(orgGroups.groups).sort()).toEqual([id, scimGroup.id].sort());
    const firstPage = await json(
      await call(server, token, "GET", `/organizations/${orgId}/groups?take=1`),
    );
    expect(ids(firstPage.groups)).toHaveLength(1);
    const secondPage = await json(
      await call(
        server,
        token,
        "GET",
        `/organizations/${orgId}/groups?take=1&from=${encodeURIComponent(String(firstPage.next))}`,
      ),
    );
    expect(
      [...ids(firstPage.groups), ...ids(secondPage.groups)].sort(),
    ).toEqual([id, scimGroup.id].sort());
    expect(secondPage.next).toBeUndefined();

    const roleGroups = await json(
      await call(
        server,
        token,
        "GET",
        `/organizations/${orgId}/roles/${role.id}/groups`,
      ),
    );
    expect(roleGroups.groups).toEqual([
      expect.objectContaining({ id, organization_id: orgId }),
    ]);

    // Auth0 requires read:roles as well as read:organization_groups.
    const withoutReadRoles = await getAdminToken({
      permissions: ["read:organization_groups"],
    });
    expect(
      (
        await call(
          server,
          withoutReadRoles,
          "GET",
          `/organizations/${orgId}/roles/${role.id}/groups`,
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await call(
          server,
          token,
          "GET",
          `/organizations/org_missing/groups/${id}/roles`,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await call(
          server,
          token,
          "GET",
          `/organizations/${orgId}/groups/grp_missing/roles`,
        )
      ).status,
    ).toBe(404);

    const removed = await call(
      server,
      token,
      "DELETE",
      `/organizations/${orgId}/groups/${id}/roles`,
      { roles: [role.id] },
    );
    expect(removed.status).toBe(204);
    const afterRemove = await json(
      await call(
        server,
        token,
        "GET",
        `/organizations/${orgId}/groups/${id}/roles`,
      ),
    );
    expect(afterRemove.roles).toEqual([]);
  });

  it("stores organization group roles under the organization id when the path uses its name", async () => {
    const server = await setup();
    const { token } = server;
    const { data } = server.env;
    const organization = await data.organizations.create(TENANT_ID, {
      name: "acme",
    });
    const orgId = organization.id;
    const id = await createGroup(server, token, "Acme by name");
    const role = await data.roles.create(TENANT_ID, { name: "by-name" });

    const assigned = await call(
      server,
      token,
      "POST",
      `/organizations/acme/groups/${id}/roles`,
      { roles: [role.id] },
    );
    expect(assigned.status).toBe(204);

    // Stored under the canonical id, so id-addressed reads see it.
    const byId = await json(
      await call(
        server,
        token,
        "GET",
        `/organizations/${orgId}/groups/${id}/roles`,
      ),
    );
    expect(ids(byId.roles)).toEqual([role.id]);
    const byName = await json(
      await call(
        server,
        token,
        "GET",
        `/organizations/acme/groups/${id}/roles`,
      ),
    );
    expect(ids(byName.roles)).toEqual([role.id]);

    const roleGroups = await json(
      await call(
        server,
        token,
        "GET",
        `/organizations/acme/roles/${role.id}/groups`,
      ),
    );
    expect(roleGroups.groups).toEqual([
      expect.objectContaining({ id, organization_id: orgId }),
    ]);
    const orgGroups = await json(
      await call(server, token, "GET", `/organizations/acme/groups`),
    );
    expect(ids(orgGroups.groups)).toEqual([id]);

    const removed = await call(
      server,
      token,
      "DELETE",
      `/organizations/acme/groups/${id}/roles`,
      { roles: [role.id] },
    );
    expect(removed.status).toBe(204);
    const after = await json(
      await call(
        server,
        token,
        "GET",
        `/organizations/${orgId}/groups/${id}/roles`,
      ),
    );
    expect(after.roles).toEqual([]);
  });

  it("pages a large set of organization groups with bounded source reads", async () => {
    const server = await setup();
    const { token } = server;
    const { data } = server.env;
    const { groups, groupRoles } = data;
    if (!groups || !groupRoles) throw new Error("groups adapters missing");
    const organization = await data.organizations.create(TENANT_ID, {
      name: "big",
    });
    const orgId = organization.id;
    await data.organizationConnections.create(TENANT_ID, orgId, {
      connection_id: "mock-strategy",
    });
    const role = await data.roles.create(TENANT_ID, { name: "member" });

    const expected = new Set<string>();
    // 150 connection groups, 60 tenant groups with an organization role, and
    // 10 connection groups that are in both sources.
    for (let i = 0; i < 160; i++) {
      const group = await groups.create(TENANT_ID, {
        name: `idp-${i}`,
        type: "connection",
        connection_id: "mock-strategy",
      });
      expected.add(group.id);
      if (i < 10)
        await groupRoles.assign(TENANT_ID, group.id, [role.id], orgId);
    }
    for (let i = 0; i < 60; i++) {
      const group = await groups.create(TENANT_ID, { name: `tenant-${i}` });
      expected.add(group.id);
      await groupRoles.assign(TENANT_ID, group.id, [role.id], orgId);
    }
    // Not in the organization.
    await groups.create(TENANT_ID, { name: "elsewhere" });

    // Record every source read the handler makes.
    const takes: (number | undefined)[] = [];
    const list = groups.list.bind(groups);
    groups.list = (tenantId, params) => {
      takes.push(params?.take);
      return list(tenantId, params);
    };
    const listOrganizationGroups =
      groupRoles.listOrganizationGroups.bind(groupRoles);
    groupRoles.listOrganizationGroups = (tenantId, organizationId, params) => {
      takes.push(params?.take);
      return listOrganizationGroups(tenantId, organizationId, params);
    };

    const seen: string[] = [];
    let from: string | undefined;
    let pages = 0;
    do {
      const query: string = from
        ? `?take=40&from=${encodeURIComponent(from)}`
        : "?take=40";
      const response = await call(
        server,
        token,
        "GET",
        `/organizations/${orgId}/groups${query}`,
      );
      expect(response.status).toBe(200);
      const body = await json(response);
      seen.push(...ids(body.groups));
      from = typeof body.next === "string" ? body.next : undefined;
      pages++;
    } while (from && pages < 20);

    expect(seen).toEqual([...expected].sort());
    expect(new Set(seen).size).toBe(seen.length);
    // One read per source per request, each a single bounded page.
    expect(takes.length).toBe(pages * 2);
    expect(takes.every((take) => take === 41)).toBe(true);
  });

  it("requires the group scopes", async () => {
    const server = await setup();
    const token = await getAdminToken({ permissions: ["read:users"] });
    const response = await call(server, token, "GET", "/groups");
    expect(response.status).toBe(403);
  });

  it("answers 501 when the data adapter has no groups", async () => {
    const server = await setup({
      wrapDataAdapter: (data) => ({
        ...data,
        groups: undefined,
        userGroups: undefined,
        groupRoles: undefined,
      }),
    });
    // The management app rethrows 5xx HTTPExceptions to the parent app's
    // error handler, so on the bare management app a 501 surfaces as a
    // rejection (as in analytics.spec.ts).
    await expect(
      call(server, server.token, "GET", "/groups"),
    ).rejects.toMatchObject({
      status: 501,
      message: "Groups are not supported by this data adapter",
    });
  });
});
