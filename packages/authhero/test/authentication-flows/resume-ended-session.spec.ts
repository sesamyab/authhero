import { describe, expect, it, vi } from "vitest";
import {
  AuthorizationResponseMode,
  AuthorizationResponseType,
  AuthParams,
} from "@authhero/adapter-interfaces";
import { getTestServer } from "../helpers/test-server";
import { mockStrategy } from "../helpers/mock-strategy";
import { createX509Certificate } from "../../src/utils/encryption";

const TENANT = "tenantId";
const CALLBACK = "https://example.com/callback";

const RESPONSES: Record<string, Partial<AuthParams>> = {
  code: { response_type: AuthorizationResponseType.CODE },
  "id_token token": {
    response_type: AuthorizationResponseType.TOKEN_ID_TOKEN,
    nonce: "nonce",
  },
  SAML: {
    response_mode: AuthorizationResponseMode.SAML_POST,
    audience: "https://sp.example/sp",
    state: JSON.stringify({ requestId: "_abc123", relayState: "relay" }),
  },
};

describe.each(["kysely", "drizzle"] as const)(
  "a login that waits to be resumed (%s)",
  (adapter) => {
    /** A login that is authenticated, just before it goes back to the app. */
    async function setup(response: Partial<AuthParams>) {
      const { app, env } = await getTestServer({ adapter });
      const { data } = env;
      // The fixture's SAML_SIGN_URL points at a service that isn't running.
      env.samlSigner = { signSAML: async (xml) => xml };
      const key = await createX509Certificate({ name: "CN=saml" });
      await data.keys.create({ ...key, type: "saml_encryption" });
      await data.clients.update(TENANT, "clientId", {
        is_first_party: true,
        addons: { samlp: { recipient: CALLBACK } },
      });

      const request = (path: string) =>
        app.request(
          new URL(path, "http://localhost:3000").toString(),
          { headers: { "tenant-id": TENANT } },
          env,
        );
      const authorize = (params: Record<string, string>) =>
        request(
          `/authorize?${new URLSearchParams({
            client_id: "clientId",
            redirect_uri: CALLBACK,
            response_type: "code",
            scope: "openid",
            prompt: "login",
            ...params,
          })}`,
        );

      const started = await authorize({ state: "app" });
      const state = new URL(
        started.headers.get("location") ?? "",
        "http://localhost:3000",
      ).searchParams.get("state");
      if (!state) throw new Error("no login session");
      vi.spyOn(
        mockStrategy,
        "validateAuthorizationCodeAndGetUserWithRaw",
      ).mockResolvedValue({
        userinfo: { sub: "new", email: "person@example.com" },
        raw: { email_verified: true },
      });
      await authorize({ connection: "mock-strategy", state });
      await request("/login/callback?state=code&code=x");
      const login = await data.loginSessions.get(TENANT, state);
      const session_id = login?.session_id;
      if (!session_id) throw new Error("not signed in");
      await data.loginSessions.update(TENANT, state, {
        authParams: { ...login.authParams, ...response },
      });

      return {
        data,
        state,
        session_id,
        resume: async () => {
          const result = await request(`/authorize/resume?state=${state}`);
          return {
            status: result.status,
            location: result.headers.get("location") ?? "",
            body: await result.text(),
          };
        },
      };
    }

    describe.each(Object.keys(RESPONSES))("%s", (name) => {
      const response = RESPONSES[name] ?? {};
      /** What the app would get from a finished login. */
      const issued = /[?#&](code|access_token|id_token)=|SAMLResponse/;

      it("finishes while its session lives", async () => {
        const { resume } = await setup(response);
        const { status, location, body } = await resume();
        expect([200, 302]).toContain(status);
        expect(location + body).toMatch(issued);
      });

      it("goes back to the app with an error after its session was revoked", async () => {
        const { data, session_id, resume } = await setup(response);
        await data.sessions.update(TENANT, session_id, {
          revoked_at: new Date().toISOString(),
        });
        const { status, location, body } = await resume();
        expect(status).toBe(302);
        expect(location).toContain(`${CALLBACK}?error=access_denied`);
        expect(location + body).not.toMatch(issued);
      });

      it("is refused after its session was deleted", async () => {
        const { data, session_id, state, resume } = await setup(response);
        await data.sessions.remove(TENANT, session_id);
        // With kysely the login goes with its session.
        const login = await data.loginSessions.get(TENANT, state);
        expect(!!login).toBe(adapter === "drizzle");
        const { status, location, body } = await resume();
        if (login) {
          expect(status).toBe(302);
          expect(location).toContain(`${CALLBACK}?error=access_denied`);
        } else {
          expect(status).toBe(403);
        }
        expect(location + body).not.toMatch(issued);
      });

      it("is refused without an address to go back to", async () => {
        const { data, session_id, state, resume } = await setup(response);
        const login = await data.loginSessions.get(TENANT, state);
        if (!login) throw new Error("no login session");
        await data.loginSessions.update(TENANT, state, {
          authParams: { ...login.authParams, redirect_uri: undefined },
        });
        await data.sessions.update(TENANT, session_id, {
          revoked_at: new Date().toISOString(),
        });
        const { status, location, body } = await resume();
        expect(status).toBe(400);
        expect(body).toContain("The session has ended");
        expect(location + body).not.toMatch(issued);
      });
    });
  },
);
