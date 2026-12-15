import { describe, it, expect } from "vitest";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";

/**
 * A user's id cannot be changed through PATCH. The test server runs on the
 * kysely adapter, so these tests read the stored rows back from SQL.
 */

const TENANT_ID = "tenantId";
const PRIMARY_ID = "acme|member-42";
const LINKED_ID = "other|member-42";

async function setup() {
  const server = await getTestServer();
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

describe("PATCH /users/{user_id} with a user_id in the body", () => {
  it.each(["acme|someone-else", "member-42", LINKED_ID, ""])(
    "refuses %j and changes nothing",
    async (user_id) => {
      const { patch, getUser } = await setup();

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
    const { managementApp, env, patch, getUser } = await setup();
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
    expect(record.user_id).toBe(PRIMARY_ID);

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
  it.each([
    [{ name: "Renamed" }, { name: "Renamed" }, { name: "Member" }],
    [{ blocked: true }, { name: "Linked" }, { blocked: true }],
  ])(
    "keeps the ids when connection picks a linked identity, with %j",
    async (fields, linked, primary) => {
      const { patch, getUser } = await setup();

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
});
