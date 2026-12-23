import { describe, it, expect, vi } from "vitest";
import { getTestServer } from "../../helpers/test-server";
import { mintScimToken } from "../../../src/helpers/scim/mint-token";
import {
  DEFAULT_CHUNK_SIZE,
  INLINE_MEMBER_CHANGES,
  SCIM_GROUP_MEMBERS_KIND,
  advanceScimGroupMembers,
  releaseMembershipChanges,
  cancelGroupOperations,
  resumeScimGroupMemberships,
  stageMembershipChanges,
  unfinishedGroupOperations,
} from "../../../src/helpers/scim/group-members";
import { cleanupScimGroupMemberOperations } from "../../../src/helpers/users-import-cleanup";

const TENANT = "tenantId";
const GROUP_URN = "urn:ietf:params:scim:schemas:core:2.0:Group";
const PATCH_URN = "urn:ietf:params:scim:api:messages:2.0:PatchOp";

type Env = Awaited<ReturnType<typeof getTestServer>>["env"];

async function setupScim(
  env: Env,
  options: { name?: string; scopes?: string[] } = {},
) {
  const connection = await env.data.connections.create(TENANT, {
    name: options.name ?? "okta-ent",
    strategy: "oidc",
    options: {},
  });
  await env.data.scimConfigurations!.create(TENANT, {
    connection_id: connection.id,
    user_id_attribute: "externalId",
    mapping: [],
  });
  const minted = await mintScimToken();
  await env.data.scimTokens!.create(TENANT, {
    token_id: minted.token_id,
    connection_id: connection.id,
    token_hash: minted.token_hash,
    scopes: options.scopes ?? [],
  });
  return { connection, token: minted.token };
}

async function mintToken(env: Env, connectionId: string, scopes: string[]) {
  const minted = await mintScimToken();
  await env.data.scimTokens!.create(TENANT, {
    token_id: minted.token_id,
    connection_id: connectionId,
    token_hash: minted.token_hash,
    scopes,
  });
  return minted.token;
}

async function createUser(env: Env, connection: string, id: string) {
  return env.data.users.create(TENANT, {
    user_id: `oidc|${id}`,
    email: `${id}@example.com`,
    email_verified: true,
    is_social: false,
    provider: "oidc",
    connection,
  });
}

function headers(token: string) {
  return {
    authorization: `Bearer ${token}`,
    "tenant-id": TENANT,
    "content-type": "application/scim+json",
  };
}

async function memberIds(env: Env, groupId: string): Promise<string[]> {
  const { members } = await env.data.userGroups!.listMembers(TENANT, groupId, {
    take: 1000,
  });
  return members.map((m) => m.user_id).sort();
}

describe("SCIM /Groups endpoints", () => {
  it("runs the Okta-style group lifecycle", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env);
    const base = `/scim/v2/connections/${connection.id}`;
    const h = headers(token);
    const alice = await createUser(env, connection.name, "alice");
    const bob = await createUser(env, connection.name, "bob");

    // Lookup before create.
    const lookup = await app.request(
      `${base}/Groups?filter=${encodeURIComponent('displayName eq "Engineering"')}`,
      { headers: h },
      env,
    );
    expect(lookup.status).toBe(200);
    expect((await lookup.json()).totalResults).toBe(0);

    const create = await app.request(
      `${base}/Groups`,
      {
        method: "POST",
        headers: h,
        body: JSON.stringify({
          schemas: [GROUP_URN],
          displayName: "Engineering",
          externalId: "okta-eng",
          members: [{ value: alice.user_id, display: "alice" }],
        }),
      },
      env,
    );
    expect(create.status).toBe(201);
    const created = await create.json();
    expect(created.id).toMatch(/^grp_/);
    expect(created.schemas).toEqual([GROUP_URN]);
    expect(created.displayName).toBe("Engineering");
    expect(created.externalId).toBe("okta-eng");
    expect(created.members).toEqual([
      expect.objectContaining({ value: alice.user_id, type: "User" }),
    ]);
    expect(created.meta.resourceType).toBe("Group");
    expect(create.headers.get("location")).toBe(
      `http://localhost${base}/Groups/${created.id}`,
    );

    // Stored as a connection group of this connection.
    const stored = await env.data.groups!.get(TENANT, created.id);
    expect(stored).toMatchObject({
      type: "connection",
      connection_id: connection.id,
      name: "Engineering",
      external_id: "okta-eng",
    });

    // displayName is unique per connection.
    const duplicate = await app.request(
      `${base}/Groups`,
      {
        method: "POST",
        headers: h,
        body: JSON.stringify({
          schemas: [GROUP_URN],
          displayName: "Engineering",
        }),
      },
      env,
    );
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).scimType).toBe("uniqueness");

    // Okta: add bob, remove alice by value filter.
    const patch = await app.request(
      `${base}/Groups/${created.id}`,
      {
        method: "PATCH",
        headers: h,
        body: JSON.stringify({
          schemas: [PATCH_URN],
          Operations: [
            { op: "add", path: "members", value: [{ value: bob.user_id }] },
            {
              op: "remove",
              path: `members[value eq "${alice.user_id}"]`,
            },
          ],
        }),
      },
      env,
    );
    expect(patch.status).toBe(204);
    expect(await memberIds(env, created.id)).toEqual([bob.user_id]);

    // Okta PUT: rename and replace the member set.
    const put = await app.request(
      `${base}/Groups/${created.id}`,
      {
        method: "PUT",
        headers: h,
        body: JSON.stringify({
          schemas: [GROUP_URN],
          id: created.id,
          displayName: "Engineering Team",
          members: [{ value: alice.user_id }, { value: bob.user_id }],
        }),
      },
      env,
    );
    expect(put.status).toBe(200);
    const replaced = await put.json();
    expect(replaced.displayName).toBe("Engineering Team");
    expect(replaced.externalId).toBe("okta-eng");
    expect(
      replaced.members.map((m: { value: string }) => m.value).sort(),
    ).toEqual([alice.user_id, bob.user_id].sort());

    // Lookup by externalId.
    const byExternalId = await app.request(
      `${base}/Groups?filter=${encodeURIComponent('externalId eq "okta-eng"')}`,
      { headers: h },
      env,
    );
    const byExternalIdBody = await byExternalId.json();
    expect(byExternalIdBody.totalResults).toBe(1);
    expect(byExternalIdBody.Resources[0].id).toBe(created.id);

    // Delete.
    const del = await app.request(
      `${base}/Groups/${created.id}`,
      { method: "DELETE", headers: h },
      env,
    );
    expect(del.status).toBe(204);
    const gone = await app.request(
      `${base}/Groups/${created.id}`,
      { headers: h },
      env,
    );
    expect(gone.status).toBe(404);
    expect(
      await env.data.userGroups!.listGroups(TENANT, alice.user_id),
    ).toMatchObject({ groups: [] });
  });

  it("provisions Unicode displayNames exactly as sent", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env);
    const base = `/scim/v2/connections/${connection.id}`;
    const h = headers(token);

    const send = (method: string, path: string, body: unknown) =>
      app.request(
        `${base}${path}`,
        { method, headers: h, body: JSON.stringify(body) },
        env,
      );
    const lookup = async (filter: string): Promise<string[]> => {
      const res = await app.request(
        `${base}/Groups?filter=${encodeURIComponent(filter)}`,
        { headers: h },
        env,
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      return body.Resources.map((r: { id: string }) => r.id);
    };

    const create = await send("POST", "/Groups", {
      schemas: [GROUP_URN],
      displayName: "Säljare",
      externalId: "sales-se",
    });
    expect(create.status).toBe(201);
    const created = await create.json();
    expect(created.displayName).toBe("Säljare");

    // Found by its UTF-8 spelling, by JSON \u escapes, and in a compound
    // filter evaluated in memory.
    expect(await lookup('displayName eq "Säljare"')).toEqual([created.id]);
    expect(await lookup('displayName eq "S\\u00e4ljare"')).toEqual([
      created.id,
    ]);
    expect(
      await lookup('displayName eq "Säljare" or externalId eq "nope"'),
    ).toEqual([created.id]);
    // The decomposed spelling is a different name.
    expect(await lookup('displayName eq "Sa\u0308ljare"')).toEqual([]);

    // PUT renames to Japanese.
    const put = await send("PUT", `/Groups/${created.id}`, {
      schemas: [GROUP_URN],
      displayName: "営業チーム",
    });
    expect(put.status).toBe(200);
    expect((await put.json()).displayName).toBe("営業チーム");
    expect(await lookup('displayName eq "営業チーム"')).toEqual([created.id]);

    // PATCH with a path, then without one, to emoji names.
    const patchPath = await send("PATCH", `/Groups/${created.id}`, {
      schemas: [PATCH_URN],
      Operations: [
        { op: "replace", path: "displayName", value: "🚀 Launch 👩\u200D💻" },
      ],
    });
    expect(patchPath.status).toBe(204);
    expect((await env.data.groups!.get(TENANT, created.id))?.name).toBe(
      "🚀 Launch 👩\u200D💻",
    );
    expect(
      await lookup('displayName eq "\\ud83d\\ude80 Launch 👩\u200D💻"'),
    ).toEqual([created.id]);

    const decomposed = "Sa\u0308ljare åäö";
    const patchValue = await send("PATCH", `/Groups/${created.id}`, {
      schemas: [PATCH_URN],
      Operations: [{ op: "replace", value: { displayName: decomposed } }],
    });
    expect(patchValue.status).toBe(204);
    const get = await app.request(
      `${base}/Groups/${created.id}`,
      { headers: h },
      env,
    );
    // Returned exactly as sent: not normalized to the composed form.
    expect((await get.json()).displayName).toBe(decomposed);

    // A second group with the same name conflicts.
    const duplicate = await send("POST", "/Groups", {
      schemas: [GROUP_URN],
      displayName: decomposed,
    });
    expect(duplicate.status).toBe(409);
  });

  it("matches displayName exactly in compound filters too", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env);
    const base = `/scim/v2/connections/${connection.id}`;
    const h = headers(token);
    const kelvin = String.fromCodePoint(0x212a); // lowercases to "k"

    const ids: Record<string, string> = {};
    for (const displayName of [kelvin, "K", "Other"]) {
      const res = await app.request(
        `${base}/Groups`,
        {
          method: "POST",
          headers: h,
          body: JSON.stringify({ schemas: [GROUP_URN], displayName }),
        },
        env,
      );
      expect(res.status).toBe(201);
      ids[displayName] = (await res.json()).id;
    }
    const lookup = async (filter: string): Promise<string[]> => {
      const res = await app.request(
        `${base}/Groups?filter=${encodeURIComponent(filter)}`,
        { headers: h },
        env,
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      return body.Resources.map((r: { id: string }) => r.id).sort();
    };

    // Targeted lookup and in-memory scan agree on what each clause matches.
    expect(await lookup('displayName eq "K"')).toEqual([ids["K"]]);
    expect(
      await lookup('displayName eq "K" or displayName eq "Other"'),
    ).toEqual([ids["K"], ids["Other"]].sort());
    expect(await lookup('displayName eq "k"')).toEqual([]);
    expect(
      await lookup('displayName eq "k" or displayName eq "Other"'),
    ).toEqual([ids["Other"]]);
    expect(
      await lookup(`displayName eq "${kelvin}" or displayName eq "Other"`),
    ).toEqual([ids[kelvin], ids["Other"]].sort());
  });

  it("rejects displayNames outside the group-name rule", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env);
    const base = `/scim/v2/connections/${connection.id}`;
    const h = headers(token);
    const send = (method: string, path: string, body: unknown) =>
      app.request(
        `${base}${path}`,
        { method, headers: h, body: JSON.stringify(body) },
        env,
      );

    const create = await send("POST", "/Groups", {
      schemas: [GROUP_URN],
      displayName: "Valid",
    });
    const { id } = await create.json();

    for (const displayName of [
      "",
      "🚀".repeat(129),
      "line\nbreak",
      "nul\u0000",
      "sep\u2029arator",
      "bidi\u202Eoverride",
      "invisible\uFEFF",
      "lone\uDE80surrogate",
    ]) {
      const label = JSON.stringify(displayName);
      const post = await send("POST", "/Groups", {
        schemas: [GROUP_URN],
        displayName,
      });
      expect(post.status, label).toBe(400);
      expect((await post.json()).scimType, label).toBe("invalidValue");
      const put = await send("PUT", `/Groups/${id}`, {
        schemas: [GROUP_URN],
        displayName,
      });
      expect(put.status, label).toBe(400);
      const patch = await send("PATCH", `/Groups/${id}`, {
        schemas: [PATCH_URN],
        Operations: [
          { op: "replace", path: "displayName", value: displayName },
        ],
      });
      expect(patch.status, label).toBe(400);
    }

    // 128 emoji is 256 UTF-16 units but within the 128-character limit.
    const longest = await send("POST", "/Groups", {
      schemas: [GROUP_URN],
      displayName: "🚀".repeat(128),
    });
    expect(longest.status).toBe(201);

    const { groups } = await env.data.groups!.list(TENANT, {
      connection_id: connection.id,
      type: "connection",
    });
    expect(groups.map((g) => g.name).sort()).toEqual(
      ["Valid", "🚀".repeat(128)].sort(),
    );
  });

  it("accepts Entra-style PATCH operations", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env, { name: "entra" });
    const base = `/scim/v2/connections/${connection.id}`;
    const h = headers(token);
    const alice = await createUser(env, connection.name, "alice");
    const bob = await createUser(env, connection.name, "bob");

    const create = await app.request(
      `${base}/Groups`,
      {
        method: "POST",
        headers: h,
        body: JSON.stringify({
          schemas: [GROUP_URN],
          displayName: "Sales",
          externalId: "entra-sales",
          members: [],
        }),
      },
      env,
    );
    const { id } = await create.json();

    const patch = (Operations: unknown[]) =>
      app.request(
        `${base}/Groups/${id}`,
        {
          method: "PATCH",
          headers: h,
          body: JSON.stringify({ schemas: [PATCH_URN], Operations }),
        },
        env,
      );

    expect(
      (
        await patch([
          {
            op: "Add",
            path: "members",
            value: [{ value: alice.user_id }, { value: bob.user_id }],
          },
        ])
      ).status,
    ).toBe(204);
    expect(await memberIds(env, id)).toEqual(
      [alice.user_id, bob.user_id].sort(),
    );

    // Adding an existing member again is a no-op.
    expect(
      (
        await patch([
          { op: "Add", path: "members", value: [{ value: alice.user_id }] },
        ])
      ).status,
    ).toBe(204);
    expect(await memberIds(env, id)).toHaveLength(2);

    expect(
      (
        await patch([
          { op: "Remove", path: "members", value: [{ value: alice.user_id }] },
          { op: "Replace", path: "displayName", value: "Sales EMEA" },
        ])
      ).status,
    ).toBe(204);
    expect(await memberIds(env, id)).toEqual([bob.user_id]);

    // Entra reads groups with excludedAttributes=members.
    const get = await app.request(
      `${base}/Groups/${id}?excludedAttributes=members`,
      { headers: h },
      env,
    );
    const body = await get.json();
    expect(body.displayName).toBe("Sales EMEA");
    expect(body.members).toBeUndefined();

    // Pathless replace (Okta) and remove-all.
    expect(
      (
        await patch([
          { op: "replace", value: { id, displayName: "Sales" } },
          { op: "remove", path: "members" },
        ])
      ).status,
    ).toBe(204);
    expect(await memberIds(env, id)).toEqual([]);
    expect((await env.data.groups!.get(TENANT, id))?.name).toBe("Sales");

    // Search endpoint.
    const search = await app.request(
      `${base}/Groups/.search`,
      {
        method: "POST",
        headers: h,
        body: JSON.stringify({ filter: 'displayName eq "Sales"' }),
      },
      env,
    );
    expect(search.status).toBe(200);
    expect((await search.json()).Resources[0].id).toBe(id);
  });

  it("only accepts user members of the same connection", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env);
    const other = await env.data.connections.create(TENANT, {
      name: "other-conn",
      strategy: "oidc",
      options: {},
    });
    const base = `/scim/v2/connections/${connection.id}`;
    const h = headers(token);
    const outsider = await createUser(env, other.name, "outsider");

    const foreign = await app.request(
      `${base}/Groups`,
      {
        method: "POST",
        headers: h,
        body: JSON.stringify({
          schemas: [GROUP_URN],
          displayName: "Mixed",
          members: [{ value: outsider.user_id }],
        }),
      },
      env,
    );
    expect(foreign.status).toBe(400);
    expect((await foreign.json()).scimType).toBe("invalidValue");
    // The rejected request left no group behind.
    const { groups } = await env.data.groups!.list(TENANT, {
      connection_id: connection.id,
    });
    expect(groups).toHaveLength(0);

    const nested = await app.request(
      `${base}/Groups`,
      {
        method: "POST",
        headers: h,
        body: JSON.stringify({
          schemas: [GROUP_URN],
          displayName: "Nested",
          members: [{ value: "grp_whatever", type: "Group" }],
        }),
      },
      env,
    );
    expect(nested.status).toBe(400);

    // Groups of another connection, and tenant groups, are not visible.
    const otherGroup = await env.data.groups!.create(TENANT, {
      type: "connection",
      name: "Theirs",
      connection_id: other.id,
    });
    const tenantGroup = await env.data.groups!.create(TENANT, {
      name: "Tenant group",
    });
    for (const groupId of [otherGroup.id, tenantGroup.id]) {
      const res = await app.request(
        `${base}/Groups/${groupId}`,
        { headers: h },
        env,
      );
      expect(res.status).toBe(404);
    }
    const list = await app.request(`${base}/Groups`, { headers: h }, env);
    expect((await list.json()).totalResults).toBe(0);
  });

  describe("rejected writes leave the group untouched", () => {
    async function setupGroup() {
      const server = await getTestServer();
      const { env } = server;
      const { connection, token } = await setupScim(env);
      const alice = await createUser(env, connection.name, "alice");
      const group = await env.data.groups!.create(TENANT, {
        type: "connection",
        name: "Original",
        connection_id: connection.id,
      });
      const url = `/scim/v2/connections/${connection.id}/Groups/${group.id}`;
      return { ...server, connection, token, alice, group, url };
    }

    it("does not rename on a PATCH whose new member is unknown", async () => {
      const { app, env, token, group, url } = await setupGroup();
      const res = await app.request(
        url,
        {
          method: "PATCH",
          headers: headers(token),
          body: JSON.stringify({
            schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
            Operations: [
              { op: "replace", path: "displayName", value: "Renamed" },
              { op: "add", path: "members", value: [{ value: "oidc|nope" }] },
            ],
          }),
        },
        env,
      );
      expect(res.status).toBe(400);
      expect((await env.data.groups!.get(TENANT, group.id))?.name).toBe(
        "Original",
      );
      expect(await memberIds(env, group.id)).toEqual([]);
    });

    it("does not rename on a PUT whose members are rejected", async () => {
      const { app, env, token, alice, group, url } = await setupGroup();
      for (const members of [
        [{ value: alice.user_id }, { value: "oidc|nope" }],
        [{ value: alice.user_id }, { value: "grp_other", type: "Group" }],
      ]) {
        const res = await app.request(
          url,
          {
            method: "PUT",
            headers: headers(token),
            body: JSON.stringify({
              schemas: [GROUP_URN],
              displayName: "Renamed",
              members,
            }),
          },
          env,
        );
        expect(res.status).toBe(400);
      }
      expect((await env.data.groups!.get(TENANT, group.id))?.name).toBe(
        "Original",
      );
      expect(await memberIds(env, group.id)).toEqual([]);
    });

    // The rollback itself is covered per adapter (including the D1 batch in
    // packages/drizzle); here the routes must use that single atomic write
    // and never the separate membership calls.
    function forbidSeparateMemberWrites(env: Env) {
      const userGroups = env.data.userGroups!;
      const { assign, remove } = userGroups;
      userGroups.assign = async () => {
        throw new Error("membership written outside the group write");
      };
      userGroups.remove = async () => {
        throw new Error("membership written outside the group write");
      };
      return () => {
        userGroups.assign = assign;
        userGroups.remove = remove;
      };
    }

    it("commits a rename and its inline members in one write", async () => {
      const { app, env, connection, token, alice, group, url } =
        await setupGroup();
      const bob = await createUser(env, connection.name, "bob");
      await env.data.userGroups!.assign(TENANT, group.id, [bob.user_id]);
      const restore = forbidSeparateMemberWrites(env);
      try {
        const res = await app.request(
          url,
          {
            method: "PATCH",
            headers: headers(token),
            body: JSON.stringify({
              schemas: [PATCH_URN],
              Operations: [
                { op: "replace", path: "displayName", value: "Renamed" },
                {
                  op: "add",
                  path: "members",
                  value: [{ value: alice.user_id }],
                },
                {
                  op: "remove",
                  path: `members[value eq "${bob.user_id}"]`,
                },
              ],
            }),
          },
          env,
        );
        expect(res.status).toBe(204);
      } finally {
        restore();
      }
      expect((await env.data.groups!.get(TENANT, group.id))?.name).toBe(
        "Renamed",
      );
      expect(await memberIds(env, group.id)).toEqual([alice.user_id]);
    });

    it("creates a group and its inline members in one write", async () => {
      const { app, env, connection, token, alice } = await setupGroup();
      const restore = forbidSeparateMemberWrites(env);
      let id: string;
      try {
        const res = await app.request(
          `/scim/v2/connections/${connection.id}/Groups`,
          {
            method: "POST",
            headers: headers(token),
            body: JSON.stringify({
              schemas: [GROUP_URN],
              displayName: "Created",
              members: [{ value: alice.user_id }],
            }),
          },
          env,
        );
        expect(res.status).toBe(201);
        ({ id } = await res.json());
      } finally {
        restore();
      }
      expect(await memberIds(env, id)).toEqual([alice.user_id]);
    });

    it("leaves members alone when the rename conflicts at write time", async () => {
      const { app, env, connection, token, alice, group, url } =
        await setupGroup();
      // Another writer takes the name between the pre-check and the write.
      const groups = env.data.groups!;
      const { list } = groups;
      groups.list = async (tenantId, params) => {
        const result = await list(tenantId, params);
        if (params?.name === "Taken") {
          await groups.create(TENANT, {
            type: "connection",
            name: "Taken",
            connection_id: connection.id,
          });
          groups.list = list;
          return { ...result, groups: [] };
        }
        return result;
      };
      try {
        const res = await app.request(
          url,
          {
            method: "PATCH",
            headers: headers(token),
            body: JSON.stringify({
              schemas: [PATCH_URN],
              Operations: [
                { op: "replace", path: "displayName", value: "Taken" },
                {
                  op: "add",
                  path: "members",
                  value: [{ value: alice.user_id }],
                },
              ],
            }),
          },
          env,
        );
        expect(res.status).toBe(409);
      } finally {
        groups.list = list;
      }
      expect((await groups.get(TENANT, group.id))?.name).toBe("Original");
      expect(await memberIds(env, group.id)).toEqual([]);
    });
  });

  it("lets a large POST be retried after staging its members failed", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env);
    const url = `/scim/v2/connections/${connection.id}/Groups`;
    // Unknown users are allowed here: staged rows record them as failed.
    const members = Array.from(
      { length: INLINE_MEMBER_CHANGES + 1 },
      (_, i) => ({
        value: `oidc|staged${i}`,
      }),
    );
    const body = JSON.stringify({
      schemas: [GROUP_URN],
      displayName: "Large",
      externalId: "okta-large",
      members,
    });

    const rows = env.data.tenantOperationRows!;
    const { createMany } = rows;
    rows.createMany = async () => {
      throw new Error("staging failed");
    };
    try {
      const failed = await app.request(
        url,
        { method: "POST", headers: headers(token), body },
        env,
      );
      expect(failed.status).toBe(500);
    } finally {
      rows.createMany = createMany;
    }
    // Neither the group nor a live operation is left behind.
    const { groups } = await env.data.groups!.list(TENANT, {
      connection_id: connection.id,
    });
    expect(groups).toEqual([]);
    const { operations } = await env.data.tenantOperations!.list({
      tenant_id: TENANT,
      kind: SCIM_GROUP_MEMBERS_KIND,
    });
    expect(operations.map((op) => op.status)).toEqual(["failed"]);

    const retry = await app.request(
      url,
      { method: "POST", headers: headers(token), body },
      env,
    );
    expect(retry.status).toBe(201);
    const { id } = await retry.json();
    expect(
      (await unfinishedGroupOperations(env.data, TENANT, id)).length +
        (
          await env.data.tenantOperations!.list({
            tenant_id: TENANT,
            kind: SCIM_GROUP_MEMBERS_KIND,
          })
        ).operations.filter((op) => op.status === "succeeded").length,
    ).toBe(1);
  });

  describe("staged updates", () => {
    async function setupStaged() {
      const server = await getTestServer();
      const { env } = server;
      const { connection, token } = await setupScim(env);
      const group = await env.data.groups!.create(TENANT, {
        type: "connection",
        name: "Original",
        connection_id: connection.id,
      });
      const url = `/scim/v2/connections/${connection.id}/Groups/${group.id}`;
      // Unknown users are allowed: staged rows record them as failed.
      const value = Array.from(
        { length: INLINE_MEMBER_CHANGES + 1 },
        (_, i) => ({ value: `oidc|staged${i}` }),
      );
      const body = (name: string) =>
        JSON.stringify({
          schemas: [PATCH_URN],
          Operations: [
            { op: "replace", path: "displayName", value: name },
            { op: "add", path: "members", value },
          ],
        });
      return { ...server, connection, token, group, url, body };
    }

    async function operationStatuses(env: Env) {
      const { operations } = await env.data.tenantOperations!.list({
        tenant_id: TENANT,
        kind: SCIM_GROUP_MEMBERS_KIND,
      });
      return operations.map((op) => op.status);
    }

    it("keeps the old name when staging the members fails", async () => {
      const { app, env, token, group, url, body } = await setupStaged();
      const rows = env.data.tenantOperationRows!;
      const { createMany } = rows;
      rows.createMany = async () => {
        throw new Error("staging failed");
      };
      try {
        const res = await app.request(
          url,
          { method: "PATCH", headers: headers(token), body: body("Renamed") },
          env,
        );
        expect(res.status).toBe(500);
      } finally {
        rows.createMany = createMany;
      }
      expect((await env.data.groups!.get(TENANT, group.id))?.name).toBe(
        "Original",
      );
      expect(await operationStatuses(env)).toEqual(["failed"]);

      // The same request succeeds on retry.
      const retry = await app.request(
        url,
        { method: "PATCH", headers: headers(token), body: body("Renamed") },
        env,
      );
      expect(retry.status).toBe(204);
      expect((await env.data.groups!.get(TENANT, group.id))?.name).toBe(
        "Renamed",
      );
    });

    it("abandons the staged job when the rename fails", async () => {
      const { app, env, connection, token, group, url, body } =
        await setupStaged();
      // Another writer takes the name between the pre-check and the write.
      const groups = env.data.groups!;
      const { list } = groups;
      groups.list = async (tenantId, params) => {
        const result = await list(tenantId, params);
        if (params?.name === "Taken") {
          await groups.create(TENANT, {
            type: "connection",
            name: "Taken",
            connection_id: connection.id,
          });
          groups.list = list;
          return { ...result, groups: [] };
        }
        return result;
      };
      try {
        const res = await app.request(
          url,
          { method: "PATCH", headers: headers(token), body: body("Taken") },
          env,
        );
        expect(res.status).toBe(409);
      } finally {
        groups.list = list;
      }
      expect(await operationStatuses(env)).toEqual(["failed"]);
      await resumeScimGroupMemberships(env.data);
      expect(await memberIds(env, group.id)).toEqual([]);
      expect((await groups.get(TENANT, group.id))?.name).toBe("Original");
    });

    it("completes the job when the rename commits but releasing it fails", async () => {
      const { app, env, token, group, url, body } = await setupStaged();
      const operations = env.data.tenantOperations!;
      const { update } = operations;
      operations.update = async (id, changes) => {
        if (changes.current_step?.startsWith("0/")) {
          throw new Error("release failed");
        }
        return update(id, changes);
      };
      try {
        const res = await app.request(
          url,
          { method: "PATCH", headers: headers(token), body: body("Renamed") },
          env,
        );
        // The rename is committed, so the request succeeds.
        expect(res.status).toBe(204);
        expect(await operationStatuses(env)).not.toContain("failed");
      } finally {
        operations.update = update;
      }
      expect((await env.data.groups!.get(TENANT, group.id))?.name).toBe(
        "Renamed",
      );

      // A later pass finds the attributes on the group and releases the job.
      await resumeScimGroupMemberships(env.data);
      const { operations: done } = await operations.list({
        tenant_id: TENANT,
        kind: SCIM_GROUP_MEMBERS_KIND,
      });
      expect(done.map((op) => op.status)).toEqual(["succeeded"]);
      expect(done[0]?.result).toMatchObject({
        total: INLINE_MEMBER_CHANGES + 1,
      });
    });

    it("completes the job when a later rename overwrites its attributes", async () => {
      const { app, env, token, group, url, body } = await setupStaged();
      const operations = env.data.tenantOperations!;
      const { update } = operations;
      // Every release fails while the first request (and its kick) runs.
      operations.update = async (id, changes) => {
        if (changes.current_step?.startsWith("0/")) {
          throw new Error("release failed");
        }
        return update(id, changes);
      };
      try {
        const first = await app.request(
          url,
          { method: "PATCH", headers: headers(token), body: body("Renamed A") },
          env,
        );
        expect(first.status).toBe(204);
      } finally {
        operations.update = update;
      }
      expect(await operationStatuses(env)).toEqual(["pending"]);

      // An attribute-only rename arrives before any sweep.
      const second = await app.request(
        url,
        {
          method: "PATCH",
          headers: headers(token),
          body: JSON.stringify({
            schemas: [PATCH_URN],
            Operations: [
              { op: "replace", path: "displayName", value: "Renamed B" },
            ],
          }),
        },
        env,
      );
      expect(second.status).toBe(204);
      expect((await env.data.groups!.get(TENANT, group.id))?.name).toBe(
        "Renamed B",
      );

      await resumeScimGroupMemberships(env.data);
      expect(await operationStatuses(env)).toEqual(["succeeded"]);
    });

    it("keeps the job of a rename that lands while another is in flight", async () => {
      const { app, env, token, group, url, body } = await setupStaged();
      const operations = env.data.tenantOperations!;
      const groups = env.data.groups!;
      const { update: updateOperation } = operations;
      const { update: updateGroup } = groups;
      let failRelease = false;
      operations.update = async (id, changes) => {
        if (failRelease && changes.current_step?.startsWith("0/")) {
          throw new Error("release failed");
        }
        return updateOperation(id, changes);
      };
      // B has passed its pre-rename release when A (staged, release failing)
      // runs to completion; B's attribute write comes after.
      let raced = false;
      groups.update = async (...args) => {
        if (!raced) {
          raced = true;
          failRelease = true;
          const a = await app.request(
            url,
            { method: "PATCH", headers: headers(token), body: body("A") },
            env,
          );
          expect(a.status).toBe(204);
          failRelease = false;
          expect(await operationStatuses(env)).toEqual(["pending"]);
        }
        return updateGroup(...args);
      };
      try {
        const b = await app.request(
          url,
          {
            method: "PATCH",
            headers: headers(token),
            body: JSON.stringify({
              schemas: [PATCH_URN],
              Operations: [{ op: "replace", path: "displayName", value: "B" }],
            }),
          },
          env,
        );
        expect(b.status).toBe(204);
      } finally {
        operations.update = updateOperation;
        groups.update = updateGroup;
      }
      expect((await groups.get(TENANT, group.id))?.name).toBe("B");

      await resumeScimGroupMemberships(env.data);
      expect(await operationStatuses(env)).toEqual(["succeeded"]);
    });

    it("does not work off a held job until it is released", async () => {
      const { env, connection, group } = await setupStaged();
      const users = [];
      for (let i = 0; i < 3; i++) {
        users.push(await createUser(env, connection.name, `held${i}`));
      }
      const changes = users.map((u) => ({
        op: "add" as const,
        user_id: u.user_id,
      }));
      const operation = await stageMembershipChanges(env.data, {
        tenantId: TENANT,
        groupId: group.id,
        connectionId: connection.id,
        connectionName: connection.name,
        changes,
        hold: { name: "Held" },
      });
      // Not released, and the group does not have the attributes yet.
      expect(
        await advanceScimGroupMembers(env.data, operation.id),
      ).toMatchObject({ done: false, staging: true });
      expect(await memberIds(env, group.id)).toEqual([]);

      await releaseMembershipChanges(env.data, operation.id, changes.length);
      expect(
        await advanceScimGroupMembers(env.data, operation.id),
      ).toMatchObject({ done: true, remaining: 0 });
      expect(await memberIds(env, group.id)).toHaveLength(3);
    });
  });

  it("answers 404 when the group is deleted during an inline update", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env);
    const alice = await createUser(env, connection.name, "alice");
    const group = await env.data.groups!.create(TENANT, {
      type: "connection",
      name: "Team",
      connection_id: connection.id,
    });
    const groups = env.data.groups!;
    const { updateWithMembers } = groups;
    groups.updateWithMembers = async (...args) => {
      await groups.remove(TENANT, group.id);
      return updateWithMembers(...args);
    };
    try {
      const res = await app.request(
        `/scim/v2/connections/${connection.id}/Groups/${group.id}`,
        {
          method: "PATCH",
          headers: headers(token),
          body: JSON.stringify({
            schemas: [PATCH_URN],
            Operations: [
              { op: "add", path: "members", value: [{ value: alice.user_id }] },
            ],
          }),
        },
        env,
      );
      expect(res.status).toBe(404);
    } finally {
      groups.updateWithMembers = updateWithMembers;
    }
    expect(await memberIds(env, group.id)).toEqual([]);
  });

  it("enforces group scopes on scoped tokens", async () => {
    const { app, env } = await getTestServer();
    const { connection } = await setupScim(env, {
      scopes: ["get:users"],
    });
    const base = `/scim/v2/connections/${connection.id}`;
    const usersOnly = await mintToken(env, connection.id, ["get:users"]);
    const readGroups = await mintToken(env, connection.id, ["get:groups"]);

    const denied = await app.request(
      `${base}/Groups`,
      { headers: headers(usersOnly) },
      env,
    );
    expect(denied.status).toBe(403);

    const allowed = await app.request(
      `${base}/Groups`,
      { headers: headers(readGroups) },
      env,
    );
    expect(allowed.status).toBe(200);

    const search = await app.request(
      `${base}/Groups/.search`,
      { method: "POST", headers: headers(readGroups), body: "{}" },
      env,
    );
    expect(search.status).toBe(200);

    const write = await app.request(
      `${base}/Groups`,
      {
        method: "POST",
        headers: headers(readGroups),
        body: JSON.stringify({ schemas: [GROUP_URN], displayName: "X" }),
      },
      env,
    );
    expect(write.status).toBe(403);
  });

  it("derives the scope from the resource, not from a connection named Groups", async () => {
    const { app, env } = await getTestServer();
    const connection = await env.data.connections.create(TENANT, {
      id: "Groups",
      name: "groups-conn",
      strategy: "oidc",
      options: {},
    });
    await env.data.scimConfigurations!.create(TENANT, {
      connection_id: connection.id,
      user_id_attribute: "externalId",
      mapping: [],
    });
    const base = `/scim/v2/connections/${connection.id}`;
    const usersOnly = await mintToken(env, connection.id, ["get:users"]);
    const groupsOnly = await mintToken(env, connection.id, ["get:groups"]);

    const users = await app.request(
      `${base}/Users`,
      { headers: headers(usersOnly) },
      env,
    );
    expect(users.status).toBe(200);
    const usersWithGroupScope = await app.request(
      `${base}/Users`,
      { headers: headers(groupsOnly) },
      env,
    );
    expect(usersWithGroupScope.status).toBe(403);

    const groups = await app.request(
      `${base}/Groups`,
      { headers: headers(groupsOnly) },
      env,
    );
    expect(groups.status).toBe(200);
    const search = await app.request(
      `${base}/Groups/.search`,
      { method: "POST", headers: headers(usersOnly), body: "{}" },
      env,
    );
    expect(search.status).toBe(403);
  });

  it("rejects a members replace without a value", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env);
    const base = `/scim/v2/connections/${connection.id}`;
    const h = headers(token);
    const alice = await createUser(env, connection.name, "alice");
    const create = await app.request(
      `${base}/Groups`,
      {
        method: "POST",
        headers: h,
        body: JSON.stringify({
          schemas: [GROUP_URN],
          displayName: "Keep",
          members: [{ value: alice.user_id }],
        }),
      },
      env,
    );
    const { id } = await create.json();
    const patch = (Operations: unknown[]) =>
      app.request(
        `${base}/Groups/${id}`,
        {
          method: "PATCH",
          headers: h,
          body: JSON.stringify({ schemas: [PATCH_URN], Operations }),
        },
        env,
      );

    const missing = await patch([{ op: "replace", path: "members" }]);
    expect(missing.status).toBe(400);
    expect(await memberIds(env, id)).toEqual([alice.user_id]);

    const cleared = await patch([
      { op: "replace", path: "members", value: [] },
    ]);
    expect(cleared.status).toBe(204);
    expect(await memberIds(env, id)).toEqual([]);
  });

  it("applies startIndex to targeted filters", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env);
    const base = `/scim/v2/connections/${connection.id}`;
    const h = headers(token);
    const create = await app.request(
      `${base}/Groups`,
      {
        method: "POST",
        headers: h,
        body: JSON.stringify({
          schemas: [GROUP_URN],
          displayName: "Sales",
          externalId: "ext-sales",
        }),
      },
      env,
    );
    const { id } = await create.json();

    for (const filter of [
      'displayName eq "Sales"',
      'externalId eq "ext-sales"',
      `id eq "${id}"`,
    ]) {
      const query = (startIndex: number) =>
        app.request(
          `${base}/Groups?filter=${encodeURIComponent(filter)}&startIndex=${startIndex}`,
          { headers: h },
          env,
        );
      const first = await (await query(1)).json();
      expect(first.totalResults).toBe(1);
      expect(first.Resources.map((r: { id: string }) => r.id)).toEqual([id]);
      const second = await (await query(2)).json();
      expect(second.totalResults).toBe(1);
      expect(second.Resources).toEqual([]);
    }
  });

  it("advertises the Group resource type", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env);
    const res = await app.request(
      `/scim/v2/connections/${connection.id}/ResourceTypes`,
      { headers: headers(token) },
      env,
    );
    const body = await res.json();
    expect(body.Resources.map((r: { id: string }) => r.id)).toEqual([
      "User",
      "Group",
    ]);
  });

  it("stages large membership updates as a durable operation", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env);
    const base = `/scim/v2/connections/${connection.id}`;
    const h = headers(token);
    const users = [];
    for (let i = 0; i < INLINE_MEMBER_CHANGES + 20; i++) {
      users.push(await createUser(env, connection.name, `u${i}`));
    }

    const create = await app.request(
      `${base}/Groups`,
      {
        method: "POST",
        headers: h,
        body: JSON.stringify({ schemas: [GROUP_URN], displayName: "Big" }),
      },
      env,
    );
    const { id } = await create.json();

    const patch = await app.request(
      `${base}/Groups/${id}`,
      {
        method: "PATCH",
        headers: h,
        body: JSON.stringify({
          schemas: [PATCH_URN],
          Operations: [
            {
              op: "add",
              path: "members",
              value: [
                ...users.map((u) => ({ value: u.user_id })),
                // Unknown users are recorded as failed rows, not a 400.
                { value: "oidc|ghost" },
              ],
            },
          ],
        }),
      },
      env,
    );
    expect(patch.status).toBe(204);

    const { operations } = await env.data.tenantOperations!.list({
      tenant_id: TENANT,
      kind: SCIM_GROUP_MEMBERS_KIND,
    });
    expect(operations).toHaveLength(1);
    // Under the test runner the background pass finishes before the response.
    expect(operations[0]).toMatchObject({
      status: "succeeded",
      result: {
        total: users.length + 1,
        added: users.length,
        removed: 0,
        failed: 1,
        pending: 0,
      },
    });
    expect(await memberIds(env, id)).toHaveLength(users.length);
  });

  describe("query budget", () => {
    async function createGroup(
      app: Awaited<ReturnType<typeof getTestServer>>["app"],
      env: Env,
      base: string,
      h: Record<string, string>,
      displayName: string,
      userIds: string[],
    ) {
      return app.request(
        `${base}/Groups`,
        {
          method: "POST",
          headers: h,
          body: JSON.stringify({
            schemas: [GROUP_URN],
            displayName,
            members: userIds.map((value) => ({ value })),
          }),
        },
        env,
      );
    }

    async function createUsers(env: Env, connection: string, count: number) {
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        ids.push((await createUser(env, connection, `q${i}`)).user_id);
      }
      return ids;
    }

    it.each([INLINE_MEMBER_CHANGES, INLINE_MEMBER_CHANGES + 20])(
      "validates a write of %i members without reading them one by one",
      async (count) => {
        const { app, env } = await getTestServer();
        const { connection, token } = await setupScim(env);
        const base = `/scim/v2/connections/${connection.id}`;
        const ids = await createUsers(env, connection.name, count);
        const get = vi.spyOn(env.data.users, "get");
        const lookup = vi.spyOn(env.data.users, "getConnectionsByIds");

        const create = await createGroup(
          app,
          env,
          base,
          headers(token),
          "Big",
          ids,
        );
        expect(create.status).toBe(201);
        const { id } = await create.json();
        expect(await memberIds(env, id)).toHaveLength(count);
        expect(get).not.toHaveBeenCalled();
        // One lookup per request, or per chunk of a staged job.
        expect(lookup).toHaveBeenCalledTimes(
          count > INLINE_MEMBER_CHANGES
            ? Math.ceil(count / DEFAULT_CHUNK_SIZE)
            : 1,
        );
        expect(lookup.mock.calls.flatMap((call) => call[1])).toHaveLength(
          count,
        );
      },
    );

    it("reads a page of groups with one member read, as it did group by group", async () => {
      const { app, env } = await getTestServer();
      const { connection, token } = await setupScim(env);
      const base = `/scim/v2/connections/${connection.id}`;
      const h = headers(token);
      const ids = await createUsers(env, connection.name, 3);
      // A linked (secondary) user of the connection is a member like any other.
      await env.data.users.update(TENANT, ids[2]!, { linked_to: ids[0] });
      const groupIds: string[] = [];
      for (const [name, members] of [
        ["A", [ids[2]!, ids[0]!]],
        ["B", []],
        ["C", [ids[1]!]],
      ] as const) {
        const res = await createGroup(app, env, base, h, name, [...members]);
        expect(res.status).toBe(201);
        groupIds.push((await res.json()).id);
      }
      // A member added by other means may be from outside the connection.
      await env.data.userGroups!.assign(TENANT, groupIds[1]!, ["auth0|other"]);

      const queries = [
        "",
        "?startIndex=2&count=2",
        "?excludedAttributes=members",
        `?filter=${encodeURIComponent('displayName eq "A"')}`,
      ];
      const readAll = async () => {
        const bodies: unknown[] = [];
        for (const query of queries) {
          const res = await app.request(
            `${base}/Groups${query}`,
            { headers: h },
            env,
          );
          expect(res.status).toBe(200);
          bodies.push(await res.json());
        }
        return bodies;
      };

      const single = vi.spyOn(env.data.userGroups!, "listMembers");
      const batched = vi.spyOn(env.data.userGroups!, "listMembersOfGroups");
      const bodies = await readAll();
      expect(single).not.toHaveBeenCalled();
      // Not for the request that excludes members.
      expect(batched).toHaveBeenCalledTimes(3);

      // An adapter without the batched read answers the same.
      env.data.userGroups!.listMembersOfGroups = undefined;
      expect(await readAll()).toEqual(bodies);
      expect(single).toHaveBeenCalled();
    });

    it("rejects the same members with and without the bulk lookup", async () => {
      const { app, env } = await getTestServer();
      const { connection, token } = await setupScim(env);
      const base = `/scim/v2/connections/${connection.id}`;
      const h = headers(token);
      const member = await createUser(env, connection.name, "in");
      const linked = await createUser(env, connection.name, "linked");
      await env.data.users.update(TENANT, linked.user_id, {
        linked_to: member.user_id,
      });
      const outsider = await createUser(env, "another-connection", "out");
      await env.data.tenants.create({ id: "other", friendly_name: "Other" });
      await env.data.users.create("other", {
        user_id: "oidc|foreign",
        email: "foreign@example.com",
        email_verified: true,
        is_social: false,
        provider: "oidc",
        connection: connection.name,
      });

      const statuses = async (suffix: string) => {
        const results: number[] = [];
        for (const id of [
          linked.user_id,
          outsider.user_id,
          "oidc|foreign",
          "oidc|ghost",
        ]) {
          const res = await createGroup(
            app,
            env,
            base,
            h,
            `${results.length}${suffix}`,
            [member.user_id, id],
          );
          results.push(res.status);
        }
        return results;
      };

      expect(await statuses("bulk")).toEqual([201, 400, 400, 400]);
      env.data.users.getConnectionsByIds = undefined;
      expect(await statuses("single")).toEqual([201, 400, 400, 400]);
    });
  });

  it("resumes staged operations in order and lets a replacement supersede them", async () => {
    const { app, env } = await getTestServer();
    const { connection, token } = await setupScim(env);
    const alice = await createUser(env, connection.name, "alice");
    const bob = await createUser(env, connection.name, "bob");
    const group = await env.data.groups!.create(TENANT, {
      type: "connection",
      name: "Queued",
      connection_id: connection.id,
    });
    const stage = (changes: { op: "add" | "remove"; user_id: string }[]) =>
      stageMembershipChanges(env.data, {
        tenantId: TENANT,
        groupId: group.id,
        connectionId: connection.id,
        connectionName: connection.name,
        changes,
      });

    const first = await stage([{ op: "add", user_id: alice.user_id }]);
    const second = await stage([
      { op: "remove", user_id: alice.user_id },
      { op: "add", user_id: bob.user_id },
    ]);

    // The newer operation waits for the older one.
    const blocked = await advanceScimGroupMembers(env.data, second.id);
    expect(blocked).toMatchObject({ done: false, blocked: true });
    expect(await memberIds(env, group.id)).toEqual([]);

    const sweep = await resumeScimGroupMemberships(env.data);
    expect(sweep).toMatchObject({ scanned: 2, completed: 2, errors: 0 });
    expect((await env.data.tenantOperations!.get(first.id))?.status).toBe(
      "succeeded",
    );
    expect(await memberIds(env, group.id)).toEqual([bob.user_id]);

    // While a change is queued, a PATCH is queued behind it.
    const queued = await stage([{ op: "add", user_id: alice.user_id }]);
    const h = headers(token);
    const base = `/scim/v2/connections/${connection.id}`;
    await app.request(
      `${base}/Groups/${group.id}`,
      {
        method: "PATCH",
        headers: h,
        body: JSON.stringify({
          schemas: [PATCH_URN],
          Operations: [
            {
              op: "remove",
              path: `members[value eq "${alice.user_id}"]`,
            },
          ],
        }),
      },
      env,
    );
    // Both ran, in order: alice was added, then removed.
    expect((await env.data.tenantOperations!.get(queued.id))?.status).toBe(
      "succeeded",
    );
    expect(await memberIds(env, group.id)).toEqual([bob.user_id]);

    // A full replacement cancels queued changes.
    const superseded = await stage([{ op: "add", user_id: alice.user_id }]);
    const put = await app.request(
      `${base}/Groups/${group.id}`,
      {
        method: "PUT",
        headers: h,
        body: JSON.stringify({
          schemas: [GROUP_URN],
          displayName: "Queued",
          members: [],
        }),
      },
      env,
    );
    expect(put.status).toBe(200);
    expect((await env.data.tenantOperations!.get(superseded.id))?.status).toBe(
      "cancelled",
    );
    expect(await memberIds(env, group.id)).toEqual([]);

    // Finished operations are removed by the retention sweep.
    expect(
      await cleanupScimGroupMemberOperations(env.data, { retentionHours: -1 }),
    ).toBe(5);
  });

  describe("membership jobs under concurrency", () => {
    async function setupQueued() {
      const server = await getTestServer();
      const { env } = server;
      const { connection, token } = await setupScim(env);
      const users = [];
      for (let i = 0; i < 30; i++) {
        users.push(await createUser(env, connection.name, `u${i}`));
      }
      const group = await env.data.groups!.create(TENANT, {
        type: "connection",
        name: "Concurrent",
        connection_id: connection.id,
      });
      const params = {
        tenantId: TENANT,
        groupId: group.id,
        connectionId: connection.id,
        connectionName: connection.name,
        changes: users.map((u) => ({ op: "add" as const, user_id: u.user_id })),
      };
      return { ...server, connection, token, users, group, params };
    }

    function gate() {
      let open: () => void = () => {};
      const opened = new Promise<void>((resolve) => {
        open = resolve;
      });
      return { opened, open };
    }

    it("makes a replacement wait for a chunk that is mid-write", async () => {
      const { app, env, connection, token, users, group, params } =
        await setupQueued();
      const operation = await stageMembershipChanges(env.data, params);

      // A driver that pauses inside its chunk, before the add commits.
      const userGroups = env.data.userGroups!;
      const assign = userGroups.assign.bind(userGroups);
      const paused = gate();
      const reached = gate();
      const driverData = {
        ...env.data,
        userGroups: {
          ...userGroups,
          assign: async (
            tenantId: string,
            groupId: string,
            userIds: string[],
          ) => {
            reached.open();
            await paused.opened;
            return assign(tenantId, groupId, userIds);
          },
        },
      };
      const driver = advanceScimGroupMembers(driverData, operation.id, {
        chunkSize: 100,
      });
      await reached.opened;

      // The replacement keeps only the first user. Let the driver commit
      // while the PUT is waiting on it.
      setTimeout(() => paused.open(), 100);
      const put = await app.request(
        `/scim/v2/connections/${connection.id}/Groups/${group.id}`,
        {
          method: "PUT",
          headers: headers(token),
          body: JSON.stringify({
            schemas: [GROUP_URN],
            displayName: "Concurrent",
            members: [{ value: users[0]!.user_id }],
          }),
        },
        env,
      );
      expect(put.status).toBe(200);
      await driver;

      expect((await env.data.tenantOperations!.get(operation.id))?.status).toBe(
        "cancelled",
      );
      // The driver's adds landed before the replacement read the members,
      // so the replacement removed them.
      expect(await memberIds(env, group.id)).toEqual([users[0]!.user_id]);
    });

    it("makes a retry wait for a job an earlier replacement gave up on", async () => {
      const { app, env, connection, token, users, group, params } =
        await setupQueued();
      const operation = await stageMembershipChanges(env.data, params);

      const userGroups = env.data.userGroups!;
      const assign = userGroups.assign.bind(userGroups);
      const paused = gate();
      const reached = gate();
      const driverData = {
        ...env.data,
        userGroups: {
          ...userGroups,
          assign: async (
            tenantId: string,
            groupId: string,
            userIds: string[],
          ) => {
            reached.open();
            await paused.opened;
            return assign(tenantId, groupId, userIds);
          },
        },
      };
      const driver = advanceScimGroupMembers(driverData, operation.id, {
        chunkSize: 100,
      });
      await reached.opened;

      // The first replacement times out on the mid-write chunk (the route
      // answers 503 when this resolves false).
      const queued = await unfinishedGroupOperations(
        env.data,
        TENANT,
        group.id,
      );
      expect(
        await cancelGroupOperations(env.data, queued, { waitMs: 50 }),
      ).toBe(false);
      // Still unfinished, so the retry finds it.
      expect(
        (await unfinishedGroupOperations(env.data, TENANT, group.id)).map(
          (op) => op.id,
        ),
      ).toEqual([operation.id]);

      // The retry waits for the same chunk instead of racing it.
      setTimeout(() => paused.open(), 100);
      const put = await app.request(
        `/scim/v2/connections/${connection.id}/Groups/${group.id}`,
        {
          method: "PUT",
          headers: headers(token),
          body: JSON.stringify({
            schemas: [GROUP_URN],
            displayName: "Concurrent",
            members: [{ value: users[0]!.user_id }],
          }),
        },
        env,
      );
      expect(put.status).toBe(200);
      await driver;

      expect((await env.data.tenantOperations!.get(operation.id))?.status).toBe(
        "cancelled",
      );
      expect(await memberIds(env, group.id)).toEqual([users[0]!.user_id]);
    });

    it("keeps a replacement staged when the cancelled job shrinks it", async () => {
      const server = await getTestServer();
      const { app, env } = server;
      const { connection, token } = await setupScim(env);
      const group = await env.data.groups!.create(TENANT, {
        type: "connection",
        name: "Shrinking",
        connection_id: connection.id,
      });
      const users = [];
      for (let i = 0; i < INLINE_MEMBER_CHANGES; i++) {
        users.push(await createUser(env, connection.name, `m${i}`));
      }
      await env.data.userGroups!.assign(
        TENANT,
        group.id,
        users.map((u) => u.user_id),
      );
      // A queued job removing one member, paused mid-write.
      const queuedOp = await stageMembershipChanges(env.data, {
        tenantId: TENANT,
        groupId: group.id,
        connectionId: connection.id,
        connectionName: connection.name,
        changes: [{ op: "remove", user_id: users[0]!.user_id }],
      });
      const userGroups = env.data.userGroups!;
      const remove = userGroups.remove.bind(userGroups);
      const paused = gate();
      const reached = gate();
      const driverData = {
        ...env.data,
        userGroups: {
          ...userGroups,
          remove: async (
            tenantId: string,
            groupId: string,
            userIds: string[],
          ) => {
            reached.open();
            await paused.opened;
            return remove(tenantId, groupId, userIds);
          },
        },
      };
      const driver = advanceScimGroupMembers(driverData, queuedOp.id);
      await reached.opened;

      // 100 removals plus one unknown user: above the inline limit, so the
      // replacement is staged. Once the job removes a member the plan is
      // 100 changes, which must not turn it into a rejected inline write
      // after the job was cancelled.
      setTimeout(() => paused.open(), 100);
      const put = await app.request(
        `/scim/v2/connections/${connection.id}/Groups/${group.id}`,
        {
          method: "PUT",
          headers: headers(token),
          body: JSON.stringify({
            schemas: [GROUP_URN],
            displayName: "Shrinking",
            members: [{ value: "oidc|not-a-user" }],
          }),
        },
        env,
      );
      expect(put.status).toBe(200);
      await driver;
      expect((await env.data.tenantOperations!.get(queuedOp.id))?.status).toBe(
        "cancelled",
      );

      await resumeScimGroupMemberships(env.data);
      expect(await memberIds(env, group.id)).toEqual([]);
      const { operations } = await env.data.tenantOperations!.list({
        tenant_id: TENANT,
        kind: SCIM_GROUP_MEMBERS_KIND,
      });
      const replacement = operations.find((op) => op.id !== queuedOp.id);
      expect(replacement?.status).toBe("succeeded");
      expect(replacement?.result).toMatchObject({ failed: 1 });
    });

    it("does not finish a job whose rows are still being staged", async () => {
      const { env, group, params } = await setupQueued();
      const rows = env.data.tenantOperationRows!;
      const createMany = rows.createMany.bind(rows);
      const paused = gate();
      const created = gate();
      const stagingData = {
        ...env.data,
        tenantOperationRows: {
          ...rows,
          createMany: async (inserts: Parameters<typeof createMany>[0]) => {
            created.open();
            await paused.opened;
            return createMany(inserts);
          },
        },
      };
      const staging = stageMembershipChanges(stagingData, params);
      await created.opened;

      // A sweep finds the operation before any of its rows exist.
      const [visible] = (
        await env.data.tenantOperations!.list({
          tenant_id: TENANT,
          kind: SCIM_GROUP_MEMBERS_KIND,
        })
      ).operations;
      expect(visible).toBeDefined();
      const early = await advanceScimGroupMembers(env.data, visible!.id);
      expect(early).toMatchObject({ done: false, staging: true });
      expect((await env.data.tenantOperations!.get(visible!.id))?.status).toBe(
        "pending",
      );

      paused.open();
      const operation = await staging;
      expect(operation.id).toBe(visible!.id);
      const result = await advanceScimGroupMembers(env.data, operation.id);
      expect(result).toMatchObject({ done: true, remaining: 0 });
      expect(await memberIds(env, group.id)).toHaveLength(30);
    });

    it("leaves queued changes alone when a replacement is rejected", async () => {
      const { app, env, connection, token, users, group, params } =
        await setupQueued();
      const operation = await stageMembershipChanges(env.data, params);

      const put = await app.request(
        `/scim/v2/connections/${connection.id}/Groups/${group.id}`,
        {
          method: "PUT",
          headers: headers(token),
          body: JSON.stringify({
            schemas: [GROUP_URN],
            displayName: "Concurrent",
            members: [
              { value: users[0]!.user_id },
              { value: "oidc|not-a-user" },
            ],
          }),
        },
        env,
      );
      expect(put.status).toBe(400);
      expect((await env.data.tenantOperations!.get(operation.id))?.status).toBe(
        "pending",
      );

      await resumeScimGroupMemberships(env.data);
      expect(await memberIds(env, group.id)).toHaveLength(30);
    });
  });
});
