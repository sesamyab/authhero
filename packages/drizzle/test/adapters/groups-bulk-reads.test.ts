import { describe, expect, it, vi } from "vitest";
import { getTestServer } from "../helpers/test-server";

// D1 limits the queries of one invocation, so these reads have to stay at one
// statement per chunk of ids.
async function setup() {
  const { data, db } = getTestServer();
  await data.tenants.create({ id: "t1", name: "Tenant 1" });
  // better-sqlite3 prepares each statement drizzle runs.
  const statements = () => vi.spyOn(db.$client, "prepare");
  return { data, statements };
}

const ids = (count: number) =>
  Array.from({ length: count }, (_, i) => `auth0|u${i}`);

describe("bulk reads for SCIM groups", () => {
  it("looks up 150 users in two statements", async () => {
    const { data, statements } = await setup();
    const prepare = statements();
    await data.users.getConnectionsByIds!("t1", ids(150));
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("reads the members of a page of 200 groups in three statements", async () => {
    const { data, statements } = await setup();
    const groupIds: string[] = [];
    for (let i = 0; i < 200; i++) {
      const group = await data.groups!.create("t1", { name: `Group ${i}` });
      await data.userGroups!.assign("t1", group.id, ids(2));
      groupIds.push(group.id);
    }
    const prepare = statements();
    const memberships = await data.userGroups!.listMembersOfGroups!(
      "t1",
      groupIds,
    );
    expect(memberships).toHaveLength(400);
    expect(prepare).toHaveBeenCalledTimes(3);
  });
});
