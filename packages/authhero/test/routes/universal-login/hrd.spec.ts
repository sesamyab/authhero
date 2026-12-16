import { describe, it, expect } from "vitest";
import { testClient } from "hono/testing";
import { getTestServer } from "../../helpers/test-server";
import { u2Screen } from "../../helpers/u2-screen";
import {
  AuthorizationResponseType,
  Strategy,
} from "@authhero/adapter-interfaces";
import { USERNAME_PASSWORD_PROVIDER } from "../../../src/constants";

async function startAuthorizeFlow(oauthClient: any) {
  const authorizeResponse = await oauthClient.authorize.$get({
    query: {
      client_id: "clientId",
      redirect_uri: "https://example.com/callback",
      state: "state",
      nonce: "nonce",
      scope: "openid email profile",
      response_type: AuthorizationResponseType.CODE,
    },
  });
  expect(authorizeResponse.status).toBe(302);
  const location = authorizeResponse.headers.get("location");
  const universalUrl = new URL(`https://example.com${location}`);
  const state = universalUrl.searchParams.get("state");
  if (!state) throw new Error("No state found");
  return state;
}

describe("Home Realm Discovery (HRD)", () => {
  it("redirects to enterprise IdP when email domain matches domain_aliases", async () => {
    const { u2App, oauthApp, env } = await getTestServer({
      mockEmail: true,
    });

    await env.data.connections.update("tenantId", "mock-strategy", {
      options: {
        client_id: "mockClientId",
        client_secret: "mockClientSecret",
        domain_aliases: ["acme.com"],
      },
    });

    const oauthClient = testClient(oauthApp, env);
    const state = await startAuthorizeFlow(oauthClient);

    const response = await u2Screen(u2App, env, "login/identifier").$post({
      query: { state },
      form: { username: "alice@acme.com" },
    });

    expect(response.status).toBe(302);
    const location = response.headers.get("location");
    expect(location).not.toBeNull();
    const url = new URL(location!);
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://example.com/authorize",
    );
    expect(url.searchParams.get("login_hint")).toBe("alice@acme.com");
  });

  it("matches domain_aliases case-insensitively", async () => {
    const { u2App, oauthApp, env } = await getTestServer({
      mockEmail: true,
    });

    await env.data.connections.update("tenantId", "mock-strategy", {
      options: {
        client_id: "mockClientId",
        client_secret: "mockClientSecret",
        domain_aliases: ["AcMe.CoM"],
      },
    });

    const oauthClient = testClient(oauthApp, env);
    const state = await startAuthorizeFlow(oauthClient);

    const response = await u2Screen(u2App, env, "login/identifier").$post({
      query: { state },
      form: { username: "Alice@ACME.com" },
    });

    expect(response.status).toBe(302);
    const location = response.headers.get("location");
    expect(location).not.toBeNull();
    const url = new URL(location!);
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://example.com/authorize",
    );
    // login_hint is the normalized lowercase email.
    expect(url.searchParams.get("login_hint")).toBe("alice@acme.com");
  });

  it("falls through to OTP flow when no domain_aliases match", async () => {
    const { u2App, oauthApp, env } = await getTestServer({
      mockEmail: true,
    });

    await env.data.connections.update("tenantId", "mock-strategy", {
      options: {
        client_id: "mockClientId",
        client_secret: "mockClientSecret",
        domain_aliases: ["acme.com"],
      },
    });

    const oauthClient = testClient(oauthApp, env);
    const state = await startAuthorizeFlow(oauthClient);

    const response = await u2Screen(u2App, env, "login/identifier").$post({
      query: { state },
      form: { username: "bob@example.com" },
    });

    // The passwordless email screen is rendered in place, no IdP redirect
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).toMatch(
      /data-screen="(email-otp-challenge|magic-link-sent)"/,
    );
  });

  it("ignores domain_aliases on Username-Password connections", async () => {
    const { u2App, oauthApp, env } = await getTestServer({
      mockEmail: true,
    });

    // Set domain_aliases on the Username-Password connection — HRD must NOT
    // route to it (it's not an enterprise/social IdP).
    await env.data.connections.update(
      "tenantId",
      "Username-Password-Authentication",
      {
        options: {
          domain_aliases: ["acme.com"],
        },
      },
    );

    const oauthClient = testClient(oauthApp, env);
    const state = await startAuthorizeFlow(oauthClient);

    const response = await u2Screen(u2App, env, "login/identifier").$post({
      query: { state },
      form: { username: "alice@acme.com" },
    });

    // Should fall through to the next login screen, not to the
    // mock-strategy redirect URL.
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("redirects via HRD even when an existing local-password user matches the email", async () => {
    const { u2App, oauthApp, env } = await getTestServer({
      mockEmail: true,
    });

    await env.data.connections.update("tenantId", "mock-strategy", {
      options: {
        client_id: "mockClientId",
        client_secret: "mockClientSecret",
        domain_aliases: ["acme.com"],
      },
    });

    await env.data.users.create("tenantId", {
      user_id: `${USERNAME_PASSWORD_PROVIDER}|acmeuser`,
      email: "alice@acme.com",
      email_verified: true,
      provider: USERNAME_PASSWORD_PROVIDER,
      connection: Strategy.USERNAME_PASSWORD,
      is_social: false,
      app_metadata: { strategy: Strategy.USERNAME_PASSWORD },
    });

    const oauthClient = testClient(oauthApp, env);
    const state = await startAuthorizeFlow(oauthClient);

    const response = await u2Screen(u2App, env, "login/identifier").$post({
      query: { state },
      form: { username: "alice@acme.com" },
    });

    expect(response.status).toBe(302);
    const location = response.headers.get("location");
    expect(location).not.toBeNull();
    const url = new URL(location!);
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://example.com/authorize",
    );
    expect(url.searchParams.get("login_hint")).toBe("alice@acme.com");
  });

  describe("plus-addresses (hrd_skip_plus_addresses)", () => {
    async function submit(
      email: string,
      connections: { id: string; skip?: boolean; domain: string }[],
    ) {
      const { u2App, oauthApp, env } = await getTestServer({
        mockEmail: true,
      });
      for (const { id, skip, domain } of connections) {
        const options = {
          client_id: "mockClientId",
          client_secret: "mockClientSecret",
          domain_aliases: [domain],
          ...(skip === undefined ? {} : { hrd_skip_plus_addresses: skip }),
        };
        if (id === "mock-strategy") {
          await env.data.connections.update("tenantId", id, { options });
        } else {
          await env.data.connections.create("tenantId", {
            id,
            name: id,
            strategy: "mock-strategy",
            options,
          });
        }
      }
      const state = await startAuthorizeFlow(testClient(oauthApp, env));
      const response = await u2Screen(u2App, env, "login/identifier").$post({
        query: { state },
        form: { username: email },
      });
      const location = response.headers.get("location");
      if (location) {
        const url = new URL(location);
        return { hint: url.searchParams.get("login_hint") };
      }
      return {
        screen: /data-screen="([^"]+)"/.exec(await response.text())?.[1],
        login: await env.data.loginSessions.get("tenantId", state),
      };
    }
    const one = (skip?: boolean) => [
      { id: "mock-strategy", domain: "acme.example", skip },
    ];
    const EMAIL_SCREEN = /^(email-otp-challenge|magic-link-sent)$/;

    it.each([undefined, false])("routes them when it is %s", async (skip) => {
      expect(await submit("alice+test@acme.example", one(skip))).toEqual({
        hint: "alice+test@acme.example",
      });
    });

    it("continues with the email steps when it is true", async () => {
      const result = await submit("Alice+Test@acme.example", one(true));
      expect(result.hint).toBeUndefined();
      expect(result.screen).toMatch(EMAIL_SCREEN);
      // The address is used as it was entered, with its tag.
      expect(result.login?.authParams.username).toBe("alice+test@acme.example");
    });

    it("still routes ordinary addresses when it is true", async () => {
      expect(await submit("alice@acme.example", one(true))).toEqual({
        hint: "alice@acme.example",
      });
    });

    it("only applies to the connection that has it", async () => {
      const connections = [
        { id: "mock-strategy", domain: "acme.example", skip: true },
        { id: "other", domain: "other.example" },
      ];
      expect(await submit("bo+test@other.example", connections)).toEqual({
        hint: "bo+test@other.example",
      });
      expect(
        (await submit("alice+test@acme.example", connections)).screen,
      ).toMatch(EMAIL_SCREEN);
    });

    it("doesn't settle a domain that two connections claim", async () => {
      const connections = [
        { id: "mock-strategy", domain: "acme.example", skip: true },
        { id: "other", domain: "acme.example" },
      ];
      for (const email of ["alice@acme.example", "alice+test@acme.example"]) {
        expect((await submit(email, connections)).screen).toMatch(EMAIL_SCREEN);
      }
    });
  });
});
