import { describe, it, expect } from "vitest";
import { getAdminToken } from "../helpers/token";
import { getTestServer } from "../helpers/test-server";

// waad logins only match users of their own connection, so a waad user
// created through the management API stores the connection's name, also when
// the caller passes the connection's id. The id stays `waad|{id}`.

describe("POST /api/v2/users on a waad connection", () => {
  it.each([
    ["name", "contoso-entra"],
    ["id", "con_contoso_entra"],
  ])(
    "stores the connection's name when given its %s",
    async (_label, connection) => {
      const { managementApp, env } = await getTestServer();
      const token = await getAdminToken();
      await env.data.connections.create("tenantId", {
        id: "con_contoso_entra",
        name: "contoso-entra",
        strategy: "waad",
        options: { realms: "contoso.com" },
      });

      const response = await managementApp.request(
        "/users",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "tenant-id": "tenantId",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            connection,
            user_id: "sub-1",
            email: "one@contoso.com",
          }),
        },
        env,
      );

      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        user_id: "waad|sub-1",
        connection: "contoso-entra",
        identities: [
          {
            provider: "waad",
            connection: "contoso-entra",
            user_id: "sub-1",
          },
        ],
      });
    },
  );
});
