import { afterEach, describe, expect, it, vi } from "vitest";
import { getTestServer } from "../helpers/test-server";
import { getAdminToken } from "../helpers/token";
import { mockStrategy } from "../helpers/mock-strategy";
import { BUILTIN_STRATEGIES } from "../../src/strategies";

const TENANT = "tenantId";
const EMAIL = "person@example.com";
const OTHER = "other@example.net";
const USER_ID = "mock-strategy|sub";

type Options = NonNullable<Parameters<typeof getTestServer>[0]>;
type Profile = Record<string, unknown> & { sub: string; email?: string };

/** A connection that shares its provider with others: matched within itself. */
const PARTNER = "partner";

/** Built-in strategies that the mock stands in for. */
const BUILT_IN = ["facebook", "windowslive"];
const original = { ...BUILTIN_STRATEGIES };

async function setup(adapter: NonNullable<Options["adapter"]>) {
  const { app, managementApp, env, getSentEmails } = await getTestServer({
    adapter,
    mockEmail: true,
  });
  const { data } = env;
  env.STRATEGIES = { ...env.STRATEGIES, oidc: mockStrategy };
  await data.connections.create(TENANT, {
    id: PARTNER,
    name: PARTNER,
    strategy: "oidc",
    options: { client_id: "id", client_secret: "secret" },
  });
  await data.clients.update(TENANT, "clientId", { is_first_party: true });
  await data.connections.update(TENANT, "email", {
    options: { authentication_method: "code" },
  });

  for (const strategy of BUILT_IN) {
    BUILTIN_STRATEGIES[strategy] = mockStrategy;
    await data.connections.create(TENANT, {
      id: strategy,
      name: strategy,
      strategy,
      options: { client_id: "id", client_secret: "secret" },
    });
  }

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
    const state = new URL(
      response.headers.get("location") ?? "",
      "http://localhost:3000",
    ).searchParams.get("state");
    if (!state) throw new Error("no login session");
    return state;
  }

  let lastLocation = "";
  const signedInAs = async (state: string) =>
    (await data.loginSessions.get(TENANT, state))?.user_id;

  /** A login where the provider sends `claims`; returns who signed in. */
  async function providerLogin(claims: Profile, connection = "mock-strategy") {
    const { sub, email, ...rest } = claims;
    vi.spyOn(
      mockStrategy,
      "validateAuthorizationCodeAndGetUserWithRaw",
    ).mockResolvedValue({ userinfo: { sub, email }, raw: rest });
    const state = await start();
    await data.codes.remove(TENANT, "code");
    await authorize({ connection, state });
    const response = await request("/login/callback?state=code&code=x");
    const location = response.headers.get("location");
    lastLocation = location ?? "";
    if (location?.includes("/authorize/resume")) await request(location);
    return signedInAs(state);
  }

  /** The advice in the log entries, which is never cut. */
  const resolutions = async () =>
    JSON.stringify((await failedLogins()).map((log) => log.details));

  const failedLogins = async () =>
    (await data.logs.list(TENANT, { per_page: 50 })).logs.filter(
      (log) => log.type === "f",
    );

  async function codeLogin(email: string) {
    const state = await start();
    const post = (name: string, values: Record<string, string>) =>
      request(`/u/screen/${name}?state=${encodeURIComponent(state)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: values }),
      });
    await post("identifier", { username: email });
    const code = getSentEmails().at(-1)?.data.code;
    if (!code) throw new Error("no code was sent");
    await post("email-otp-challenge", { code });
    return signedInAs(state);
  }

  async function updateUser(userId: string, body: Record<string, unknown>) {
    const response = await managementApp.request(
      `/users/${encodeURIComponent(userId)}`,
      {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${await getAdminToken()}`,
          "tenant-id": TENANT,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
      env,
    );
    expect(response.status).toBe(200);
  }

  const get = (userId = USER_ID) => data.users.get(TENANT, userId);

  return {
    data,
    providerLogin,
    codeLogin,
    updateUser,
    get,
    failedLogins,
    resolutions,
    location: () => lastLocation,
  };
}

describe.each(["kysely", "drizzle"] as const)(
  "email_verified from an identity provider (%s)",
  (adapter) => {
    afterEach(() => {
      vi.restoreAllMocks();
      Object.assign(BUILTIN_STRATEGIES, original);
    });

    it("does not verify the stored address when the provider vouches for another one", async () => {
      const t = await setup(adapter);
      await t.data.users.create(TENANT, {
        user_id: "email|owner",
        email: EMAIL,
        email_verified: true,
        provider: "email",
        connection: "email",
        is_social: false,
      });

      await t.providerLogin({
        sub: "sub",
        email: EMAIL,
        email_verified: false,
      });
      for (let i = 0; i < 2; i++) {
        expect(
          await t.providerLogin({
            sub: "sub",
            email: OTHER,
            email_verified: true,
          }),
        ).toBe(USER_ID);
      }

      expect(await t.get()).toMatchObject({
        email: EMAIL,
        email_verified: false,
      });
      expect((await t.get())?.linked_to).toBeFalsy();
      expect((await t.get("email|owner"))?.identities).toHaveLength(1);
    });

    it("keeps a later owner of the address in an account of their own", async () => {
      const t = await setup(adapter);
      await t.providerLogin({
        sub: "sub",
        email: EMAIL,
        email_verified: false,
      });
      await t.providerLogin({ sub: "sub", email: OTHER, email_verified: true });

      const owner = await t.codeLogin(EMAIL);

      expect(owner).toMatch(/^email\|/);
      expect((await t.get())?.identities).toHaveLength(1);
      expect((await t.get(owner))?.identities).toHaveLength(1);
    });

    it("keeps them apart when a user of the address is verified later", async () => {
      const t = await setup(adapter);
      await t.providerLogin({
        sub: "sub",
        email: EMAIL,
        email_verified: false,
      });
      await t.data.users.create(TENANT, {
        user_id: "auth0|owner",
        email: EMAIL,
        email_verified: false,
        provider: "auth0",
        connection: "Username-Password-Authentication",
        is_social: false,
      });

      await t.updateUser("auth0|owner", { email_verified: true });

      expect((await t.get())?.identities).toHaveLength(1);
      expect((await t.get("auth0|owner"))?.identities).toHaveLength(1);
    });

    it("keeps them apart when the account-linking template runs at login", async () => {
      const t = await setup(adapter);
      await t.data.hooks.create(TENANT, {
        trigger_id: "post-user-login",
        template_id: "account-linking",
        enabled: true,
      });
      await t.providerLogin({
        sub: "sub",
        email: EMAIL,
        email_verified: false,
      });
      await t.codeLogin(EMAIL);
      const owner = await t.codeLogin(EMAIL);

      expect(owner).toMatch(/^email\|/);
      expect((await t.get())?.identities).toHaveLength(1);
    });

    it("still links the accounts once the provider verifies the address", async () => {
      const t = await setup(adapter);
      await t.providerLogin({
        sub: "sub",
        email: EMAIL,
        email_verified: false,
      });
      const owner = await t.codeLogin(EMAIL);

      await t.providerLogin({ sub: "sub", email: EMAIL, email_verified: true });

      const identities = [
        ...((await t.get())?.identities ?? []),
        ...((await t.get(owner))?.identities ?? []),
      ];
      expect(identities.length).toBeGreaterThan(2);
    });

    it.each([
      ["the same address", EMAIL, true],
      ["another case", "Person@Example.COM", true],
      ["surrounding spaces", ` ${EMAIL} `, true],
      ["the flag as text", EMAIL, "true"],
    ])(
      "verifies an unchanged address once the provider does: %s",
      async (_name, email, email_verified) => {
        const t = await setup(adapter);
        await t.providerLogin({
          sub: "sub",
          email: EMAIL,
          email_verified: false,
        });
        expect((await t.get())?.email_verified).toBe(false);

        await t.providerLogin({ sub: "sub", email, email_verified });

        expect(await t.get()).toMatchObject({
          email: EMAIL,
          email_verified: true,
        });
      },
    );

    describe.each(["windowslive", "mock-strategy"])(
      "a provider that never sends email_verified (%s)",
      (provider) => {
        const claims = { sub: "sub", email: EMAIL };
        const createUser = (
          t: Awaited<ReturnType<typeof setup>>,
          user_id: string,
          connection: string,
        ) =>
          t.data.users.create(TENANT, {
            user_id,
            email: EMAIL,
            email_verified: true,
            provider: connection,
            connection,
            is_social: connection === provider,
          });

        it("gives a new user of its own, not verified and not linked", async () => {
          const t = await setup(adapter);
          await createUser(t, "email|owner", "email");

          for (let i = 0; i < 2; i++) {
            expect(await t.providerLogin(claims, provider)).toBe(
              `${provider}|sub`,
            );
          }
          expect(await t.codeLogin(EMAIL)).toBe("email|owner");

          expect((await t.get(`${provider}|sub`))?.email_verified).toBe(false);
          expect((await t.get("email|owner"))?.identities).toHaveLength(1);
        });

        it("keeps a later owner of the address apart", async () => {
          const t = await setup(adapter);
          await t.providerLogin(claims, provider);

          expect(await t.codeLogin(EMAIL)).toMatch(/^email\|/);
        });

        it("refuses another account with the address of an existing user", async () => {
          const t = await setup(adapter);
          await createUser(t, `${provider}|old`, provider);

          expect(await t.providerLogin(claims, provider)).toBeFalsy();
          expect(t.location()).toContain("error=access_denied");
          expect(await t.resolutions()).toContain(
            `Check that it is the same person, create ${provider}|sub without`,
          );
        });

        it("keeps what is stored for an existing user", async () => {
          const t = await setup(adapter);
          await createUser(t, `${provider}|sub`, provider);

          expect(await t.providerLogin(claims, provider)).toBe(
            `${provider}|sub`,
          );
          expect((await t.get(`${provider}|sub`))?.email_verified).toBe(true);
        });

        it("links as before when the provider does send it", async () => {
          const t = await setup(adapter);
          await createUser(t, "email|owner", "email");

          expect(
            await t.providerLogin(
              { ...claims, email_verified: true },
              provider,
            ),
          ).toBe("email|owner");
        });
      },
    );

    it("counts a Facebook address as verified, which comes without the flag", async () => {
      const t = await setup(adapter);
      await t.data.users.create(TENANT, {
        user_id: "email|owner",
        email: EMAIL,
        email_verified: true,
        provider: "email",
        connection: "email",
        is_social: false,
      });

      expect(
        await t.providerLogin({ sub: "sub", email: EMAIL }, "facebook"),
      ).toBe("email|owner");
      expect((await t.get("facebook|sub"))?.email_verified).toBe(true);
      expect((await t.get("email|owner"))?.identities).toHaveLength(2);
    });

    it("keeps the stored address verified when the provider sends another, unverified one", async () => {
      const t = await setup(adapter);
      await t.providerLogin({ sub: "sub", email: EMAIL, email_verified: true });

      await t.providerLogin({
        sub: "sub",
        email: OTHER,
        email_verified: false,
        given_name: "New",
      });

      expect(await t.get()).toMatchObject({
        email: EMAIL,
        email_verified: true,
        // The rest of the profile still follows the provider.
        given_name: "New",
      });
    });

    it("ignores the flag when the provider sends no address", async () => {
      const t = await setup(adapter);
      await t.providerLogin({
        sub: "sub",
        email: EMAIL,
        email_verified: false,
      });

      await t.providerLogin({ sub: "sub", email_verified: true });

      expect(await t.get()).toMatchObject({
        email: EMAIL,
        email_verified: false,
      });
    });

    it.each(["on_each_login", "never_on_login"] as const)(
      "stores a new user as the provider reports it (%s)",
      async (mode) => {
        const t = await setup(adapter);
        const [connection] = (
          await t.data.connections.list(TENANT)
        ).connections.filter((c) => c.name === "facebook");
        if (!connection?.id) throw new Error("no connection");
        await t.data.connections.update(TENANT, connection.id, {
          options: { ...connection.options, set_user_root_attributes: mode },
        });

        const expected: [unknown, boolean][] = [
          [false, false],
          ["false", false],
          [true, true],
          ["true", true],
          // Not sent: unchanged, a social user counts as verified.
          [undefined, true],
        ];
        for (const [index, [email_verified, stored]] of expected.entries()) {
          await t.providerLogin(
            {
              sub: `new${index}`,
              email: `new${index}@example.com`,
              email_verified,
            },
            "facebook",
          );
          expect((await t.get(`facebook|new${index}`))?.email_verified).toBe(
            stored,
          );
        }
      },
    );

    it.each([
      ["another address", OTHER, false],
      ["the primary's address", EMAIL, true],
    ])(
      "checks the primary's address when a linked identity signs in with %s",
      async (_name, email, verified) => {
        const t = await setup(adapter);
        await t.data.users.create(TENANT, {
          user_id: "auth0|primary",
          email: EMAIL,
          email_verified: false,
          provider: "auth0",
          connection: "Username-Password-Authentication",
          is_social: false,
        });
        await t.data.users.create(TENANT, {
          user_id: USER_ID,
          email: OTHER,
          email_verified: true,
          provider: "mock-strategy",
          connection: "mock-strategy",
          is_social: true,
          linked_to: "auth0|primary",
        });

        const user = await t.providerLogin({
          sub: "sub",
          email,
          email_verified: true,
        });

        // On drizzle a linked user signs in as itself, so the primary is
        // not involved.
        const asPrimary = adapter === "kysely";
        expect(user).toBe(asPrimary ? "auth0|primary" : USER_ID);
        expect(await t.get("auth0|primary")).toMatchObject({
          email: EMAIL,
          email_verified: asPrimary && verified,
        });
      },
    );

    describe.each([
      ["facebook", "facebook", "facebook|second"],
      ["oidc", PARTNER, `oidc|${PARTNER}|second`],
    ])(
      "another account of the same provider with the address (%s)",
      (provider, connection, secondId) => {
        /** A user from before ids were the provider's. */
        const createOldUser = (
          t: Awaited<ReturnType<typeof setup>>,
          extra: { email_verified?: boolean } = {},
        ) =>
          t.data.users.create(TENANT, {
            user_id: `${provider}|old`,
            email: EMAIL,
            email_verified: true,
            provider,
            connection,
            is_social: provider !== "oidc",
            ...extra,
          });

        it.each([false, "false", " False "])(
          "is refused when the provider reports it as not verified (%j)",
          async (email_verified) => {
            const t = await setup(adapter);
            await createOldUser(t);

            const user = await t.providerLogin(
              { sub: "second", email: "Person@Example.com", email_verified },
              connection,
            );

            expect(user).toBeFalsy();
            expect(t.location()).toContain("error=access_denied");
            expect(t.location()).not.toContain("old");
            expect(await t.get(secondId)).toBeNull();
            expect(await t.get(`${provider}|old`)).toMatchObject({
              email: EMAIL,
              email_verified: true,
            });
            const descriptions = (await t.failedLogins()).map(
              (log) => log.description,
            );
            expect(descriptions).toContainEqual(
              expect.stringMatching(/refused: .* link it to that user\.$/),
            );
            expect(descriptions.join()).toContain(`${provider}|old has it`);
            expect(descriptions.join()).toContain(`create ${secondId} without`);
            expect(await t.resolutions()).toMatch(
              /"Have it verified there.* link it to that user\./,
            );
          },
        );

        it.each([true, "true", undefined])(
          "signs in as the existing user as before (%j)",
          async (email_verified) => {
            const t = await setup(adapter);
            await createOldUser(t);

            expect(
              await t.providerLogin(
                { sub: "second", email: EMAIL, email_verified },
                connection,
              ),
            ).toBe(`${provider}|old`);
          },
        );

        it.each([true, "true", undefined])(
          "is refused when the stored address is not verified (%j)",
          async (email_verified) => {
            const t = await setup(adapter);
            await createOldUser(t, { email_verified: false });

            const user = await t.providerLogin(
              { sub: "second", email: EMAIL, email_verified },
              connection,
            );

            expect(user).toBeFalsy();
            expect(t.location()).toContain("error=access_denied");
            expect(t.location()).not.toContain("old");
            expect(await t.get(secondId)).toBeNull();
            expect((await t.get(`${provider}|old`))?.email_verified).toBe(
              false,
            );
            expect(
              (await t.failedLogins()).map((log) => log.description),
            ).toContain(
              `Sign-in through ${connection} refused: ${provider}|old has the same email, not verified. Delete that user unless you know it belongs to the same person: whoever signs in as that user keeps access. If you are sure, set its email to verified.`,
            );
          },
        );

        it("refuses a login when the stored email is not verified", async () => {
          const t = await setup(adapter);
          await t.data.users.create(TENANT, {
            user_id: "email|owner",
            email: EMAIL,
            email_verified: true,
            provider: "email",
            connection: "email",
            is_social: false,
          });
          const first = { sub: "first", email: EMAIL, email_verified: false };
          const owner = { sub: "second", email: EMAIL, email_verified: true };
          const firstId = await t.providerLogin(first, connection);

          expect(await t.providerLogin(owner, connection)).toBeFalsy();
          expect(await t.providerLogin(first, connection)).toBe(firstId);
          expect((await t.get("email|owner"))?.identities).toHaveLength(1);

          // What the log entry says for another user.
          await t.data.users.remove(TENANT, firstId ?? "");
          expect(await t.providerLogin(owner, connection)).toBe("email|owner");
        });

        it("signs in once an administrator has verified the stored address", async () => {
          const t = await setup(adapter);
          await createOldUser(t, { email_verified: false });
          const claims = { sub: "second", email: EMAIL, email_verified: true };
          expect(await t.providerLogin(claims, connection)).toBeFalsy();

          await t.updateUser(`${provider}|old`, { email_verified: true });

          expect(await t.providerLogin(claims, connection)).toBe(
            `${provider}|old`,
          );
        });

        it("is found by its id whatever the provider reports", async () => {
          const t = await setup(adapter);
          const claims = { sub: "second", email: EMAIL, email_verified: false };
          expect(await t.providerLogin(claims, connection)).toBe(secondId);
          expect(await t.providerLogin(claims, connection)).toBe(secondId);
        });

        it("gets a user of its own when the stored address is another one", async () => {
          const t = await setup(adapter);
          await createOldUser(t);

          expect(
            await t.providerLogin(
              { sub: "second", email: OTHER, email_verified: false },
              connection,
            ),
          ).toBe(secondId);
        });

        it("signs in once an administrator has linked it as the log entry says", async () => {
          const t = await setup(adapter);
          await createOldUser(t);
          const claims = { sub: "second", email: EMAIL, email_verified: false };
          expect(await t.providerLogin(claims, connection)).toBeFalsy();

          await t.data.users.create(TENANT, {
            user_id: secondId,
            provider,
            connection,
            is_social: provider !== "oidc",
          });
          await t.data.users.update(TENANT, secondId, {
            linked_to: `${provider}|old`,
          });

          // On drizzle a linked user signs in as itself.
          expect(await t.providerLogin(claims, connection)).toBe(
            adapter === "kysely" ? `${provider}|old` : secondId,
          );
        });
      },
    );

    it("finds an older connection user by its legacy id", async () => {
      const t = await setup(adapter);
      await t.data.users.create(TENANT, {
        user_id: "oidc|second",
        email: EMAIL,
        email_verified: true,
        provider: "oidc",
        connection: PARTNER,
        is_social: false,
      });

      expect(
        await t.providerLogin(
          { sub: "second", email: EMAIL, email_verified: false },
          PARTNER,
        ),
      ).toBe("oidc|second");
    });

    it.each(["phone_number_verified", "phone_verified"])(
      "takes %s only together with a number",
      async (flag) => {
        const t = await setup(adapter);
        const login = (claims: Record<string, unknown>) =>
          t.providerLogin({ sub: "sub", email: EMAIL, ...claims });
        const phone = async () => {
          const user = await t.get();
          return [user?.phone_number, !!user?.phone_verified];
        };

        await login({ phone_number: "+4712345678", [flag]: false });
        expect(await phone()).toEqual(["+4712345678", false]);
        // No number: nothing is said about the stored one.
        await login({ [flag]: true });
        expect(await phone()).toEqual(["+4712345678", false]);
        await login({ phone_number: "+4712345678", [flag]: "true" });
        expect(await phone()).toEqual(["+4712345678", true]);
        // The same number without the flag keeps it, a new number doesn't.
        await login({ phone_number: "+4712345678" });
        expect(await phone()).toEqual(["+4712345678", true]);
        await login({ phone_number: "+4799999999" });
        expect(await phone()).toEqual(["+4799999999", false]);
      },
    );

    it("still signs in with a code when the stored address is not verified", async () => {
      const t = await setup(adapter);
      await t.data.users.create(TENANT, {
        user_id: "email|person",
        email: EMAIL,
        email_verified: false,
        provider: "email",
        connection: "email",
        is_social: false,
      });

      expect(await t.codeLogin(EMAIL)).toBe("email|person");
    });

    it.each([0, 1, "0", "no", "", null, [true], {}])(
      "counts %j as not verified",
      async (value) => {
        const t = await setup(adapter);
        await t.data.users.create(TENANT, {
          user_id: "email|owner",
          email: EMAIL,
          email_verified: true,
          provider: "email",
          connection: "email",
          is_social: false,
        });
        const claims = {
          sub: "sub",
          email: EMAIL,
          email_verified: value,
          phone_number: "+4712345678",
          phone_verified: value,
        };

        expect(await t.providerLogin(claims)).toBe(USER_ID);
        expect(await t.get()).toMatchObject({ email_verified: false });
        expect((await t.get())?.phone_verified).toBeFalsy();
        expect((await t.get("email|owner"))?.identities).toHaveLength(1);

        // Another account with the address isn't matched either.
        expect(await t.providerLogin({ ...claims, sub: "second" })).toBeFalsy();
      },
    );
  },
);
