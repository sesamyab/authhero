import { expect, it } from "vitest";
import { limitBoundParameters } from "../../../adapter-interfaces/test-utils/bound-parameters";
import { getTestServer } from "../helpers/test-server";

it.each([99, 100, 250])(
  "lists and deletes %i linked accounts within D1's parameter limit",
  async (count) => {
    const { data, sqlite } = await getTestServer();
    limitBoundParameters(sqlite);
    await data.tenants.create({ id: "t1", friendly_name: "Tenant 1" });
    const create = (id: string, linked_to?: string) =>
      data.users.create("t1", {
        user_id: `auth0|${id}`,
        email: `${id}@example.com`,
        email_verified: true,
        provider: "auth0",
        connection: "connection",
        is_social: false,
        linked_to,
      });
    await create("primary");
    for (let i = 0; i < count; i++) await create(`l${i}`, "auth0|primary");

    const found = new Set<string>();
    for (let page = 0; page * 100 <= count; page++) {
      const { users } = await data.users.list("t1", {
        page,
        per_page: 100,
        q: 'linked_to:"auth0|primary"',
      });
      for (const user of users) found.add(user.user_id);
    }
    expect(found.size).toBe(count);

    expect(await data.users.remove("t1", "auth0|primary")).toBe(true);
    expect((await data.users.list("t1")).users).toEqual([]);
  },
);
