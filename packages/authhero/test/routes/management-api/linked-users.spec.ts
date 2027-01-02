import { describe, it, expect } from "vitest";
import bcryptjs from "bcryptjs";
import { Strategy, type User } from "@authhero/adapter-interfaces";
import { getAdminToken } from "../../helpers/token";
import { getTestServer } from "../../helpers/test-server";

/**
 * A linked account is an identity of its primary, not a user of its own, in
 * every Management API response, whichever adapter stores the users.
 */

const TENANT_ID = "tenantId";
const EMAIL = "member@example.com";
const PRIMARY_ID = "google-oauth2|primary";
const LINKED_ID = "auth0|linked";

type Adapter = "kysely" | "drizzle";

async function setup(adapter: Adapter) {
  const server = await getTestServer({ adapter });
  const { env, managementApp } = server;
  const authorization = `Bearer ${await getAdminToken()}`;

  const createUser = (
    user_id: string,
    email: string,
    rest: { linked_to?: string; username?: string } = {},
  ) => {
    const provider = user_id.split("|")[0] ?? "";
    const isDatabase = provider === "auth0" || provider === "auth2";
    return env.data.users.create(TENANT_ID, {
      user_id,
      email,
      email_verified: true,
      provider,
      connection: isDatabase ? Strategy.USERNAME_PASSWORD : provider,
      is_social: !isDatabase,
      ...rest,
    });
  };

  async function request(method: string, path: string, body?: unknown) {
    const response = await managementApp.request(
      path,
      {
        method,
        headers: {
          authorization,
          "tenant-id": TENANT_ID,
          "content-type": "application/json",
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      },
      env,
    );
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  const linkedTo = async (user_id: string) =>
    (await env.data.users.get(TENANT_ID, user_id))?.linked_to;

  await createUser(PRIMARY_ID, EMAIL);
  await createUser(LINKED_ID, EMAIL, {
    linked_to: PRIMARY_ID,
    username: "member",
  });

  return { ...server, createUser, request, linkedTo };
}

const ids = (users: { user_id: string }[]) => users.map((u) => u.user_id);
const path = (user_id: string) => `/users/${encodeURIComponent(user_id)}`;

describe.each<Adapter>(["kysely", "drizzle"])(
  "linked users in the Management API (%s)",
  { timeout: 20_000 },
  (adapter) => {
    it.each(["", `&q=${encodeURIComponent(`email:${EMAIL}`)}`])(
      "GET /users leaves them out of the page and the total%s",
      async (q) => {
        const { request } = await setup(adapter);
        const { status, body } = await request(
          "GET",
          `/users?include_totals=true${q}`,
        );
        expect(status).toBe(200);
        const expected = q ? [PRIMARY_ID] : ["email|userId", PRIMARY_ID];
        expect(ids(body.users).sort()).toEqual(expected);
        expect(body).toMatchObject({
          length: expected.length,
          total: expected.length,
        });
        const primary = body.users.find(
          (u: { user_id: string }) => u.user_id === PRIMARY_ID,
        );
        expect(primary.identities).toHaveLength(2);
      },
    );

    it("GET /users leaves them out of a checkpoint page", async () => {
      const { request } = await setup(adapter);
      const { body } = await request("GET", "/users?take=10");
      expect(ids(body.users).sort()).toEqual(["email|userId", PRIMARY_ID]);
    });

    it("GET /users finds a primary by a linked account's email", async () => {
      const { request, createUser } = await setup(adapter);
      await createUser("facebook|linked", "old@example.com", {
        linked_to: PRIMARY_ID,
      });
      const { body } = await request(
        "GET",
        `/users?q=${encodeURIComponent("identities.profileData.email=old@example.com")}`,
      );
      expect(ids(body)).toEqual([PRIMARY_ID]);
    });

    it("GET /users/{id} answers 404 for one", async () => {
      const { request } = await setup(adapter);
      expect((await request("GET", path(LINKED_ID))).status).toBe(404);
      const primary = await request("GET", path(PRIMARY_ID));
      expect(primary.status).toBe(200);
      expect(primary.body).not.toHaveProperty("linked_to");
    });

    it("GET /users-by-email lists the primary behind many linked accounts", async () => {
      const { request, createUser } = await setup(adapter);
      for (let i = 0; i < 10; i++) {
        await createUser(`a${i}|linked`, EMAIL, { linked_to: PRIMARY_ID });
      }
      const { body } = await request(
        "GET",
        `/users-by-email?email=${encodeURIComponent(EMAIL)}`,
      );
      expect(ids(body)).toEqual([PRIMARY_ID]);
    });

    it("moves the linked accounts along when their primary is linked", async () => {
      const { request, createUser, linkedTo } = await setup(adapter);
      await createUser("google-oauth2|root", "root@example.com");

      const linked = await request(
        "POST",
        `${path("google-oauth2|root")}/identities`,
        { link_with: PRIMARY_ID },
      );

      expect(linked.status).toBe(201);
      expect(linked.body).toHaveLength(3);
      expect(await linkedTo(PRIMARY_ID)).toBe("google-oauth2|root");
      expect(await linkedTo(LINKED_ID)).toBe("google-oauth2|root");
    });

    it("does not link onto a linked account", async () => {
      const { request, createUser, linkedTo } = await setup(adapter);
      await createUser("facebook|other", "other@example.com");
      const { status } = await request(
        "POST",
        `${path(LINKED_ID)}/identities`,
        {
          link_with: "facebook|other",
        },
      );
      expect(status).toBe(404);
      expect(await linkedTo("facebook|other")).toBeUndefined();
    });

    it("lists an account again after it is unlinked", async () => {
      const { request, linkedTo } = await setup(adapter);
      const unlinked = await request(
        "DELETE",
        `${path(PRIMARY_ID)}/identities/auth0/linked`,
      );
      expect(unlinked.status).toBe(200);
      expect(await linkedTo(LINKED_ID)).toBeUndefined();
      expect((await request("GET", path(LINKED_ID))).status).toBe(200);
    });

    it("deletes linked accounts with the primary, as one deletion", async () => {
      const { request, env, createUser } = await setup(adapter);
      // More than a page of users.list.
      for (let i = 0; i < 60; i++) {
        await createUser(`email|linked${i}`, `linked${i}@example.com`, {
          linked_to: PRIMARY_ID,
        });
      }
      const before: unknown[] = [];
      const after: unknown[] = [];
      const summary = (user: User) => ({
        user_id: user.user_id,
        identities: user.identities?.length,
      });
      // Older accounts can have an id that is not built from their provider.
      await env.data.users.create(TENANT_ID, {
        user_id: "auth2|older",
        email: "older@example.com",
        email_verified: true,
        provider: "auth0",
        connection: Strategy.USERNAME_PASSWORD,
        is_social: false,
        linked_to: PRIMARY_ID,
      });
      const linkedIds = [
        LINKED_ID,
        "auth2|older",
        ...Array.from({ length: 60 }, (_, i) => `email|linked${i}`),
      ].sort();
      const linked: string[][] = [];
      env.hooks = {
        onExecutePreUserDeletion: async ({ user, linked_user_ids }) => {
          before.push(summary(user));
          linked.push([...linked_user_ids].sort());
        },
        onExecutePostUserDeletion: async ({ user, linked_user_ids }) => {
          after.push(summary(user));
          linked.push([...linked_user_ids].sort());
        },
      };

      expect((await request("DELETE", path(PRIMARY_ID))).status).toBe(204);

      const { users } = await env.data.users.list(TENANT_ID);
      expect(ids(users)).toEqual(["email|userId"]);
      const primary = { user_id: PRIMARY_ID, identities: 63 };
      expect(before).toEqual([primary]);
      expect(after).toEqual([primary]);
      const { logs } = await env.data.logs.list(TENANT_ID, { per_page: 100 });
      const deletions = logs.filter((log) => log.type === "sdu");
      expect(deletions.map((log) => log.user_id)).toEqual([PRIMARY_ID]);
      const logged: unknown = deletions[0]?.details?.linked_user_ids;
      expect(Array.isArray(logged) && [...logged].sort()).toEqual(linkedIds);
      expect(linked).toEqual([linkedIds, linkedIds]);
    });

    it("keeps an account that was unlinked before the primary is deleted", async () => {
      const { request, env } = await setup(adapter);
      const unlinked = await request(
        "DELETE",
        `${path(PRIMARY_ID)}/identities/auth0/linked`,
      );
      expect(unlinked.status).toBe(200);
      expect((await request("DELETE", path(PRIMARY_ID))).status).toBe(204);
      expect(await env.data.users.get(TENANT_ID, LINKED_ID)).not.toBeNull();
    });

    it("keeps everything when the pre-deletion hook refuses", async () => {
      const { request, env, linkedTo } = await setup(adapter);
      env.hooks = {
        onExecutePreUserDeletion: async (_event, api) => api.cancel(),
      };
      expect((await request("DELETE", path(PRIMARY_ID))).status).toBe(400);
      expect(await env.data.users.get(TENANT_ID, PRIMARY_ID)).not.toBeNull();
      expect(await linkedTo(LINKED_ID)).toBe(PRIMARY_ID);
    });

    it("refuses a username that a linked account has", async () => {
      const { request, createUser } = await setup(adapter);
      await createUser("auth0|other", "other@example.com");
      const { status } = await request("PATCH", path("auth0|other"), {
        username: "member",
      });
      expect(status).toBe(409);
    });

    it("keeps a linked password account on the primary's new email", async () => {
      const { request, env } = await setup(adapter);
      const { status } = await request("PATCH", path(PRIMARY_ID), {
        email: "new@example.com",
      });
      expect(status).toBe(200);
      expect(await env.data.users.get(TENANT_ID, LINKED_ID)).toMatchObject({
        email: "new@example.com",
      });
    });

    it.each([
      ["the linked password account", "google-oauth2|a", "auth0|b", 1],
      ["the primary password account", "auth0|b", "google-oauth2|a", 0],
      ["the linked legacy account", "auth0|b", "auth2|a", 1],
      ["the primary legacy account", "auth2|a", "auth0|b", 0],
    ])(
      "issues a password ticket by email for %s",
      async (_, primaryId, linkedId, expected) => {
        const { request, env, createUser, u2App } = await setup(adapter);
        await createUser(primaryId, "ticket@example.com");
        await createUser(linkedId, "ticket@example.com", {
          linked_to: primaryId,
        });
        await env.data.passwords.create(TENANT_ID, {
          user_id: "auth0|b",
          password: await bcryptjs.hash("Sunflower-42!", 4),
          algorithm: "bcrypt",
        });

        const { status, body } = await request(
          "POST",
          "/tickets/password-change",
          { email: "ticket@example.com", client_id: "clientId" },
        );

        expect(status).toBe(201);
        const id = new URL(body.ticket).searchParams.get("ticket") ?? "";
        const ticket = await env.data.codes.get(TENANT_ID, id, "ticket");
        expect(ticket?.user_id).toBe([primaryId, linkedId][expected]);

        // The link leads to the page for a new password.
        const opened = await u2App.request(
          `/tickets/password-change?ticket=${id}`,
          { headers: { "tenant-id": TENANT_ID } },
          env,
        );
        expect(opened.status).toBe(302);
        expect(opened.headers.get("location")).toContain("/reset-password?");
      },
    );
  },
);

// The test server for drizzle refuses more than 100 bound parameters, as D1.
it.each([99, 100, 250])(
  "deletes a primary with %i linked accounts (drizzle)",
  { timeout: 60_000 },
  async (count) => {
    const { env, request } = await setup("drizzle");
    for (let i = 1; i < count; i++) {
      await env.data.users.create(TENANT_ID, {
        user_id: `email|linked${i}`,
        email: `linked${i}@example.com`,
        email_verified: true,
        provider: "email",
        connection: "email",
        is_social: false,
        linked_to: PRIMARY_ID,
      });
    }
    let linked: string[] = [];
    env.hooks = {
      onExecutePostUserDeletion: async ({ linked_user_ids }) => {
        linked = linked_user_ids;
      },
    };

    expect((await request("DELETE", path(PRIMARY_ID))).status).toBe(204);
    expect(new Set(linked).size).toBe(count);
    const { users } = await env.data.users.list(TENANT_ID);
    expect(ids(users)).toEqual(["email|userId"]);
  },
);

// Drizzle only: kysely does not support OR next to `_exists_`.
it("GET /users leaves linked users out of a page and total with OR (drizzle)", async () => {
  const { request } = await setup("drizzle");
  for (const q of [
    `email:${EMAIL} OR email:foo@example.com`,
    `email:foo@example.com OR email:${EMAIL}`,
  ]) {
    const { status, body } = await request(
      "GET",
      `/users?include_totals=true&q=${encodeURIComponent(q)}`,
    );
    expect(status).toBe(200);
    expect(ids(body.users).sort()).toEqual(["email|userId", PRIMARY_ID]);
    expect(body).toMatchObject({ length: 2, total: 2 });
  }
});
