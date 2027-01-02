import { describe, it, expect, beforeEach } from "vitest";
import { getTestServer } from "../helpers/test-server";

// The contract for linked (secondary) users, which the kysely adapter shares:
// the offset listing returns them as rows of their own and `get` returns
// `linked_to`, so a login can find the linked account and resolve its primary.
describe("linked users", () => {
  const tenantId = "t1";
  const primaryId = "google-oauth2|primary";
  const linkedId = "auth0|linked";
  let users: ReturnType<typeof getTestServer>["data"]["users"];

  beforeEach(async () => {
    const { data } = getTestServer();
    users = data.users;
    for (const id of [tenantId, "t2"]) {
      await data.tenants.create({ id, friendly_name: id });
      await create(id, primaryId, "member@example.com");
      await create(id, linkedId, "member@example.com", primaryId);
      await create(id, "email|single", "single@example.com");
    }
  });

  function create(
    tenant: string,
    user_id: string,
    email: string,
    linked_to?: string,
  ) {
    const provider = user_id.split("|")[0] ?? "";
    return users.create(tenant, {
      user_id,
      email,
      email_verified: true,
      provider,
      connection: provider,
      is_social: false,
      linked_to,
    });
  }

  async function list(q?: string) {
    const result = await users.list(tenantId, { q, include_totals: true });
    expect(result.length).toBe(result.users.length);
    return result.users.map((u) => u.user_id).sort();
  }

  it("returns linked_to from get, create and list", async () => {
    expect((await users.get(tenantId, linkedId))?.linked_to).toBe(primaryId);
    expect(await users.get(tenantId, primaryId)).not.toHaveProperty(
      "linked_to",
    );
    const created = await create(
      tenantId,
      "sms|second",
      "second@example.com",
      primaryId,
    );
    expect(created.linked_to).toBe(primaryId);
    const { users: found } = await users.list(tenantId, {
      q: `user_id:"${linkedId}"`,
    });
    expect(found).toMatchObject([{ linked_to: primaryId }]);
  });

  it("finds them by email and provider", async () => {
    expect(await list('email:"member@example.com" provider:"auth0"')).toEqual([
      linkedId,
    ]);
  });

  it("finds them by linked_to, within the tenant", async () => {
    expect(await list(`linked_to:"${primaryId}"`)).toEqual([linkedId]);
    expect(await list("_exists_:linked_to")).toEqual([linkedId]);
  });

  it("no longer reports linked_to after an unlink", async () => {
    await users.unlink(tenantId, primaryId, "auth0", "linked");
    expect(await users.get(tenantId, linkedId)).not.toHaveProperty("linked_to");
    expect(await list(`linked_to:"${primaryId}"`)).toEqual([]);
  });

  it.each([
    ["-_exists_:linked_to", ["email|single", primaryId]],
    ["-_exists_:linked_to email:member@example.com", [primaryId]],
    ["email:member@example.com -_exists_:linked_to", [primaryId]],
    [
      "-_exists_:linked_to email:member@example.com OR email:single@example.com",
      ["email|single", primaryId],
    ],
    [
      "-_exists_:linked_to email:single@example.com OR email:member@example.com",
      ["email|single", primaryId],
    ],
    ["-_exists_:linked_to user_id:x OR user_id:auth0|linked", []],
  ])(
    "leaves them out of the page and the total with %j",
    async (q, expected) => {
      expect(await list(q)).toEqual(expected);
    },
  );
});
