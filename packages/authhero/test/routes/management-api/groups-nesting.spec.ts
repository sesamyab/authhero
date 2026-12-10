import { describe, it, expect } from "vitest";
import { getTestServer } from "../../helpers/test-server";
import { getAdminToken } from "../../helpers/token";

// Nested groups (#1883 phase 2, an AuthHero extension): groups as members of
// other groups (member_type "group"), PATCH parent_id, and DELETE with
// ?recursive=true.

const TENANT_ID = "tenantId";

type Server = Awaited<ReturnType<typeof getTestServer>>;

async function setup() {
  const server = await getTestServer();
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

function members(body: Record<string, unknown>) {
  const list = Array.isArray(body.members) ? body.members : [];
  return list.map((member: unknown) => {
    if (typeof member !== "object" || member === null) return {};
    return Object.fromEntries(Object.entries(member));
  });
}

async function createGroup(server: Server, token: string, name: string) {
  const response = await call(server, token, "POST", "/groups", { name });
  expect(response.status).toBe(201);
  return String((await json(response)).id);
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

async function parentOf(server: Server, token: string, id: string) {
  const response = await call(server, token, "GET", `/groups/${id}`);
  expect(response.status).toBe(200);
  return (await json(response)).parent_id;
}

describe("nested groups", () => {
  it("nests a group by adding it as a member and lists it first", async () => {
    const server = await setup();
    const { token } = server;
    const parent = await createGroup(server, token, "Engineering");
    const child = await createGroup(server, token, "Backend");
    await createUser(server, "auth0|alice");

    const added = await call(
      server,
      token,
      "POST",
      `/groups/${parent}/members`,
      {
        members: [child, "auth0|alice"],
      },
    );
    expect(added.status).toBe(204);
    expect(await parentOf(server, token, child)).toBe(parent);
    expect(await parentOf(server, token, parent)).toBeUndefined();

    const listed = await call(
      server,
      token,
      "GET",
      `/groups/${parent}/members`,
    );
    expect(listed.status).toBe(200);
    const body = await json(listed);
    expect(members(body)).toEqual([
      {
        id: child,
        member_type: "group",
        type: "tenant",
        created_at: expect.any(String),
      },
      {
        id: "auth0|alice",
        member_type: "user",
        type: "tenant",
        created_at: expect.any(String),
      },
    ]);
    expect(body.next).toBeUndefined();

    // Adding it again is a no-op, as for users.
    const again = await call(
      server,
      token,
      "POST",
      `/groups/${parent}/members`,
      {
        members: [child],
      },
    );
    expect(again.status).toBe(204);
  });

  it("pages across child groups and users", async () => {
    const server = await setup();
    const { token } = server;
    const parent = await createGroup(server, token, "Parent");
    const children = [
      await createGroup(server, token, "C1"),
      await createGroup(server, token, "C2"),
    ];
    for (const user of ["auth0|u1", "auth0|u2", "auth0|u3"]) {
      await createUser(server, user);
    }
    await call(server, token, "POST", `/groups/${parent}/members`, {
      members: [...children, "auth0|u1", "auth0|u2", "auth0|u3"],
    });

    const seen: string[] = [];
    const kinds: string[] = [];
    let from: string | undefined;
    for (let page = 0; page < 10; page++) {
      const query = `take=2${from ? `&from=${encodeURIComponent(from)}` : ""}`;
      const response = await call(
        server,
        token,
        "GET",
        `/groups/${parent}/members?${query}`,
      );
      expect(response.status).toBe(200);
      const body = await json(response);
      for (const member of members(body)) {
        seen.push(String(member.id));
        kinds.push(String(member.member_type));
      }
      if (typeof body.next !== "string") break;
      from = body.next;
    }
    expect(seen).toEqual([
      ...children.sort(),
      "auth0|u1",
      "auth0|u2",
      "auth0|u3",
    ]);
    expect(kinds).toEqual(["group", "group", "user", "user", "user"]);

    // A page exactly full of groups only points on when users follow.
    const onlyGroups = await createGroup(server, token, "OnlyGroups");
    const leaf = await createGroup(server, token, "Leaf");
    await call(server, token, "POST", `/groups/${onlyGroups}/members`, {
      members: [leaf],
    });
    const single = await json(
      await call(server, token, "GET", `/groups/${onlyGroups}/members?take=1`),
    );
    expect(members(single).map((m) => m.id)).toEqual([leaf]);
    expect(single.next).toBeUndefined();

    const bad = await call(
      server,
      token,
      "GET",
      `/groups/${parent}/members?from=not-a-cursor`,
    );
    expect(bad.status).toBe(400);
    expect((await json(bad)).errorCode).toBe("invalid_query_string");
  });

  it("resumes the users from a checkpoint issued before nesting", async () => {
    const server = await setup();
    const { token } = server;
    const parent = await createGroup(server, token, "Parent");
    const child = await createGroup(server, token, "Child");
    for (const user of ["auth0|u1", "auth0|u2", "auth0|u3"]) {
      await createUser(server, user);
    }
    await call(server, token, "POST", `/groups/${parent}/members`, {
      members: [child, "auth0|u1", "auth0|u2", "auth0|u3"],
    });

    // Before nesting, `next` was the user list's own checkpoint.
    const legacy = await server.env.data.userGroups.listMembers(
      TENANT_ID,
      parent,
      { take: 1 },
    );
    expect(typeof legacy.next).toBe("string");

    const response = await call(
      server,
      token,
      "GET",
      `/groups/${parent}/members?take=5&from=${encodeURIComponent(String(legacy.next))}`,
    );
    expect(response.status).toBe(200);
    const body = await json(response);
    expect(members(body).map((m) => m.id)).toEqual(["auth0|u2", "auth0|u3"]);
    expect(body.next).toBeUndefined();
  });

  it("does not move a group when a PATCH's other fields conflict", async () => {
    const server = await setup();
    const { token } = server;
    const a = await createGroup(server, token, "A");
    const b = await createGroup(server, token, "B");
    await createGroup(server, token, "Taken");

    const conflict = await call(server, token, "PATCH", `/groups/${b}`, {
      parent_id: a,
      name: "Taken",
    });
    expect(conflict.status).toBe(409);
    expect(await parentOf(server, token, b)).toBeUndefined();

    const moved = await call(server, token, "PATCH", `/groups/${b}`, {
      parent_id: a,
      name: "Renamed",
    });
    expect(moved.status).toBe(200);
    const body = await json(moved);
    expect(body.parent_id).toBe(a);
    expect(body.name).toBe("Renamed");
  });

  it("rejects a group that already has a parent with 409", async () => {
    const server = await setup();
    const { token } = server;
    const a = await createGroup(server, token, "A");
    const b = await createGroup(server, token, "B");
    const child = await createGroup(server, token, "Child");
    await call(server, token, "POST", `/groups/${a}/members`, {
      members: [child],
    });

    const response = await call(server, token, "POST", `/groups/${b}/members`, {
      members: [child],
    });
    expect(response.status).toBe(409);
    expect(await json(response)).toEqual({
      statusCode: 409,
      error: "Conflict",
      message: expect.stringContaining("already nested"),
      errorCode: "conflict",
    });
    expect(await parentOf(server, token, child)).toBe(a);

    // PATCH moves it explicitly.
    const moved = await call(server, token, "PATCH", `/groups/${child}`, {
      parent_id: b,
    });
    expect(moved.status).toBe(200);
    expect((await json(moved)).parent_id).toBe(b);
  });

  it("rejects cycles and nesting deeper than the limit with 400", async () => {
    const server = await setup();
    const { token } = server;
    const a = await createGroup(server, token, "A");
    const b = await createGroup(server, token, "B");
    await call(server, token, "PATCH", `/groups/${b}`, { parent_id: a });

    const self = await call(server, token, "PATCH", `/groups/${a}`, {
      parent_id: a,
    });
    expect(self.status).toBe(400);
    expect((await json(self)).errorCode).toBe("invalid_body");

    const cycle = await call(server, token, "POST", `/groups/${b}/members`, {
      members: [a],
    });
    expect(cycle.status).toBe(400);
    expect(await parentOf(server, token, a)).toBeUndefined();

    // init({ groupsMaxDepth: 1 }): B (one ancestor) can't get a child.
    server.env.groupsMaxDepth = 1;
    const c = await createGroup(server, token, "C");
    const tooDeep = await call(server, token, "PATCH", `/groups/${c}`, {
      parent_id: b,
    });
    expect(tooDeep.status).toBe(400);
    expect(String((await json(tooDeep)).message)).toContain("1 levels");
    const ok = await call(server, token, "PATCH", `/groups/${c}`, {
      parent_id: a,
    });
    expect(ok.status).toBe(200);
  });

  it("only nests groups in tenant groups", async () => {
    const server = await setup();
    const { token } = server;
    const tenantGroup = await createGroup(server, token, "Tenant");
    const connectionGroup = await server.env.data.groups!.create(TENANT_ID, {
      name: "From IdP",
      type: "connection",
      connection_id: "con_scim",
    });

    // A connection group can be nested in a tenant group...
    const nested = await call(
      server,
      token,
      "PATCH",
      `/groups/${connectionGroup.id}`,
      { parent_id: tenantGroup },
    );
    expect(nested.status).toBe(200);

    // ...but can't contain groups: SCIM owns its members.
    const child = await createGroup(server, token, "Child");
    const viaPatch = await call(server, token, "PATCH", `/groups/${child}`, {
      parent_id: connectionGroup.id,
    });
    expect(viaPatch.status).toBe(400);
    expect((await json(viaPatch)).errorCode).toBe("invalid_body");
    const viaMembers = await call(
      server,
      token,
      "POST",
      `/groups/${connectionGroup.id}/members`,
      { members: [child] },
    );
    expect(viaMembers.status).toBe(400);

    const missing = await call(server, token, "PATCH", `/groups/${child}`, {
      parent_id: "grp_doesnotexist1234",
    });
    expect(missing.status).toBe(404);
    expect((await json(missing)).errorCode).toBe("inexistent_group");

    const missingMember = await call(
      server,
      token,
      "POST",
      `/groups/${tenantGroup}/members`,
      { members: ["grp_doesnotexist1234"] },
    );
    expect(missingMember.status).toBe(404);
  });

  it("detaches with DELETE members or PATCH parent_id null", async () => {
    const server = await setup();
    const { token } = server;
    const parent = await createGroup(server, token, "Parent");
    const other = await createGroup(server, token, "Other");
    const a = await createGroup(server, token, "A");
    const b = await createGroup(server, token, "B");
    await call(server, token, "POST", `/groups/${parent}/members`, {
      members: [a, b],
    });

    // Removing a group from a group it is not nested in is ignored.
    const ignored = await call(
      server,
      token,
      "DELETE",
      `/groups/${other}/members`,
      { members: [a] },
    );
    expect(ignored.status).toBe(204);
    expect(await parentOf(server, token, a)).toBe(parent);

    const removed = await call(
      server,
      token,
      "DELETE",
      `/groups/${parent}/members`,
      { members: [a] },
    );
    expect(removed.status).toBe(204);
    expect(await parentOf(server, token, a)).toBeUndefined();

    const patched = await call(server, token, "PATCH", `/groups/${b}`, {
      parent_id: null,
      description: "top level now",
    });
    expect(patched.status).toBe(200);
    const body = await json(patched);
    expect(body.parent_id).toBeUndefined();
    expect(body.description).toBe("top level now");
  });

  it("deletes a group with child groups only with recursive=true", async () => {
    const server = await setup();
    const { token } = server;
    const parent = await createGroup(server, token, "Parent");
    const child = await createGroup(server, token, "Child");
    const grandchild = await createGroup(server, token, "Grandchild");
    await call(server, token, "PATCH", `/groups/${child}`, {
      parent_id: parent,
    });
    await call(server, token, "PATCH", `/groups/${grandchild}`, {
      parent_id: child,
    });

    const refused = await call(server, token, "DELETE", `/groups/${parent}`);
    expect(refused.status).toBe(409);
    expect((await json(refused)).errorCode).toBe("conflict");

    const deleted = await call(
      server,
      token,
      "DELETE",
      `/groups/${parent}?recursive=true`,
    );
    expect(deleted.status).toBe(204);
    for (const id of [parent, child, grandchild]) {
      const response = await call(server, token, "GET", `/groups/${id}`);
      expect(response.status).toBe(404);
    }
  });
});
