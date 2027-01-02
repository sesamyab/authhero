import { describe, expect, it, vi } from "vitest";
import { Context } from "hono";
import { z } from "@hono/zod-openapi";
import { getTestServer } from "../helpers/test-server";
import { mockStrategy } from "../helpers/mock-strategy";
import { addDataHooks } from "../../src/hooks";
import { Bindings, Variables } from "../../src/types";
import { parseJWT } from "../../src/utils/jwt";

const TENANT = "tenantId";
/** The address of the linked account; the primary has another one. */
const EMAIL = "person@example.com";
const PRIMARY = "auth0|primary";
const LINKED = "google-oauth2|linked";

type Adapter = "kysely" | "drizzle";

async function setup(adapter: Adapter, mode: "builtin" | "off") {
  const { app, env, getSentEmails } = await getTestServer({
    adapter,
    mockEmail: true,
    userLinkingMode: mode,
  });
  const { data } = env;
  await data.clients.update(TENANT, "clientId", { is_first_party: true });
  await data.connections.update(TENANT, "email", {
    options: { authentication_method: "code" },
  });
  if (mode === "off") {
    for (const trigger_id of ["post-user-login", "post-user-update"] as const) {
      await data.hooks.create(TENANT, {
        trigger_id,
        template_id: "account-linking",
        enabled: true,
        synchronous: true,
      });
    }
  }

  const addUser = (user_id: string, values: Record<string, unknown>) => {
    const provider = user_id.split("|")[0] ?? "";
    return data.users.create(TENANT, {
      user_id,
      provider,
      connection:
        provider === "auth0" ? "Username-Password-Authentication" : provider,
      email: EMAIL,
      email_verified: true,
      is_social: provider !== "auth0" && provider !== "email",
      ...values,
    });
  };

  const request = (path: string, init: RequestInit = {}) =>
    app.request(
      new URL(path, "http://localhost:3000").toString(),
      { ...init, headers: { "tenant-id": TENANT, ...init.headers } },
      env,
    );
  const authorize = (params: Record<string, string>) =>
    request(
      `/authorize?${new URLSearchParams({
        client_id: "clientId",
        redirect_uri: "https://example.com/callback",
        response_type: "code",
        scope: "openid",
        prompt: "login",
        ...params,
      })}`,
    );
  async function start() {
    const response = await authorize({ state: "app" });
    const location = response.headers.get("location") ?? "";
    const state = new URL(location, "http://localhost:3000").searchParams.get(
      "state",
    );
    if (!state) throw new Error("no login session");
    return state;
  }

  let appLogin: { status: number; sub?: string } | undefined;
  /** The app redeems the code it gets at the end of the login. */
  async function redeem(location: string) {
    const code = new URL(location).searchParams.get("code");
    if (!code) throw new Error(`no code: ${location}`);
    const response = await request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        client_id: "clientId",
        client_secret: "clientSecret",
        redirect_uri: "https://example.com/callback",
        code,
      }),
    });
    const { access_token } = z
      .object({ access_token: z.string().optional() })
      .parse(await response.json());
    appLogin = {
      status: response.status,
      sub: access_token ? parseJWT(access_token)?.payload.sub : undefined,
    };
  }

  /** The ways a proven address can lead to an existing account. */
  const ways = {
    async code() {
      const state = await start();
      const post = (name: string, values: Record<string, string>) =>
        request(`/u/screen/${name}?state=${encodeURIComponent(state)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ data: values }),
        });
      await post("identifier", { username: EMAIL });
      const code = getSentEmails().at(-1)?.data.code;
      if (!code) throw new Error("no code was sent");
      const response = await post("email-otp-challenge", { code });
      const { redirect } = z
        .object({ redirect: z.string() })
        .parse(await response.json());
      await redeem(redirect);
      return newUser("email");
    },
    async social() {
      vi.spyOn(
        mockStrategy,
        "validateAuthorizationCodeAndGetUserWithRaw",
      ).mockResolvedValue({
        userinfo: { sub: "new", email: EMAIL },
        raw: { email_verified: true },
      });
      const state = await start();
      await authorize({ connection: "mock-strategy", state });
      await request("/login/callback?state=code&code=x");
      const resumed = await request(`/authorize/resume?state=${state}`);
      await redeem(resumed.headers.get("location") ?? "");
      return newUser("mock-strategy");
    },
    async update() {
      await addUser("mock-strategy|new", { email_verified: false });
      const ctx = new Context<{ Bindings: Bindings; Variables: Variables }>(
        new Request("http://localhost:3000/"),
        { env },
      );
      ctx.set("tenant_id", TENANT);
      await addDataHooks(ctx, data).users.update(TENANT, "mock-strategy|new", {
        email_verified: true,
      });
      return newUser("mock-strategy");
    },
  };

  /** The account the new user is: its primary, or a user of its own. */
  async function newUser(provider: string) {
    const { users } = await data.users.list(TENANT, {
      q: `provider:${provider}`,
      per_page: 10,
    });
    const own = users.find((user) => user.email === EMAIL);
    if (own) {
      const user = await data.users.get(TENANT, own.user_id);
      return user?.linked_to ?? "a user of its own";
    }
    const primary = await data.users.get(TENANT, PRIMARY);
    return primary?.identities?.some((i) => i.provider === provider)
      ? PRIMARY
      : "no user";
  }

  return { addUser, ways, login: () => appLogin };
}

type Way = "code" | "social" | "update";

describe.each(["kysely", "drizzle"] as const)(
  "the address of a linked account (%s)",
  (adapter) => {
    describe.each(["builtin", "off"] as const)("linking mode %s", (mode) => {
      describe.each(["code", "social", "update"] as const)("%s", (way: Way) => {
        const OTHER = { email: "primary@example.com" };

        it("leads to the primary", async () => {
          const { addUser, ways, login } = await setup(adapter, mode);
          await addUser(PRIMARY, OTHER);
          await addUser(LINKED, { linked_to: PRIMARY });
          expect(await ways[way]()).toBe(PRIMARY);
          if (way !== "update") {
            expect(login()).toEqual({ status: 200, sub: PRIMARY });
          }
        });

        it("does not lead to the primary when the linked account is blocked", async () => {
          const { addUser, ways, login } = await setup(adapter, mode);
          await addUser(PRIMARY, OTHER);
          await addUser(LINKED, { linked_to: PRIMARY, blocked: true });
          expect(await ways[way]()).toBe("a user of its own");
          expect(login()?.sub).not.toBe(PRIMARY);
        });

        it("does not lead to the primary when an account on the way is blocked", async () => {
          const { addUser, ways, login } = await setup(adapter, mode);
          await addUser(PRIMARY, OTHER);
          await addUser("google-oauth2|middle", {
            email: "middle@example.com",
            linked_to: PRIMARY,
            blocked: true,
          });
          await addUser(LINKED, { linked_to: "google-oauth2|middle" });
          expect(await ways[way]()).toBe("a user of its own");
          expect(login()?.sub).not.toBe(PRIMARY);
        });

        it("leads to the primary when another linked account isn't blocked", async () => {
          const { addUser, ways } = await setup(adapter, mode);
          await addUser(PRIMARY, OTHER);
          await addUser(LINKED, { linked_to: PRIMARY, blocked: true });
          await addUser("windowslive|second", { linked_to: PRIMARY });
          expect(await ways[way]()).toBe(PRIMARY);
        });

        it("leads to the primary when that has the same verified address", async () => {
          const { addUser, ways } = await setup(adapter, mode);
          await addUser(PRIMARY, {});
          await addUser(LINKED, { linked_to: PRIMARY, blocked: true });
          expect(await ways[way]()).toBe(PRIMARY);
        });

        it("leads to a blocked primary, which can't sign in", async () => {
          const { addUser, ways, login } = await setup(adapter, mode);
          await addUser(PRIMARY, { ...OTHER, blocked: true });
          await addUser(LINKED, { linked_to: PRIMARY });
          expect(await ways[way]()).toBe(PRIMARY);
          if (way !== "update") expect(login()).toEqual({ status: 403 });
        });

        it("leads to a blocked primary when the linked account is blocked too", async () => {
          const { addUser, ways, login } = await setup(adapter, mode);
          await addUser(PRIMARY, { ...OTHER, blocked: true });
          await addUser(LINKED, { linked_to: PRIMARY, blocked: true });
          expect(await ways[way]()).toBe(PRIMARY);
          if (way !== "update") expect(login()).toEqual({ status: 403 });
        });

        it("leads to a blocked primary when an account on the way is blocked too", async () => {
          const { addUser, ways, login } = await setup(adapter, mode);
          await addUser(PRIMARY, { ...OTHER, blocked: true });
          await addUser("google-oauth2|middle", {
            email: "middle@example.com",
            linked_to: PRIMARY,
            blocked: true,
          });
          await addUser(LINKED, { linked_to: "google-oauth2|middle" });
          expect(await ways[way]()).toBe(PRIMARY);
          if (way !== "update") expect(login()).toEqual({ status: 403 });
        });
      });
    });
  },
);
