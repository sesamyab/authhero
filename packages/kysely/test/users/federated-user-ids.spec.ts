import { beforeEach, describe, expect, it } from "vitest";
import { getTestServer } from "../helpers/test-server";

// oidc, okta, oauth2 and samlp user ids include the connection
// (`oidc|{connection}|{sub}`), as in Auth0.
const TENANT = "tenantId";

describe("users with {strategy}|{connection}|{sub} ids", () => {
  let data: Awaited<ReturnType<typeof getTestServer>>["data"];

  beforeEach(async () => {
    data = (await getTestServer()).data;
    await data.tenants.create({
      id: TENANT,
      friendly_name: "Test Tenant",
      audience: "https://example.com",
      sender_email: "login@example.com",
      sender_name: "SenderName",
    });
  });

  it("stores {strategy}|{connection}|{sub} ids and reports them per connection", async () => {
    await data.users.create(TENANT, {
      user_id: "oidc|partner-a|sub-1",
      email: "same@example.com",
      provider: "oidc",
      connection: "partner-a",
      is_social: false,
    });
    await data.users.create(TENANT, {
      user_id: "oidc|partner-b|sub-1",
      provider: "oidc",
      connection: "partner-b",
      is_social: false,
    });

    const user = await data.users.get(TENANT, "oidc|partner-a|sub-1");
    expect(user?.identities?.[0]).toMatchObject({
      provider: "oidc",
      connection: "partner-a",
      user_id: "partner-a|sub-1",
    });

    const { users } = await data.users.list(TENANT, {
      q: "email:same@example.com provider:oidc",
    });
    expect(users.map((u) => [u.user_id, u.connection])).toEqual([
      ["oidc|partner-a|sub-1", "partner-a"],
    ]);
  });

  it("rejects a second user with the same email and provider", async () => {
    await data.users.create(TENANT, {
      user_id: "oidc|partner-a|sub-1",
      email: "same@example.com",
      provider: "oidc",
      connection: "partner-a",
      is_social: false,
    });

    await expect(
      data.users.create(TENANT, {
        user_id: "oidc|partner-b|sub-2",
        email: "same@example.com",
        provider: "oidc",
        connection: "partner-b",
        is_social: false,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("links and unlinks an identity whose id includes the connection", async () => {
    await data.users.create(TENANT, {
      user_id: "oidc|partner-a|primary",
      provider: "oidc",
      connection: "partner-a",
      is_social: false,
    });
    await data.users.create(TENANT, {
      user_id: "oidc|partner-b|secondary",
      provider: "oidc",
      connection: "partner-b",
      is_social: false,
      linked_to: "oidc|partner-a|primary",
    });

    const primary = await data.users.get(TENANT, "oidc|partner-a|primary");
    expect(primary?.identities).toContainEqual(
      expect.objectContaining({
        provider: "oidc",
        connection: "partner-b",
        user_id: "partner-b|secondary",
      }),
    );

    await data.users.unlink(
      TENANT,
      "oidc|partner-a|primary",
      "oidc",
      "partner-b|secondary",
    );
    const secondary = await data.users.get(TENANT, "oidc|partner-b|secondary");
    expect(secondary?.linked_to).toBeFalsy();
  });
});
