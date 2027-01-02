import { beforeEach, describe, expect, it } from "vitest";
import { testClient } from "hono/testing";
import {
  AuthorizationResponseType,
  Strategy,
} from "@authhero/adapter-interfaces";
import { parseJWT } from "../../src/utils/jwt";
import type { TestServer } from "./test-server";

const OWNER = "shared@example.com";
const OTHER_SPELLINGS = [
  ["an accent before the @", "sháred@example.com"],
  ["an accent in the domain", "shared@exámple.com"],
] as const;
const NEW_PASSWORD = "NewP@ssw0rd!";

/**
 * Codes and links go to the address stored on the account. Run against a
 * server whose user lookups ignore accents.
 */
export function storedAddressCases(
  name: string,
  createServer: () => Promise<TestServer>,
  // Whether a linked account is found by its own address.
  { findsLinkedUsers }: { findsLinkedUsers: boolean },
) {
  describe(`codes and links go to the stored address (${name})`, () => {
    let server: TestServer;

    beforeEach(async () => {
      server = await createServer();
      const { data } = server.env;
      await data.connections.update("tenantId", Strategy.USERNAME_PASSWORD, {
        strategy: Strategy.USERNAME_PASSWORD,
      });
      await data.clientConnections.updateByClient("tenantId", "clientId", [
        Strategy.USERNAME_PASSWORD,
        "email",
      ]);
      await useEmail("code");
    });

    const useEmail = (authentication_method: "code" | "magic_link") =>
      server.env.data.connections.update("tenantId", "email", {
        options: { authentication_method },
      });
    const useReset = (verification_method: "code" | "link") =>
      server.env.data.connections.update(
        "tenantId",
        Strategy.USERNAME_PASSWORD,
        { options: { attributes: { email: { verification_method } } } },
      );

    const createUser = (
      provider: "auth0" | "email",
      email = OWNER,
      extra: { id?: string; linked_to?: string } = {},
    ) =>
      server.env.data.users.create("tenantId", {
        user_id: `${provider}|${extra.id ?? "owner"}`,
        email,
        email_verified: true,
        provider,
        connection: provider === "auth0" ? Strategy.USERNAME_PASSWORD : "email",
        is_social: false,
        linked_to: extra.linked_to,
      });

    async function newLogin(params: Record<string, string> = {}) {
      const response = await testClient(
        server.oauthApp,
        server.env,
      ).authorize.$get({
        query: {
          client_id: "clientId",
          redirect_uri: "https://example.com/callback",
          state: "state",
          nonce: "nonce",
          scope: "openid email profile",
          response_type: AuthorizationResponseType.CODE,
          ...params,
        },
      });
      const location = response.headers.get("location") ?? "";
      const state = new URL(location, "https://example.com").searchParams.get(
        "state",
      );
      if (!state) throw new Error(`No login session: ${response.status}`);
      return state;
    }

    const post = (screen: string, state: string, data: object) =>
      server.u2App.request(
        `/screen/${screen}?state=${encodeURIComponent(state)}`,
        {
          method: "POST",
          headers: {
            "tenant-id": "tenantId",
            "content-type": "application/json",
          },
          body: JSON.stringify({ data }),
        },
        server.env,
      );

    /** The answer without what was typed and the session. */
    async function shown(response: Response, typed: string, state: string) {
      const text = (await response.text())
        .replaceAll(typed, "TYPED")
        .replaceAll(encodeURIComponent(typed), "TYPED")
        .replaceAll(state, "STATE");
      return { status: response.status, text };
    }

    const recipients = () => server.getSentEmails().map(({ to }) => to);
    const lastEmail = () => server.getSentEmails().at(-1);

    const subjectOf = async (response: Response) => {
      const body: { access_token: string } = await response.json();
      return parseJWT(body.access_token)?.payload.sub;
    };
    const exchange = (body: Record<string, string>) =>
      server.oauthApp.request(
        "/oauth/token",
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: "clientId",
            ...body,
          }).toString(),
        },
        server.env,
      );
    /** The user an authorization response with a code signs in. */
    const signedInAs = async (location: string | null | undefined) => {
      const code = new URL(
        location ?? "",
        "https://example.com",
      ).searchParams.get("code");
      const stored = code
        ? await server.env.data.codes.get(
            "tenantId",
            code,
            "authorization_code",
          )
        : undefined;
      return stored?.user_id;
    };

    const start = (email: string, send: "code" | "link") =>
      server.oauthApp.request(
        "/passwordless/start",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_id: "clientId",
            connection: "email",
            email,
            send,
            authParams: {
              redirect_uri: "https://example.com/callback",
              response_type: "code",
              scope: "openid",
              state: "state",
            },
          }),
        },
        server.env,
      );
    const redeem = (username: string) =>
      exchange({
        grant_type: "http://auth0.com/oauth/grant-type/passwordless/otp",
        realm: "email",
        username,
        otp: lastEmail()?.data.code,
      });
    const openMagicLink = () => {
      const link = new URL(lastEmail()?.data.magicLink);
      return server.oauthApp.request(
        `${link.pathname}${link.search}`,
        {},
        server.env,
      );
    };
    const changePassword = (email: string) =>
      server.oauthApp.request(
        "/dbconnections/change_password",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_id: "clientId",
            email,
            connection: Strategy.USERNAME_PASSWORD,
          }),
        },
        server.env,
      );
    async function completeReset(state: string) {
      const mail = lastEmail();
      const passwords = {
        password: NEW_PASSWORD,
        confirm_password: NEW_PASSWORD,
      };
      if (!mail?.data.passwordResetUrl) {
        return post("reset-password-code", state, {
          code: mail?.data.code,
          ...passwords,
        });
      }
      const { search } = new URL(mail.data.passwordResetUrl);
      return server.u2App.request(
        `/reset-password${search}`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(passwords).toString(),
        },
        server.env,
      );
    }

    describe.each(OTHER_SPELLINGS)("with %s", (_, typed) => {
      // Has no account at all, and the same kind of letters.
      const unknown = typed.replace("d@", "x@");

      describe.each(["auth0", "email"] as const)(
        "of an %s user",
        (provider) => {
          beforeEach(async () => {
            await createUser(provider);
          });

          it.each(["code", "link"] as const)(
            "sends no reset %s, also on a resend",
            async (method) => {
              await useReset(method);
              const state = await newLogin();
              const response = await post("forgot-password", state, {
                email: typed,
              });
              expect(recipients()).toEqual([]);

              if (method === "code") {
                const resend = await post("reset-password-code", state, {
                  action: "resend",
                });
                expect(resend.status).toBe(200);
                expect(recipients()).toEqual([]);
              }

              const other = await newLogin();
              expect(await shown(response, typed, state)).toEqual(
                await shown(
                  await post("forgot-password", other, { email: unknown }),
                  unknown,
                  other,
                ),
              );
              expect(recipients()).toEqual([unknown]);
            },
          );

          it("sends nothing from /dbconnections/change_password", async () => {
            const response = await changePassword(typed);
            expect(recipients()).toEqual([]);
            expect(await response.text()).toBe(
              await (await changePassword(unknown)).text(),
            );
          });

          it.each(["code", "link"] as const)(
            "sends no %s from /passwordless/start",
            async (send) => {
              const response = await start(typed, send);
              expect(response.status).toBe(200);
              expect(recipients()).toEqual([]);
            },
          );

          it.each([
            ["identifier", "code", "email-otp-challenge"],
            ["identifier", "magic_link", "magic-link-sent"],
            ["login-passwordless-identifier", "code", "email-otp-challenge"],
            ["login-passwordless-identifier", "magic_link", "magic-link-sent"],
          ] as const)(
            "sends nothing from %s with %s, also on a resend",
            async (screen, method, next) => {
              await useEmail(method);
              const state = await newLogin();
              const response = await post(screen, state, { username: typed });
              const resend = await post(next, state, { action: "resend" });
              expect(resend.status).toBe(200);
              expect(recipients()).toEqual([]);

              const other = await newLogin();
              expect(await shown(response, typed, state)).toEqual(
                await shown(
                  await post(screen, other, { username: unknown }),
                  unknown,
                  other,
                ),
              );
              expect(recipients()).toEqual([unknown]);
            },
          );

          it("sends nothing for a login_hint", async () => {
            await newLogin({ connection: "email", login_hint: typed });
            expect(recipients()).toEqual([]);
          });
        },
      );

      it("keeps the account of that address apart from the other one", async () => {
        await createUser("email");
        await createUser("auth0", typed, { id: "visitor" });

        const state = await newLogin();
        await post("forgot-password", state, { email: typed });
        expect(recipients()).toEqual([typed]);
        await completeReset(state);
        expect(
          await server.env.data.passwords.get("tenantId", "auth0|visitor"),
        ).toBeTruthy();

        await start(typed, "code");
        expect(recipients()).toEqual([typed, typed]);
        const response = await redeem(typed);
        if (response.status === 200) {
          expect(await subjectOf(response)).not.toBe("email|owner");
        } else {
          expect(response.status).toBe(409);
        }
      });
    });

    it("sends nothing when the account has the accent and the typed address does not", async () => {
      await createUser("auth0", "sháred@example.com");
      const state = await newLogin();
      await post("forgot-password", state, { email: OWNER });
      await start(OWNER, "code");
      expect(recipients()).toEqual([]);
    });

    describe("in another case", () => {
      const STORED = "Shared@Example.com";
      const TYPED = " SHARED@example.COM ";

      it.each(["code", "link"] as const)(
        "resets the password with the %s",
        async (method) => {
          await useReset(method);
          await createUser("auth0", STORED);
          const state = await newLogin();
          await post("forgot-password", state, { email: TYPED });
          if (method === "code") {
            await post("reset-password-code", state, { action: "resend" });
          }
          expect(new Set(recipients())).toEqual(new Set([STORED]));
          await completeReset(state);
          expect(
            await server.env.data.passwords.get("tenantId", "auth0|owner"),
          ).toBeTruthy();
        },
      );

      it("sends /dbconnections/change_password to the stored address", async () => {
        await createUser("auth0", STORED);
        await changePassword(TYPED);
        expect(recipients()).toEqual([STORED]);
      });

      it("signs in with the code", async () => {
        await createUser("email", STORED);
        await start(TYPED, "code");
        expect(recipients()).toEqual([STORED]);
        const response = await redeem(TYPED);
        expect(response.status).toBe(200);
        expect(await subjectOf(response)).toBe("email|owner");
      });

      it("signs in with the magic link", async () => {
        await createUser("email", STORED);
        await start(TYPED, "link");
        expect(recipients()).toEqual([STORED]);
        const response = await openMagicLink();
        expect(await signedInAs(response.headers.get("location"))).toBe(
          "email|owner",
        );
      });

      it("signs in with the magic link of a login_hint", async () => {
        await createUser("email", STORED);
        await newLogin({ connection: "email", login_hint: TYPED.trim() });
        expect(recipients()).toEqual([STORED]);
        const response = await openMagicLink();
        expect(await signedInAs(response.headers.get("location"))).toBe(
          "email|owner",
        );
      });

      it("signs in with a resent code on the login page", async () => {
        await createUser("email", STORED);
        const state = await newLogin();
        await post("identifier", state, { username: TYPED });
        await post("email-otp-challenge", state, { action: "resend" });
        expect(recipients()).toEqual([STORED, STORED]);
        const response = await post("email-otp-challenge", state, {
          code: lastEmail()?.data.code,
        });
        const body: { redirect?: string } = await response.json();
        expect(await signedInAs(body.redirect)).toBe("email|owner");
      });
    });

    describe("of a linked account", () => {
      const OWN = "linked@example.com";

      it("sends the code to its own address", async () => {
        await createUser("auth0", OWNER);
        await createUser("email", OWN, { linked_to: "auth0|owner" });
        await start(OWN, "code");
        expect(recipients()).toEqual([OWN]);
        if (!findsLinkedUsers) return;
        const response = await redeem(OWN);
        expect(await subjectOf(response)).toBe("auth0|owner");
      });

      it("sends the reset to its own address", async () => {
        await createUser("email", OWNER);
        await createUser("auth0", OWN, { linked_to: "email|owner" });
        const state = await newLogin();
        await post("forgot-password", state, { email: OWN });
        if (!findsLinkedUsers) {
          expect(recipients()).not.toContain(OWNER);
          return;
        }
        expect(recipients()).toEqual([OWN]);
        await completeReset(state);
        expect(
          await server.env.data.passwords.get("tenantId", "auth0|owner"),
        ).toBeTruthy();
      });
    });

    describe("by text message", () => {
      const startSms = (phone_number: string) =>
        server.oauthApp.request(
          "/passwordless/start",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              client_id: "clientId",
              connection: "sms",
              phone_number,
              send: "code",
              authParams: {},
            }),
          },
          server.env,
        );
      const createPhoneUser = (phone_number: string) =>
        server.env.data.users.create("tenantId", {
          user_id: "sms|owner",
          phone_number,
          provider: "sms",
          connection: "sms",
          is_social: false,
        });
      const numbers = () => server.getSentSms().map(({ to }) => to);

      beforeEach(async () => {
        await server.env.data.connections.create("tenantId", {
          id: "sms",
          name: "sms",
          strategy: Strategy.SMS,
          options: {},
        });
        await server.env.data.clientConnections.updateByClient(
          "tenantId",
          "clientId",
          ["sms"],
        );
      });

      it("sends the code to the stored number", async () => {
        await createPhoneUser("+46707123456");
        await startSms("+46 70 712 34 56");
        expect(numbers()).toEqual(["+46707123456"]);
        const response = await exchange({
          grant_type: "http://auth0.com/oauth/grant-type/passwordless/otp",
          realm: "sms",
          username: "+46707123456",
          otp: server.getSentSms().at(-1).data.code,
        });
        expect(await subjectOf(response)).toBe("sms|owner");
      });

      it("sends nothing when only another number matches", async () => {
        await createPhoneUser("+4670712345\uff16");
        expect((await startSms("+46707123456")).status).toBe(200);
        expect(numbers()).toEqual([]);
      });
    });

    describe("without an account", () => {
      it("sends the code to the typed address and creates the user", async () => {
        await start(" New@Example.com ", "code");
        expect(recipients()).toEqual(["new@example.com"]);
        const response = await redeem("new@example.com");
        expect(response.status).toBe(200);
        expect(await subjectOf(response)).toMatch(/^email\|/);
      });

      it("sends the reset to the typed address", async () => {
        const state = await newLogin();
        await post("forgot-password", state, { email: " New@Example.com " });
        expect(recipients()).toEqual(["new@example.com"]);
        expect((await completeReset(state)).status).toBe(200);
      });
    });

    describe("when the account gets another address after the mail", () => {
      const changeEmail = (id: string) =>
        server.env.data.users.update("tenantId", id, {
          email: "moved@example.com",
        });

      it("refuses the code", async () => {
        await createUser("email");
        await start(OWNER, "code");
        await changeEmail("email|owner");
        expect((await redeem(OWNER)).status).toBe(400);
      });

      it("refuses the verification link", async () => {
        const signup = await server.oauthApp.request(
          "/dbconnections/signup",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              client_id: "clientId",
              email: OWNER,
              password: NEW_PASSWORD,
              connection: Strategy.USERNAME_PASSWORD,
            }),
          },
          server.env,
        );
        const { _id } = (await signup.json()) as { _id: string };
        expect(recipients()).toEqual([OWNER]);
        const link = new URL(lastEmail()?.data.emailValidationUrl);
        const open = () =>
          server.u2App.request(
            `/tickets/email-verification${link.search}`,
            { headers: { "tenant-id": "tenantId" } },
            server.env,
          );
        const verified = async () =>
          (await server.env.data.users.get("tenantId", _id))?.email_verified;

        await changeEmail(_id);
        expect((await open()).status).toBe(400);
        expect(await verified()).toBe(false);

        await server.env.data.users.update("tenantId", _id, { email: OWNER });
        expect((await open()).status).toBe(200);
        expect(await verified()).toBe(true);
      });

      it("refuses the reset code", async () => {
        await createUser("auth0");
        const state = await newLogin();
        await post("forgot-password", state, { email: OWNER });
        await changeEmail("auth0|owner");
        // Somebody else has the address now.
        await createUser("auth0", OWNER, { id: "next" });
        await completeReset(state);
        for (const id of ["auth0|owner", "auth0|next"]) {
          expect(
            await server.env.data.passwords.get("tenantId", id),
          ).toBeFalsy();
        }
      });
    });
  });
}
