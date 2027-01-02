import { describe, expect, it } from "vitest";
import { getTestServer } from "../../helpers/test-server";
import { createTestRefreshToken } from "../../helpers/refresh-token";
import { mintScimToken } from "../../../src/helpers/scim/mint-token";
import { ulid } from "../../../src/utils/ulid";

const TENANT = "tenantId";
const PRIMARY = "email|userId";
const USER = { userName: "alice@corp.example", externalId: "ext-alice" };
const DEVICE = {
  last_ip: "",
  initial_ip: "",
  last_user_agent: "",
  initial_user_agent: "",
  initial_asn: "",
  last_asn: "",
};

type Server = Awaited<ReturnType<typeof getTestServer>>;

type Adapter = "kysely" | "drizzle";

async function setup(adapter: Adapter = "kysely") {
  const server = await getTestServer({ adapter });
  const { app, env } = server;
  const connection = await env.data.connections.create(TENANT, {
    name: "corp-saml",
    strategy: "samlp",
    options: {},
  });
  await env.data.scimConfigurations!.create(TENANT, {
    connection_id: connection.id,
    user_id_attribute: "userName",
    mapping: [],
  });
  const minted = await mintScimToken();
  await env.data.scimTokens!.create(TENANT, {
    token_id: minted.token_id,
    connection_id: connection.id,
    token_hash: minted.token_hash,
    scopes: [],
  });
  const scim = (method: string, path: string, body?: unknown) =>
    app.request(
      `/scim/v2/connections/${connection.id}${path}`,
      {
        method,
        headers: {
          authorization: `Bearer ${minted.token}`,
          "tenant-id": TENANT,
          "content-type": "application/scim+json",
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      },
      env,
    );

  // A SCIM-provisioned identity, linked to an existing user.
  const created = await scim("POST", "/Users", USER);
  expect(created.status).toBe(201);
  const { id } = await created.json();
  await env.data.users.update(TENANT, id, { linked_to: PRIMARY });

  return { ...server, scim, connectionId: connection.id, identityId: id };
}

/** A sign-in of the primary user through `connection`. */
async function signIn(server: Server, connection: string) {
  const { env } = server;
  const loginSession = await env.data.loginSessions.create(TENANT, {
    expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
    csrf_token: "csrfToken",
    authParams: { client_id: "clientId" },
    auth_connection: connection,
  });
  const session = await env.data.sessions.create(TENANT, {
    id: ulid(),
    login_session_id: loginSession.id,
    user_id: PRIMARY,
    clients: ["clientId"],
    expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
    device: DEVICE,
  });
  const id = ulid();
  const { wireToken } = await createTestRefreshToken(env, TENANT, {
    id,
    login_id: loginSession.id,
    session_id: session.id,
    auth_connection: connection,
    user_id: PRIMARY,
    client_id: "clientId",
    device: DEVICE,
    resource_servers: [{ audience: "http://example.com", scopes: "openid" }],
    rotating: false,
    family_id: id,
    expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
    idle_expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
  });
  return { sessionId: session.id, wireToken };
}

function refresh(server: Server, refreshToken: string) {
  return server.oauthApp.request(
    "/oauth/token",
    {
      method: "POST",
      headers: {
        "tenant-id": TENANT,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: "clientId",
      }).toString(),
    },
    server.env,
  );
}

async function expectSignInsEnded(
  server: Server,
  ended: { sessionId: string; wireToken: string },
  kept: { sessionId: string; wireToken: string },
) {
  // invalid_grant is a 403, as on Auth0.
  const endedRefresh = await refresh(server, ended.wireToken);
  expect(endedRefresh.status).toBe(403);
  expect(await endedRefresh.json()).toMatchObject({ error: "invalid_grant" });
  const endedSession = await server.env.data.sessions.get(
    TENANT,
    ended.sessionId,
  );
  expect(endedSession?.revoked_at).toBeTruthy();

  const keptRefresh = await refresh(server, kept.wireToken);
  expect(keptRefresh.status).toBe(200);
  const keptSession = await server.env.data.sessions.get(
    TENANT,
    kept.sessionId,
  );
  expect(keptSession?.revoked_at).toBeFalsy();
}

describe(
  "SCIM and the sign-ins of a linked identity",
  { timeout: 20_000 },
  () => {
    it("deactivating a linked identity also ends the sign-ins made with it", async () => {
      const server = await setup();
      const throughIdentity = await signIn(server, "corp-saml");
      const throughOther = await signIn(server, "email");

      const response = await server.scim(
        "PATCH",
        `/Users/${encodeURIComponent(server.identityId)}`,
        {
          Operations: [{ op: "replace", path: "active", value: false }],
        },
      );
      expect(response.status).toBe(200);

      await expectSignInsEnded(server, throughIdentity, throughOther);
    });

    it.each<Adapter>(["kysely", "drizzle"])(
      "deleting a linked identity deletes only it and also ends the sign-ins made with it (%s)",
      async (adapter) => {
        const server = await setup(adapter);
        const { users, scimExternalIds } = server.env.data;
        await users.create(TENANT, {
          user_id: "sms|sibling",
          email_verified: false,
          provider: "sms",
          connection: "sms",
          is_social: false,
          linked_to: PRIMARY,
        });
        const throughIdentity = await signIn(server, "corp-saml");
        const throughOther = await signIn(server, "email");

        const response = await server.scim(
          "DELETE",
          `/Users/${encodeURIComponent(server.identityId)}`,
        );
        expect(response.status).toBe(204);

        expect(await users.get(TENANT, server.identityId)).toBeNull();
        expect((await users.get(TENANT, PRIMARY))?.identities).toHaveLength(2);
        expect((await users.get(TENANT, "sms|sibling"))?.linked_to).toBe(
          PRIMARY,
        );
        expect(
          await scimExternalIds!.getByUserId(
            TENANT,
            server.connectionId,
            server.identityId,
          ),
        ).toBeNull();
        await expectSignInsEnded(server, throughIdentity, throughOther);
      },
    );

    it("lets the client provision a user again that was deleted with its primary", async () => {
      const server = await setup();
      await server.env.data.transaction((trx) =>
        trx.users.remove(TENANT, PRIMARY),
      );
      const path = `/Users/${encodeURIComponent(server.identityId)}`;
      expect((await server.scim("GET", path)).status).toBe(404);

      const created = await server.scim("POST", "/Users", USER);
      expect(created.status).toBe(201);
      const { id }: { id: string } = await created.json();
      const user = await server.env.data.users.get(TENANT, id);
      expect(user).toMatchObject({ user_id: id });
      expect(user?.linked_to).toBeUndefined();
    });
  },
);
