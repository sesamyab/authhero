import { describe, it, expect, vi } from "vitest";
import { testClient } from "hono/testing";
import { DataAdapters, LogTypes } from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import { createTestRefreshToken } from "../../helpers/refresh-token";
import { signJWT } from "../../../src/utils/jwt";

type Server = Awaited<ReturnType<typeof getTestServer>>;
type TokenRow = Parameters<DataAdapters["refreshTokens"]["create"]>[1];

const inOneHour = () => new Date(Date.now() + 3600_000).toISOString();
const oneHourAgo = () => new Date(Date.now() - 3600_000).toISOString();

const device = {
  last_ip: "",
  initial_ip: "",
  last_user_agent: "",
  initial_user_agent: "",
  initial_asn: "",
  last_asn: "",
};

async function seed(
  { env }: Server,
  id: string,
  overrides: Partial<TokenRow> = {},
  tenantId = "tenantId",
) {
  const { wireToken } = await createTestRefreshToken(env, tenantId, {
    id,
    login_id: "loginSessionId",
    user_id: "email|userId",
    client_id: "clientId",
    resource_servers: [{ audience: "http://example.com", scopes: "openid" }],
    device,
    rotating: true,
    expires_at: inOneHour(),
    idle_expires_at: inOneHour(),
    ...overrides,
  });
  return wireToken;
}

function revoke(
  { oauthApp, env }: Server,
  form: Record<string, string>,
  headers: Record<string, string> = {},
) {
  return testClient(oauthApp, env).oauth.revoke.$post(
    // @ts-expect-error - testClient type requires both form and json
    { form: { client_id: "clientId", ...form } },
    { headers: { "tenant-id": "tenantId", ...headers } },
  );
}

function refresh({ oauthApp, env }: Server, refresh_token: string) {
  return testClient(oauthApp, env).oauth.token.$post(
    // @ts-expect-error - testClient type requires both form and json
    {
      form: {
        grant_type: "refresh_token",
        client_id: "clientId",
        refresh_token,
      },
    },
    { headers: { "tenant-id": "tenantId" } },
  );
}

async function isRevoked({ env }: Server, id: string, tenantId = "tenantId") {
  const row = await env.data.refreshTokens.get(tenantId, id);
  expect(row).toBeTruthy();
  return !!row?.revoked_at;
}

async function liveTokenIds({ env }: Server) {
  const { refresh_tokens } = await env.data.refreshTokens.list("tenantId", {
    per_page: 100,
  });
  return refresh_tokens.filter((t) => !t.revoked_at).map((t) => t.id);
}

/** Wraps refresh-token methods of the adapter the server runs on. */
function wrapRefreshTokens(
  wrap: (
    original: DataAdapters["refreshTokens"],
  ) => Partial<DataAdapters["refreshTokens"]>,
) {
  return (data: DataAdapters): DataAdapters => ({
    ...data,
    refreshTokens: { ...data.refreshTokens, ...wrap(data.refreshTokens) },
  });
}

describe.each(["kysely", "drizzle"] as const)(
  "/oauth/revoke on %s",
  (adapter) => {
    describe("client authentication", () => {
      it("lets a client with a stored secret revoke its own token without sending it", async () => {
        const server = await getTestServer({ adapter });
        const token = await seed(server, "rt", { family_id: "rt" });

        const response = await revoke(
          server,
          { token },
          { origin: "https://example.com" },
        );

        expect(response.status).toBe(200);
        expect(await response.text()).toBe("");
        expect(response.headers.get("access-control-allow-origin")).toBe(
          "https://example.com",
        );
        expect(await isRevoked(server, "rt")).toBe(true);
        expect((await refresh(server, token)).status).toBe(403);
      });

      it("refuses a wrong secret even with a valid token", async () => {
        const server = await getTestServer({ adapter });
        const token = await seed(server, "rt", { family_id: "rt" });

        const response = await revoke(server, {
          token,
          client_secret: "wrong",
        });

        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({
          error: "invalid_client",
        });
        expect(await isRevoked(server, "rt")).toBe(false);
      });

      it("refuses a missing secret when the client may not use the refresh_token grant", async () => {
        const server = await getTestServer({ adapter });
        await server.env.data.clients.update("tenantId", "clientId", {
          grant_types: ["authorization_code"],
        });
        const token = await seed(server, "rt", { family_id: "rt" });

        // The answer does not depend on the token.
        for (const value of [token, "rt_unknown.token"]) {
          const response = await revoke(server, { token: value });
          expect(response.status).toBe(401);
        }
        expect(await isRevoked(server, "rt")).toBe(false);

        const authenticated = await revoke(server, {
          token,
          client_secret: "clientSecret",
        });
        expect(authenticated.status).toBe(200);
        expect(await isRevoked(server, "rt")).toBe(true);
      });

      it("accepts a valid client assertion, and refuses a failed or replayed one", async () => {
        const server = await getTestServer({ adapter });
        const keys = await crypto.subtle.generateKey(
          {
            name: "RSASSA-PKCS1-v1_5",
            hash: "SHA-256",
            publicExponent: new Uint8Array([1, 0, 1]),
            modulusLength: 2048,
          },
          true,
          ["sign", "verify"],
        );
        const publicJwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
        await server.env.data.clients.update("tenantId", "clientId", {
          token_endpoint_auth_method: "private_key_jwt",
          registration_metadata: {
            jwks: { keys: [{ ...publicJwk, kid: "k", alg: "RS256" }] },
          },
        });
        const privateKey = await crypto.subtle.exportKey(
          "pkcs8",
          keys.privateKey,
        );
        const assertion = (claims: Record<string, unknown> = {}) =>
          signJWT(
            "RS256",
            privateKey,
            {
              iss: "clientId",
              sub: "clientId",
              aud: "http://localhost:3000/oauth/token",
              jti: crypto.randomUUID(),
              ...claims,
            },
            {
              includeIssuedTimestamp: true,
              expiresInSeconds: 300,
              headers: { kid: "k" },
            },
          );
        const client_assertion_type =
          "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
        const token = await seed(server, "rt", { family_id: "rt" });

        const failed = await revoke(server, {
          token,
          client_assertion: await assertion({ aud: "https://elsewhere" }),
          client_assertion_type,
        });
        expect(failed.status).toBe(401);
        expect(await failed.json()).toMatchObject({ error: "invalid_client" });
        expect(await isRevoked(server, "rt")).toBe(false);

        const valid = await assertion();
        const form = { token, client_assertion: valid, client_assertion_type };
        expect((await revoke(server, form)).status).toBe(200);
        expect(await isRevoked(server, "rt")).toBe(true);
        expect((await revoke(server, form)).status).toBe(401);
      });
    });

    describe("token family", () => {
      it("revokes a copy that was rotated before the logout", async () => {
        const server = await getTestServer({ adapter });
        await server.env.data.clients.update("tenantId", "clientId", {
          refresh_token: { rotation_type: "rotating" },
        });
        const first = await seed(server, "rt", { family_id: "rt" });
        const rotated = await refresh(server, first);
        expect(rotated.status).toBe(200);
        const { refresh_token: copy } = (await rotated.json()) as {
          refresh_token: string;
        };

        expect((await revoke(server, { token: first })).status).toBe(200);

        expect(await liveTokenIds(server)).toEqual([]);
        expect((await refresh(server, copy)).status).toBe(403);
      });

      it.each<[string, Partial<TokenRow>]>([
        ["rotated", { rotated_to: "leaf", rotated_at: oneHourAgo() }],
        [
          "expired",
          { expires_at: oneHourAgo(), idle_expires_at: oneHourAgo() },
        ],
      ])("accepts an already %s member", async (_state, overrides) => {
        const server = await getTestServer({ adapter });
        const token = await seed(server, "root", {
          family_id: "root",
          ...overrides,
        });
        await seed(server, "leaf", { family_id: "root" });
        await seed(server, "outsider", { family_id: "outsider" });

        expect((await revoke(server, { token })).status).toBe(200);

        expect(await liveTokenIds(server)).toEqual(["outsider"]);
      });

      it("accepts an already revoked member and keeps its timestamp", async () => {
        const server = await getTestServer({ adapter });
        const token = await seed(server, "root", { family_id: "root" });
        const revoked_at = oneHourAgo();
        await server.env.data.refreshTokens.update("tenantId", "root", {
          revoked_at,
        });
        await seed(server, "leaf", { family_id: "root" });

        expect((await revoke(server, { token })).status).toBe(200);

        expect(await liveTokenIds(server)).toEqual([]);
        const root = await server.env.data.refreshTokens.get(
          "tenantId",
          "root",
        );
        expect(root?.revoked_at).toBe(revoked_at);
      });

      it("revokes a row without family_id, and the tokens rotated from it", async () => {
        const server = await getTestServer({ adapter });
        const root = await seed(server, "legacy");
        const leaf = await seed(server, "leaf", { family_id: "legacy" });
        await seed(server, "unrelated-legacy");

        expect((await revoke(server, { token: root })).status).toBe(200);
        expect(await liveTokenIds(server)).toEqual(["unrelated-legacy"]);

        // The same family, presented by its newest member.
        const other = await getTestServer({ adapter });
        await seed(other, "legacy");
        const otherLeaf = await seed(other, "leaf", { family_id: "legacy" });
        expect(leaf).not.toBe(otherLeaf);
        expect((await revoke(other, { token: otherLeaf })).status).toBe(200);
        expect(await liveTokenIds(other)).toEqual([]);
      });

      it("is idempotent, and logs only what it revoked", async () => {
        const server = await getTestServer({ adapter });
        const token = await seed(server, "root", { family_id: "root" });
        await seed(server, "leaf", { family_id: "root" });
        const revocations = async () => {
          const { logs } = await server.env.data.logs.list("tenantId", {
            per_page: 100,
            include_totals: true,
          });
          return logs.filter((l) => l.type === LogTypes.SUCCESS_REVOCATION);
        };

        expect((await revoke(server, { token })).status).toBe(200);
        await vi.waitFor(async () =>
          expect(await revocations()).toHaveLength(1),
        );
        const before = await server.env.data.refreshTokens.get(
          "tenantId",
          "leaf",
        );

        expect((await revoke(server, { token })).status).toBe(200);
        expect((await revoke(server, { token: "rt_un.known" })).status).toBe(
          200,
        );
        await new Promise((resolve) => setTimeout(resolve, 20));

        const logs = await revocations();
        expect(logs).toHaveLength(1);
        expect(logs[0]).toMatchObject({
          description: "Revoked 2 refresh token(s)",
          user_id: "email|userId",
          client_id: "clientId",
        });
        expect(JSON.stringify(logs)).not.toContain(token);
        expect(
          await server.env.data.refreshTokens.get("tenantId", "leaf"),
        ).toEqual(before);
      });

      it("leaves the session alone", async () => {
        const server = await getTestServer({ adapter });
        await server.env.data.sessions.create("tenantId", {
          id: "session",
          user_id: "email|userId",
          login_session_id: "loginSessionId",
          device,
          clients: ["clientId"],
        });
        const token = await seed(server, "rt", {
          family_id: "rt",
          session_id: "session",
        });

        expect((await revoke(server, { token })).status).toBe(200);

        const session = await server.env.data.sessions.get(
          "tenantId",
          "session",
        );
        expect(session?.revoked_at).toBeFalsy();
      });

      it("does nothing for token_type_hint=access_token", async () => {
        const server = await getTestServer({ adapter });
        const token = await seed(server, "rt", { family_id: "rt" });

        const response = await revoke(server, {
          token,
          token_type_hint: "access_token",
        });

        expect(response.status).toBe(200);
        expect(await isRevoked(server, "rt")).toBe(false);
      });
    });

    describe("tokens of others", () => {
      it("answers the same for an unknown token, a wrong secret part and another client's token", async () => {
        const server = await getTestServer({ adapter });
        await server.env.data.clients.create("tenantId", {
          client_id: "otherClient",
          client_secret: "otherSecret",
          name: "Other Client",
        });
        const others = await seed(server, "others", {
          client_id: "otherClient",
          family_id: "others",
        });
        const own = await seed(server, "own", { family_id: "own" });
        const ownWithWrongSecret = `${own.split(".")[0]}.${others.split(".")[1]}`;

        const answers = [];
        for (const token of ["rt_un.known", "x", ownWithWrongSecret, others]) {
          const response = await revoke(server, { token });
          answers.push({
            status: response.status,
            body: await response.text(),
            cache: response.headers.get("cache-control"),
          });
        }

        for (const answer of answers) {
          expect(answer).toEqual({ status: 200, body: "", cache: "no-store" });
        }
        expect((await liveTokenIds(server)).sort()).toEqual(["others", "own"]);
      });

      it("never reaches into another tenant", async () => {
        const server = await getTestServer({ adapter });
        const { data } = server.env;
        await data.tenants.create({
          id: "otherTenant",
          friendly_name: "Other Tenant",
          audience: "https://example.com",
          sender_email: "login@example.com",
          sender_name: "SenderName",
        });
        await data.clients.create("otherTenant", {
          client_id: "otherTenantClient",
          name: "Other Tenant Client",
        });
        await data.users.create("otherTenant", {
          user_id: "email|other",
          email: "other@example.com",
          email_verified: true,
          connection: "email",
          provider: "email",
          is_social: false,
        });
        const foreign = await seed(
          server,
          "foreign",
          {
            client_id: "otherTenantClient",
            user_id: "email|other",
            // The same family id as the token in this tenant.
            family_id: "own",
          },
          "otherTenant",
        );
        const own = await seed(server, "own", { family_id: "own" });

        // Another tenant's token is an unknown token here.
        expect((await revoke(server, { token: foreign })).status).toBe(200);
        // Another tenant's client is an unknown client here.
        expect(
          (
            await revoke(server, {
              token: foreign,
              client_id: "otherTenantClient",
            })
          ).status,
        ).toBe(401);
        expect((await revoke(server, { token: own })).status).toBe(200);

        expect(await isRevoked(server, "own")).toBe(true);
        expect(await isRevoked(server, "foreign", "otherTenant")).toBe(false);
      });
    });

    // A refresh reads the presented token, writes the child, marks the parent
    // and re-reads it. Wherever the revocation lands, nothing may stay usable.
    describe.each([
      ["with family_id", "root"],
      ["without family_id", undefined],
    ])("concurrent with a refresh of a row %s", (_name, family_id) => {
      const rotating = {
        refresh_token: { rotation_type: "rotating" as const },
      };

      it.each(["before", "after"] as const)(
        "revoked just %s the child is written",
        async (moment) => {
          let token = "";
          let revoked = false;
          const server: Server = await getTestServer({
            adapter,
            wrapDataAdapter: wrapRefreshTokens((original) => ({
              create: async (tenantId, row) => {
                const run = async () => {
                  revoked = true;
                  expect((await revoke(server, { token })).status).toBe(200);
                };
                if (moment === "before") await run();
                const created = await original.create(tenantId, row);
                if (moment === "after") await run();
                return created;
              },
            })),
          });
          await server.env.data.clients.update(
            "tenantId",
            "clientId",
            rotating,
          );
          token = await seed(server, "root", { family_id });

          const response = await refresh(server, token);

          expect(revoked).toBe(true);
          expect(response.status).toBe(403);
          expect(await liveTokenIds(server)).toEqual([]);
        },
      );

      it.each(["before", "after"] as const)(
        "refreshed just %s the family sweep",
        async (moment) => {
          let token = "";
          let done = false;
          const server: Server = await getTestServer({
            adapter,
            wrapDataAdapter: wrapRefreshTokens((original) => ({
              revokeFamily: async (...args) => {
                const run = async () => {
                  if (done) return;
                  done = true;
                  await refresh(server, token);
                };
                if (moment === "before") await run();
                const count = await original.revokeFamily(...args);
                if (moment === "after") await run();
                return count;
              },
            })),
          });
          await server.env.data.clients.update(
            "tenantId",
            "clientId",
            rotating,
          );
          token = await seed(server, "root", { family_id });

          expect((await revoke(server, { token })).status).toBe(200);

          expect(done).toBe(true);
          expect(await liveTokenIds(server)).toEqual([]);
        },
      );
    });

    it("sweeps again for a child written behind a non-atomic sweep", async () => {
      let sweeps = 0;
      const server: Server = await getTestServer({
        adapter,
        wrapDataAdapter: wrapRefreshTokens((original) => ({
          revokeFamily: async (...args) => {
            const count = await original.revokeFamily(...args);
            if (++sweeps === 1) {
              await seed(server, "late-child", { family_id: "root" });
            }
            return count;
          },
        })),
      });
      const token = await seed(server, "root", { family_id: "root" });

      expect((await revoke(server, { token })).status).toBe(200);

      expect(sweeps).toBe(2);
      expect(await liveTokenIds(server)).toEqual([]);
    });
  },
);
