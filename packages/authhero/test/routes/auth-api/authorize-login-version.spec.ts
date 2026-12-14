import { describe, expect, it } from "vitest";
import { testClient } from "hono/testing";
import { AuthorizationResponseType } from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";

describe("removed universal_login_version setting", () => {
  it("ignores a stored classic (/u) pin and redirects to /u2", async () => {
    const { oauthApp, env } = await getTestServer();
    // Rows written before /u was removed can still carry the old setting.
    await env.data.tenants.update("tenantId", {
      flags: { universal_login_version: "1" },
    } as any);
    await env.data.clients.update("tenantId", "clientId", {
      client_metadata: { universal_login_version: "1" },
    });

    const response = await testClient(oauthApp, env).authorize.$get({
      query: {
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        response_type: AuthorizationResponseType.CODE,
        state: "state",
        scope: "openid",
      },
    });

    expect(response.status).toBe(302);
    const location = new URL(
      response.headers.get("location")!,
      "https://example.com",
    );
    expect(location.pathname.startsWith("/u2/")).toBe(true);
  });
});
