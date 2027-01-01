import { describe, expect, it, beforeEach } from "vitest";
import type { ListParams } from "@authhero/adapter-interfaces";
import { getTestServer } from "../helpers/test-server";

const ALICE = "auth0|alice";
const BOB = "auth0|bob";
const CAROL = "auth0|carol";
const LINKED = "email|linked";

describe("users.list q syntax", () => {
  let data: Awaited<ReturnType<typeof getTestServer>>["data"];

  beforeEach(async () => {
    data = (await getTestServer()).data;
    for (const id of ["t1", "t2"]) {
      await data.tenants.create({
        id,
        friendly_name: id,
        audience: "https://example.com",
        sender_email: "login@example.com",
        sender_name: "SenderName",
      });
    }

    const mk = (
      tenant: string,
      user_id: string,
      email: string,
      name: string,
      linked_to?: string,
    ) => {
      const provider = user_id.split("|")[0] ?? "auth0";
      return data.users.create(tenant, {
        user_id,
        email,
        name,
        email_verified: true,
        is_social: false,
        provider,
        connection: provider,
        linked_to,
      });
    };

    await mk("t1", ALICE, "alice@example.com", "Alice");
    await mk("t1", BOB, "bob@example.com", "Bob");
    await mk("t1", CAROL, "carol@example.com", "Salt OR Pepper");
    await mk("t1", LINKED, "alice@example.com", "Alice Linked", ALICE);
    await mk("t2", "auth0|other", "alice@example.com", "Alice");
  });

  const list = async (q: string, params = {}) => {
    const res = await data.users.list("t1", {
      q,
      include_totals: true,
      ...params,
    });
    return { ids: res.users.map((u) => u.user_id).sort(), total: res.length };
  };

  const expectIds = async (q: string, ids: string[]) => {
    expect(await list(q)).toEqual({ ids: [...ids].sort(), total: ids.length });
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
    ["tenant_id:t2 OR name:Bob", [BOB]],
  ])("applies %j, leaving out linked users", async (q, ids) => {
    await expectIds(`-_exists_:linked_to ${q}`, ids);
  });

  it("keeps the leading linked-user clause over every OR branch", async () => {
    await expectIds(
      `-_exists_:linked_to name:Nobody OR user_id:${LINKED} OR _exists_:linked_to`,
      [],
    );
  });

  it("returns linked users without that clause, within the tenant", async () => {
    await expectIds("email:alice@example.com OR name:Nobody", [ALICE, LINKED]);
    await expectIds("name:Nobody OR -name:Bob", [ALICE, CAROL, LINKED]);
  });

  it("applies the clause to the group it is written in otherwise", async () => {
    await expectIds("name:Bob OR email:alice@example.com -_exists_:linked_to", [
      ALICE,
      BOB,
    ]);
  });

  it("pages and counts the filtered result", async () => {
    const q = "-_exists_:linked_to name:Alice OR name:Bob";
    const sort: ListParams["sort"] = { sort_by: "name", sort_order: "asc" };
    const first = await list(q, { page: 0, per_page: 1, sort });
    const second = await list(q, { page: 1, per_page: 1, sort });
    expect(first).toEqual({ ids: [ALICE], total: 2 });
    expect(second).toEqual({ ids: [BOB], total: 2 });

    const walk = await data.users.list("t1", { q, take: 1 });
    const rest = await data.users.list("t1", { q, take: 5, from: walk.next });
    expect([...walk.users, ...rest.users].map((u) => u.user_id).sort()).toEqual(
      [ALICE, BOB],
    );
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

  it.each(["\\  name:Alice", "\\\t name:Alice", "name:Bob OR \\  name:Alice"])(
    "keeps an escaped space apart from the next clause: %j",
    async (q) => {
      await expect(list(q)).resolves.toBeDefined();
    },
  );

  // What the admin search box sends for text such as `Tom Smith (Sales)`.
  it.each([
    'Tom Smith "(Sales)"',
    '"(Sales)" Tom',
    'dana@example.com "(Sales)"',
  ])("matches quoted words in any order: %j", async (q) => {
    await data.users.create("t1", {
      user_id: "auth0|dana",
      email: "dana@example.com",
      name: "Tom Smith (Sales)",
      provider: "auth0",
      connection: "auth0",
      email_verified: true,
      is_social: false,
    });
    await expectIds(q, ["auth0|dana"]);
  });
});
