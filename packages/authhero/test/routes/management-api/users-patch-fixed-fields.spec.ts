import { describe, it, expect } from "vitest";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";

/**
 * A user's id and provider cannot be changed through PATCH, whichever adapter
 * stores the user. The tests read the stored rows back.
 */

type Adapter = NonNullable<
  NonNullable<Parameters<typeof getTestServer>[0]>["adapter"]
>;
const ADAPTERS: Adapter[] = ["kysely", "drizzle"];

// The route finds a linked identity through `users.list`, and drizzle leaves
// linked users out of it, so `connection` cannot pick one there.
const LISTS_LINKED_USERS: Record<Adapter, boolean> = {
  kysely: true,
  drizzle: false,
};

const TENANT_ID = "tenantId";
const PRIMARY_ID = "acme|member-42";
const LINKED_ID = "other|member-42";

async function setup(adapter: Adapter) {
  const server = await getTestServer({ adapter });
  const { users } = server.env.data;
  await users.create(TENANT_ID, {
    user_id: PRIMARY_ID,
    email: "member@acme.test",
    name: "Member",
    provider: "acme",
    connection: "acme-login",
    is_social: false,
  });
  await users.create(TENANT_ID, {
    user_id: LINKED_ID,
    email: "member@other.test",
    name: "Linked",
    provider: "other",
    connection: "other-login",
    is_social: false,
    linked_to: PRIMARY_ID,
  });

  const patch = async (body: Record<string, unknown>) =>
    server.managementApp.request(
      `/users/${encodeURIComponent(PRIMARY_ID)}`,
      {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${await getAdminToken()}`,
          "tenant-id": TENANT_ID,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
      server.env,
    );
  const getUser = (user_id: string) => users.get(TENANT_ID, user_id);

  return { ...server, patch, getUser };
}

describe.each(ADAPTERS)("PATCH /users/{user_id} on %s", (adapter) => {
  const itWithLinked = it.runIf(LISTS_LINKED_USERS[adapter]);

  it.each(["acme|someone-else", "member-42", LINKED_ID, ""])(
    "refuses user_id %j and changes nothing",
    async (user_id) => {
      const { patch, getUser } = await setup(adapter);

      const response = await patch({ user_id, name: "Renamed" });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        statusCode: 400,
        error: "Bad Request",
        message:
          "The user_id in the body must be the id of the user being updated.",
        errorCode: "invalid_body",
      });
      expect(await getUser(PRIMARY_ID)).toMatchObject({ name: "Member" });
      expect(await getUser("acme|someone-else")).toBeNull();
    },
  );

  it("accepts the whole record sent back", async () => {
    const { managementApp, env, patch, getUser } = await setup(adapter);
    const current = await managementApp.request(
      `/users/${encodeURIComponent(PRIMARY_ID)}`,
      {
        headers: {
          authorization: `Bearer ${await getAdminToken()}`,
          "tenant-id": TENANT_ID,
        },
      },
      env,
    );
    const record = await current.json();
    expect(record).toMatchObject({ user_id: PRIMARY_ID, provider: "acme" });

    const response = await patch({ ...record, name: "Renamed" });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      user_id: PRIMARY_ID,
      name: "Renamed",
    });
    expect(await getUser(PRIMARY_ID)).toMatchObject({ name: "Renamed" });
  });

  // The identity written is not the one the path names; both keep their own id.
  // `blocked` always applies to the primary.
  itWithLinked.each([
    [{ name: "Renamed" }, { name: "Renamed" }, { name: "Member" }],
    [{ blocked: true }, { name: "Linked" }, { blocked: true }],
  ])(
    "keeps the ids when connection picks a linked identity, with %j",
    async (fields, linked, primary) => {
      const { patch, getUser } = await setup(adapter);

      const response = await patch({
        ...fields,
        user_id: PRIMARY_ID,
        connection: "other-login",
      });

      expect(response.status).toBe(200);
      expect(await getUser(LINKED_ID)).toMatchObject({
        ...linked,
        linked_to: PRIMARY_ID,
      });
      expect(await getUser(PRIMARY_ID)).toMatchObject(primary);
    },
  );

  async function expectProviderRefused(body: Record<string, unknown>) {
    const { patch, getUser } = await setup(adapter);

    const response = await patch({ ...body, name: "Renamed" });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      statusCode: 400,
      error: "Bad Request",
      message:
        "The provider in the body must be the provider of the user being updated.",
      errorCode: "invalid_body",
    });
    expect(await getUser(PRIMARY_ID)).toMatchObject({
      name: "Member",
      provider: "acme",
    });
    expect(await getUser(LINKED_ID)).toMatchObject({
      name: "Linked",
      provider: "other",
    });
  }

  // "other" is the provider of a linked identity that is not being updated.
  it.each(["third", "other", ""])(
    "refuses provider %j and changes nothing",
    (provider) => expectProviderRefused({ provider }),
  );

  itWithLinked("refuses a third provider for a linked identity", () =>
    expectProviderRefused({ provider: "third", connection: "other-login" }),
  );

  it("ignores the stored provider", async () => {
    const { patch, getUser } = await setup(adapter);

    const response = await patch({ provider: "acme", name: "Renamed" });

    expect(response.status).toBe(200);
    expect(await getUser(PRIMARY_ID)).toMatchObject({
      name: "Renamed",
      provider: "acme",
    });
  });

  // "acme" is what a whole record sent back carries, "other" the provider of
  // the identity that is updated.
  itWithLinked.each(["acme", "other"])(
    "keeps the providers when connection picks a linked identity, with %s",
    async (provider) => {
      const { patch, getUser } = await setup(adapter);

      const response = await patch({
        provider,
        connection: "other-login",
        name: "Renamed",
      });

      expect(response.status).toBe(200);
      expect(await getUser(LINKED_ID)).toMatchObject({
        name: "Renamed",
        provider: "other",
      });
      expect(await getUser(PRIMARY_ID)).toMatchObject({
        name: "Member",
        provider: "acme",
      });
    },
  );
});
