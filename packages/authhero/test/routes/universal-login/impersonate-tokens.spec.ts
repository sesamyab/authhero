import { describe, it, expect } from "vitest";
import {
  AuthorizationResponseMode,
  AuthorizationResponseType,
} from "@authhero/adapter-interfaces";
import { getTestServer } from "../../helpers/test-server";
import {
  ACTOR_ID,
  SUBJECT_ID,
  TokenBody,
  claims,
  exchangeCode,
  impersonate,
  impersonateAndExchange,
  seedLogin,
  seedUsers,
  submit,
  userIdOfCode,
} from "../../helpers/impersonation";

const AS_SUBJECT = { sub: SUBJECT_ID, act: { sub: ACTOR_ID } };

async function setup() {
  const server = await getTestServer();
  await seedUsers(server.env);
  return server;
}

describe("impersonation tokens", () => {
  it("code flow with offline_access: act claim, one hour, no refresh token", async () => {
    const server = await setup();

    const { state, tokens } = await impersonateAndExchange(server);

    expect(claims(tokens.access_token)).toMatchObject(AS_SUBJECT);
    expect(claims(tokens.id_token)).toMatchObject(AS_SUBJECT);
    expect(claims(tokens.id_token)).not.toHaveProperty("amr");
    expect(tokens.expires_in).toBe(3600);
    expect(tokens.refresh_token).toBeUndefined();
    const { refresh_tokens } =
      await server.env.data.refreshTokens.list("tenantId");
    expect(refresh_tokens.filter((it) => it.login_id === state)).toEqual([]);
  });

  it.each([
    AuthorizationResponseType.TOKEN,
    AuthorizationResponseType.TOKEN_ID_TOKEN,
  ])("implicit flow (%s)", async (response_type) => {
    const server = await setup();

    const { redirect } = await impersonate(server, { response_type });

    const params = new URLSearchParams(redirect.hash.slice(1));
    expect(claims(params.get("access_token"))).toMatchObject(AS_SUBJECT);
    expect(params.get("expires_in")).toBe("3600");
    expect(params.has("refresh_token")).toBe(false);
    if (response_type.includes("id_token")) {
      expect(claims(params.get("id_token"))).toMatchObject(AS_SUBJECT);
    }
  });

  it("hybrid flow: both the front-channel and the exchanged tokens", async () => {
    const server = await setup();

    const { redirect } = await impersonate(server, {
      response_type: AuthorizationResponseType.CODE_ID_TOKEN_TOKEN,
    });

    const params = new URLSearchParams(redirect.hash.slice(1));
    expect(claims(params.get("access_token"))).toMatchObject(AS_SUBJECT);
    expect(claims(params.get("id_token"))).toMatchObject(AS_SUBJECT);

    const response = await exchangeCode(server, params.get("code"));
    expect(response.status).toBe(200);
    const tokens: TokenBody = await response.json();
    expect(claims(tokens.access_token)).toMatchObject(AS_SUBJECT);
    expect(claims(tokens.id_token)).toMatchObject(AS_SUBJECT);
    expect(tokens.expires_in).toBe(3600);
    expect(tokens.refresh_token).toBeUndefined();
  });

  it("form_post: the posted code carries the impersonation", async () => {
    const server = await setup();
    const state = await seedLogin(server.env, {
      response_mode: AuthorizationResponseMode.FORM_POST,
    });

    const page = await submit(server, state, {
      impersonate: "true",
      user_id: SUBJECT_ID,
    });

    const code = /name="code" value="([^"]+)"/.exec(await page.text())?.[1];
    const response = await exchangeCode(server, code ?? null);
    expect(response.status).toBe(200);
    const tokens: TokenBody = await response.json();
    expect(claims(tokens.access_token)).toMatchObject(AS_SUBJECT);
    expect(tokens.refresh_token).toBeUndefined();
  });

  it.each([
    [600, 600],
    [7200, 3600],
  ])(
    "an API with a token lifetime of %i seconds gives %i",
    async (token_lifetime, expected) => {
      const server = await setup();
      await server.env.data.resourceServers.create("tenantId", {
        name: "Lifetime",
        identifier: "https://lifetime.example.com",
        scopes: [],
        token_lifetime,
      });

      const { tokens } = await impersonateAndExchange(server, {
        audience: "https://lifetime.example.com",
      });

      expect(tokens.expires_in).toBe(expected);
    },
  );

  it("continuing as yourself gives ordinary tokens", async () => {
    const server = await setup();
    const state = await seedLogin(server.env);

    const response = await submit(server, state, { continue: "true" });
    const body: { redirect: string } = await response.json();
    const exchange = await exchangeCode(
      server,
      new URL(body.redirect).searchParams.get("code"),
    );

    const tokens: TokenBody = await exchange.json();
    expect(claims(tokens.access_token)).toMatchObject({ sub: ACTOR_ID });
    expect(claims(tokens.access_token)).not.toHaveProperty("act");
    expect(tokens.expires_in).toBe(86400);
    expect(tokens.refresh_token).toBeTruthy();
  });

  it("entering your own user id is continuing as yourself", async () => {
    const server = await setup();
    const { redirect } = await impersonateAs(server, ACTOR_ID);

    const exchange = await exchangeCode(
      server,
      redirect.searchParams.get("code"),
    );
    const tokens: TokenBody = await exchange.json();
    expect(claims(tokens.access_token)).toMatchObject({ sub: ACTOR_ID });
    expect(claims(tokens.access_token)).not.toHaveProperty("act");
  });

  it("a linked user id resolves to its primary user", async () => {
    const server = await setup();
    await server.env.data.users.create("tenantId", {
      user_id: "google-oauth2|linked",
      email: "target@example.com",
      email_verified: true,
      provider: "google-oauth2",
      connection: "google-oauth2",
      is_social: true,
      linked_to: SUBJECT_ID,
    });

    const { redirect } = await impersonateAs(server, "google-oauth2|linked");

    expect(await userIdOfCode(server, redirect.searchParams.get("code"))).toBe(
      SUBJECT_ID,
    );
    const exchange = await exchangeCode(
      server,
      redirect.searchParams.get("code"),
    );
    const tokens: TokenBody = await exchange.json();
    expect(claims(tokens.access_token)).toMatchObject(AS_SUBJECT);
  });

  it.each([
    ["is gone", undefined],
    [
      "names another user",
      { user_id: "email|userId", impersonator: { user_id: ACTOR_ID } },
    ],
  ])(
    "the code can't be redeemed when the login's record %s",
    async (_name, impersonation) => {
      const server = await setup();
      const { state, redirect } = await impersonate(server);
      const code = redirect.searchParams.get("code");
      // As a second submit of the same page can leave it.
      await server.env.data.loginSessions.update("tenantId", state, {
        state_data: JSON.stringify({ impersonation }),
      });

      const response = await exchangeCode(server, code);

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: "invalid_grant" });
      const row = await server.env.data.codes.get(
        "tenantId",
        code ?? "",
        "authorization_code",
      );
      expect(row?.used_at).toBeFalsy();
    },
  );

  it("a code for a user linked during the login can be redeemed", async () => {
    const server = await setup();
    const state = await seedLogin(server.env);
    const submitted = await submit(server, state, { continue: "true" });
    const body: { redirect: string } = await submitted.json();
    await server.env.data.users.update("tenantId", ACTOR_ID, {
      linked_to: SUBJECT_ID,
    });

    const response = await exchangeCode(
      server,
      new URL(body.redirect).searchParams.get("code"),
    );

    expect(response.status).toBe(200);
    const tokens: TokenBody = await response.json();
    expect(claims(tokens.access_token).sub).toBe(SUBJECT_ID);
  });

  it("the code can't be redeemed once the acting user is blocked", async () => {
    const server = await setup();
    const { redirect } = await impersonate(server);
    await server.env.data.users.update("tenantId", ACTOR_ID, { blocked: true });

    const response = await exchangeCode(
      server,
      redirect.searchParams.get("code"),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("the tokens work at /userinfo and can't be exchanged further", async () => {
    const server = await setup();
    await server.env.data.clients.update("tenantId", "clientId", {
      grant_types: [
        "authorization_code",
        "urn:ietf:params:oauth:grant-type:token-exchange",
      ],
    });
    const { tokens } = await impersonateAndExchange(server);

    const userinfo = await server.oauthApp.request(
      "/userinfo",
      { headers: { authorization: `Bearer ${tokens.access_token}` } },
      server.env,
    );
    expect(userinfo.status).toBe(200);
    expect(await userinfo.json()).toMatchObject({ sub: SUBJECT_ID });

    const exchange = await server.oauthApp.request(
      "/oauth/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
          client_id: "clientId",
          client_secret: "clientSecret",
          subject_token: tokens.access_token,
          subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
        }).toString(),
      },
      server.env,
    );
    expect(exchange.status).toBeGreaterThanOrEqual(400);
  });
});

async function impersonateAs(
  server: Awaited<ReturnType<typeof setup>>,
  user_id: string,
) {
  const state = await seedLogin(server.env);
  const response = await submit(server, state, {
    impersonate: "true",
    user_id,
  });
  expect(response.status).toBe(200);
  const body: { redirect: string } = await response.json();
  return { redirect: new URL(body.redirect) };
}
