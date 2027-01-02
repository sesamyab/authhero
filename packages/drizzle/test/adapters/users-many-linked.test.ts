import { beforeEach, describe, expect, it } from "vitest";
import { limitBoundParameters } from "../../../adapter-interfaces/test-utils/bound-parameters";
import { getTestServer } from "../helpers/test-server";

const TENANT = "t1";
const PRIMARY = "auth0|primary";

let data: ReturnType<typeof getTestServer>["data"];

async function createUser(user_id: string, linked_to?: string) {
  await data.users.create(TENANT, {
    user_id,
    email: `${user_id.split("|")[1]}@example.com`,
    email_verified: true,
    is_social: false,
    provider: "auth0",
    connection: "Username-Password-Authentication",
    linked_to,
  });
}

beforeEach(async () => {
  const server = getTestServer();
  data = server.data;
  // Refuses a statement with more than 100 bound parameters, as D1 does.
  limitBoundParameters(server.db.$client);
  await data.tenants.create({ id: TENANT, friendly_name: "Tenant 1" });
  await createUser(PRIMARY);
});

describe("users.list with full pages", () => {
  it("lists 100 users per page, each with its own linked accounts", async () => {
    // The primaries on both sides of a chunk border have a linked account.
    for (let i = 1; i < 120; i++) await createUser(`auth0|u${i}`);
    for (const i of [1, 89, 90, 91, 99, 119]) {
      await createUser(`auth0|linked${i}`, `auth0|u${i}`);
    }
    const q = "-_exists_:linked_to";
    const pages = await Promise.all(
      [0, 1].map((page) => data.users.list(TENANT, { page, per_page: 100, q })),
    );
    expect(pages.map(({ users }) => users.length)).toEqual([100, 20]);
    const identities = pages
      .flatMap(({ users }) => users)
      .filter((user) => user.identities?.length === 2)
      .map((user) => [user.user_id, user.identities?.[1]?.user_id]);
    expect(identities.sort()).toEqual(
      [1, 119, 89, 90, 91, 99].map((i) => [`auth0|u${i}`, `linked${i}`]).sort(),
    );
    const { users } = await data.users.list(TENANT, { take: 100, q });
    expect(users).toHaveLength(100);
  });

  it.each([99, 100, 250])(
    "lists and deletes %i linked accounts",
    async (count) => {
      for (let i = 0; i < count; i++) {
        await createUser(`auth0|linked${i}`, PRIMARY);
      }
      const found: string[] = [];
      for (let page = 0; page * 100 <= count; page++) {
        const { users } = await data.users.list(TENANT, {
          page,
          per_page: 100,
          q: `linked_to:"${PRIMARY}"`,
        });
        found.push(...users.map((user) => user.user_id));
      }
      expect(new Set(found).size).toBe(count);

      expect(await data.users.remove(TENANT, PRIMARY)).toBe(true);
      expect((await data.users.list(TENANT)).users).toEqual([]);
    },
  );
});
