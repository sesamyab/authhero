import { describe, expect, it, beforeEach } from "vitest";
import { getTestServer } from "../helpers/test-server";

// The boolean syntax of `q`, mirrored by
// packages/kysely/test/users/list-q-syntax.spec.ts.
const ALICE = "auth0|alice";
const BOB = "auth0|bob";
const CAROL = "auth0|carol";

describe("users.list q syntax", () => {
  let data: ReturnType<typeof getTestServer>["data"];

  beforeEach(async () => {
    data = getTestServer().data;
    for (const id of ["t1", "t2"]) {
      await data.tenants.create({ id, friendly_name: id });
    }

    const mk = (tenant: string, user_id: string, name: string) =>
      data.users.create(tenant, {
        user_id,
        email: `${user_id.split("|")[1]}@example.com`,
        name,
        email_verified: true,
        is_social: false,
        provider: "auth0",
        connection: "auth0",
      });

    await mk("t1", ALICE, "Alice");
    await mk("t1", BOB, "Bob");
    await mk("t1", CAROL, "Salt OR Pepper");
    await mk("t2", "auth0|other", "Alice");
  });

  const list = async (q: string) => {
    const res = await data.users.list("t1", { q, include_totals: true });
    return { ids: res.users.map((u) => u.user_id).sort(), total: res.length };
  };

  it.each([
    ["email:alice@example.com OR email:bob@example.com", [ALICE, BOB]],
    ["email:bob@example.com or email:carol@example.com", [BOB, CAROL]],
    ["name:Bob OR name:Alice AND email:bob@example.com", [BOB]],
    ["email:bob@example.com AND name:Bob OR name:Alice", [ALICE, BOB]],
    ["alice@example.com OR bob", [ALICE, BOB]],
    ['name:"Salt OR Pepper"', [CAROL]],
    ['"Salt OR Pepper"', [CAROL]],
    ['name:"Salt OR Pepper" OR name:Bob', [BOB, CAROL]],
    ["NOT name:Bob", [ALICE, CAROL]],
    ["NOT -name:Bob", [BOB]],
    ["name:Bob OR NOT _exists_:email", [BOB]],
    ["-name:Bob OR name:Nobody", [ALICE, CAROL]],
    ["_exists_:name OR name:Nobody", [ALICE, BOB, CAROL]],
    ["login_count:>0 OR name:Bob", [BOB]],
    ["login_count=0 OR name:Nobody", [ALICE, BOB, CAROL]],
    ["user_id:auth0\\|bob OR name:Nobody", [BOB]],
  ])("applies %j, within the tenant", async (q, ids) => {
    expect(await list(`-_exists_:linked_to ${q}`)).toEqual({
      ids,
      total: ids.length,
    });
  });

  it("drops a clause on another column, staying within the tenant", async () => {
    expect(await list("tenant_id:t2 OR name:Bob")).toEqual({
      ids: [BOB],
      total: 1,
    });
  });

  it.each([
    "(name:Bob OR name:Alice)",
    "name:Bob OR (name:Alice)",
    'name:("Bob" OR "Alice")',
    "-(name:Bob)",
    "NOT (name:Bob)",
    "NOT Bob",
    "-Bob",
    "NOT -Bob",
    '-"Salt OR Pepper"',
    '-"name:Bob" OR name:Bob',
    "name:Bob NOT",
    "name:Bob NOT OR name:Alice",
  ])("rejects %j", async (q) => {
    await expect(list(`-_exists_:linked_to ${q}`)).rejects.toMatchObject({
      status: 400,
    });
  });
});
