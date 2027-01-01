import { describe, it, expect } from "vitest";
import type { LogInsert } from "@authhero/adapter-interfaces";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";

async function setup() {
  const { managementApp, env } = await getTestServer();
  const token = await getAdminToken();

  const mk = (user_id: string, name: string, linked_to?: string) =>
    env.data.users.create("tenantId", {
      user_id: `auth0|${user_id}`,
      email: `${user_id}@example.com`,
      name,
      email_verified: true,
      is_social: false,
      provider: "auth0",
      connection: "Username-Password-Authentication",
      linked_to: linked_to && `auth0|${linked_to}`,
    });
  await mk("one", "Searchable");
  await mk("two", "Searchable");
  await mk("linked", "Searchable", "one");

  const get = (path: string) =>
    managementApp.request(
      path,
      {
        headers: {
          authorization: `Bearer ${token}`,
          "tenant-id": "tenantId",
        },
      },
      env,
    );
  return { env, get };
}

describe("GET /users with a boolean q", () => {
  it("answers an OR query with primary users and matching totals", async () => {
    const { get } = await setup();
    const q = encodeURIComponent(
      "email:one@example.com OR email:two@example.com OR email:linked@example.com",
    );
    const response = await get(`/users?q=${q}&include_totals=true&per_page=1`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      total: 2,
      length: 1,
      users: [{ email: expect.stringMatching(/^(one|two)@/) }],
    });
  });

  it("answers 400 for grouping, which is not supported", async () => {
    const { get } = await setup();
    const q = encodeURIComponent('name:("Searchable" OR "Other")');
    const response = await get(`/users?q=${q}`);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      statusCode: 400,
      message: expect.stringContaining("q"),
    });
  });

  it("applies the log filter to every linked identity", async () => {
    const { env, get } = await setup();
    const entries: [string, LogInsert["type"]][] = [
      ["one", "s"],
      ["one", "f"],
      ["linked", "s"],
      ["two", "s"],
    ];
    for (const [user, type] of entries) {
      await env.data.logs.create("tenantId", {
        type,
        date: new Date().toISOString(),
        user_id: `auth0|${user}`,
        ip: "127.0.0.1",
        user_agent: "test",
        isMobile: false,
      });
    }

    const response = await get("/users/auth0%7Cone/logs?q=type:f");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject([
      { type: "f", user_id: "auth0|one" },
    ]);
  });
});
