import { describe, it, expect, vi } from "vitest";
import { Context } from "hono";
import { User } from "@authhero/adapter-interfaces";
import { getTestServer } from "../helpers/test-server";
import { handleTemplateHook } from "../../src/hooks/templatehooks";
import { addDataHooks } from "../../src/hooks";
import { USERNAME_PASSWORD_PROVIDER } from "../../src/constants";
import { Bindings, Variables } from "../../src/types";

type HookCtx = Context<{ Bindings: Bindings; Variables: Variables }>;

/**
 * Covers the shared `runTemplateHook` path that both template ids go through:
 * it must build the hook event, run the pre-defined hook and return the
 * re-fetched user rather than the one it was handed.
 */
describe("handleTemplateHook", () => {
  const tenantId = "tenantId";

  // A partial context is enough — the template hooks reach for `env.data`,
  // the request basics and the `ip` / `useragent` vars. `env.data` is wrapped
  // in the data hooks against this same context, which is what the real
  // request path does.
  function mockCtx(
    env: Awaited<ReturnType<typeof getTestServer>>["env"],
    varOverrides: Record<string, unknown> = {},
  ): HookCtx {
    const vars: Record<string, unknown> = {
      tenant_id: tenantId,
      ip: "127.0.0.1",
      useragent: "test-agent",
      ...varOverrides,
    };
    const ctx: Partial<HookCtx> = {
      req: {
        method: "POST",
        url: "http://test",
        path: "/test",
        header: () => undefined,
        query: () => undefined,
      } as unknown as HookCtx["req"],
      var: vars as HookCtx["var"],
      get: ((key: string) => vars[key]) as HookCtx["get"],
    };
    const typedCtx = ctx as HookCtx;
    typedCtx.env = {
      ...env,
      data: addDataHooks(typedCtx, env.data),
    } as HookCtx["env"];
    return typedCtx;
  }

  async function seedSecondary(
    env: Awaited<ReturnType<typeof getTestServer>>["env"],
    userId: string,
  ): Promise<User> {
    await env.data.users.create(tenantId, {
      user_id: userId,
      email: "foo@example.com",
      email_verified: true,
      provider: USERNAME_PASSWORD_PROVIDER,
      connection: "Username-Password-Authentication",
      is_social: false,
    });
    const user = await env.data.users.get(tenantId, userId);
    expect(user).toBeTruthy();
    return user!;
  }

  it("runs the account-linking template and returns the re-fetched user", async () => {
    const { env } = await getTestServer();
    const user = await seedSecondary(
      env,
      `${USERNAME_PASSWORD_PROVIDER}|template-link`,
    );
    expect(user.linked_to).toBeFalsy();

    const ctx = mockCtx(env);

    const result = await handleTemplateHook(
      ctx,
      "account-linking",
      user,
      undefined,
    );

    // The hook writes linked_to through the adapter; the returned user must
    // reflect that write, not the stale input.
    expect(result.linked_to).toBe("email|userId");
  });

  it("runs the ensure-username template and returns the re-fetched user", async () => {
    const { env } = await getTestServer();
    const user = await seedSecondary(
      env,
      `${USERNAME_PASSWORD_PROVIDER}|template-username`,
    );

    const ctx = mockCtx(env);

    const result = await handleTemplateHook(
      ctx,
      "ensure-username",
      user,
      undefined,
    );

    expect(result.user_id).toBe(user.user_id);
  });

  describe.each(["kysely", "drizzle"] as const)(
    "ensure-username with names outside ASCII (%s)",
    (adapter) => {
      async function seed(existingUsername?: string) {
        const { env } = await getTestServer({ adapter });
        const createUser = (id: string, name: string) =>
          env.data.users.create(tenantId, {
            user_id: `email|${id}`,
            email: `${id}@example.com`,
            email_verified: true,
            name,
            provider: "email",
            connection: "email",
            is_social: false,
          });
        await createUser("b1", "Bjørn Strauß");
        if (existingUsername) {
          await env.data.users.create(tenantId, {
            user_id: `${USERNAME_PASSWORD_PROVIDER}|b1`,
            username: existingUsername,
            name: existingUsername,
            provider: USERNAME_PASSWORD_PROVIDER,
            connection: "Username-Password-Authentication",
            is_social: false,
            linked_to: "email|b1",
          });
        }
        const ctx = mockCtx(env);
        /** One login: the hook runs on the user as it is stored then. */
        const login = async (user_id = "email|b1") => {
          const user = await env.data.users.get(tenantId, user_id);
          return handleTemplateHook(ctx, "ensure-username", user!);
        };
        /** The usernames of the accounts linked to a user. */
        const usernames = async (user: User) => {
          const linked = (user.identities ?? []).slice(1);
          const users = await Promise.all(
            linked.map((identity) =>
              env.data.users.get(
                tenantId,
                `${identity.provider}|${identity.user_id}`,
              ),
            ),
          );
          return users.map((linkedUser) => linkedUser?.username);
        };
        return { env, ctx, createUser, login, usernames };
      }

      it("gives a new user one readable username", async () => {
        const { login, usernames } = await seed();
        expect(await usernames(await login())).toEqual(["bjorn-strauss"]);
        expect(await usernames(await login())).toEqual(["bjorn-strauss"]);
      });

      it("keeps the username of a linked account from before", async () => {
        const { login, usernames } = await seed("bj-rn-strau");
        expect(await usernames(await login())).toEqual(["bj-rn-strau"]);
      });

      it("numbers a username that another user's linked account holds", async () => {
        const { createUser, login, usernames } = await seed();
        await login();
        await createUser("b2", "Bjorn Strauss");
        expect(await usernames(await login("email|b2"))).toEqual([
          "bjorn-strauss2",
        ]);
      });

      it("creates one account when another login finishes in between", async () => {
        const { ctx, login, usernames } = await seed();
        const users = ctx.env.data.users;
        const list = users.list;
        let interrupted = false;
        users.list = async (tenant_id, params) => {
          // After the check for linked accounts, before the name is looked up.
          if (!interrupted && params?.q?.startsWith("username:")) {
            interrupted = true;
            await login();
          }
          return list(tenant_id, params);
        };
        const user = await login();
        expect(interrupted).toBe(true);
        expect(await usernames(user)).toEqual(["bjorn-strauss"]);
      });

      it("numbers the username of a password account", async () => {
        const { env, login } = await seed("bjorn-strauss");
        const user_id = `${USERNAME_PASSWORD_PROVIDER}|b2`;
        await env.data.users.create(tenantId, {
          user_id,
          email: "b2@example.com",
          email_verified: true,
          name: "Bjorn Strauss",
          provider: USERNAME_PASSWORD_PROVIDER,
          connection: "Username-Password-Authentication",
          is_social: false,
        });
        expect((await login(user_id)).username).toBe("bjorn-strauss2");
      });

      it("finds a username for everyone with a common name", async () => {
        const { env, ctx, createUser, login, usernames } = await seed();
        const create = vi.spyOn(ctx.env.data.users, "create");
        const given = new Set<string | undefined>();
        for (let i = 0; i < 15; i++) {
          await createUser(`info${i}`, "Info");
          // The same candidates for everyone: "info" and "info-example".
          await env.data.users.update(tenantId, `email|info${i}`, {
            email: `info@example.x${i}`,
          });
          create.mockClear();
          const names = await usernames(await login(`email|info${i}`));
          // At most three refused names for each of the two candidates.
          expect(create.mock.calls.length).toBeLessThanOrEqual(7);
          expect(names).toHaveLength(1);
          given.add(names[0]);
        }
        expect(given.size).toBe(15);
        expect(given).toContain("info");
        expect(given).toContain("info2");
      });

      it("creates one account when a user logs in twice at the same time", async () => {
        const { login, usernames } = await seed();
        await Promise.all([login(), login()]);
        expect(await usernames(await login())).toEqual(["bjorn-strauss"]);
      });

      it("keeps the username of a username account", async () => {
        const { env, login } = await seed();
        const user_id = `${USERNAME_PASSWORD_PROVIDER}|own`;
        await env.data.users.create(tenantId, {
          user_id,
          username: "bj-rn-strau",
          name: "Bjørn Strauß",
          provider: USERNAME_PASSWORD_PROVIDER,
          connection: "Username-Password-Authentication",
          is_social: false,
        });
        const user = await login(user_id);
        expect(user.username).toBe("bj-rn-strau");
        expect(user.identities).toHaveLength(1);
      });
    },
  );

  it("returns the user untouched for an unknown template id", async () => {
    const { env } = await getTestServer();
    const user = await seedSecondary(
      env,
      `${USERNAME_PASSWORD_PROVIDER}|template-unknown`,
    );

    const ctx = mockCtx(env);
    const result = await handleTemplateHook(ctx, "no-such-template", user);

    expect(result).toBe(user);
  });

  it("returns the user untouched when no tenant can be resolved", async () => {
    const { env } = await getTestServer();
    const user = await seedSecondary(
      env,
      `${USERNAME_PASSWORD_PROVIDER}|template-no-tenant`,
    );

    const ctx = mockCtx(env, { tenant_id: undefined });
    const result = await handleTemplateHook(ctx, "account-linking", user);

    expect(result).toBe(user);
  });
});
